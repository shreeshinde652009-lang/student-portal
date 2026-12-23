import { redirect } from 'next/navigation'
import CapRegistrationForm from '@/components/cap-registration-form'
import { createClient } from '@/lib/supabase/server'
import {
  isMissingOptionFormColumnsError,
  normalizeOptionFormStatus,
  type OptionFormStatus,
} from '@/lib/cap-options'

type JsonRecord = Record<string, unknown>

type CapSetting = {
  id: string
  name: string
  is_active: boolean
  registration_opens_at: string | null
  registration_closes_at: string | null
  option_form_opens_at: string | null
  option_form_closes_at: string | null
}

function isModuleEnabled(value: unknown) {
  if (value === true || value === 'true') return true
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as JsonRecord).enabled === true
  }
  return false
}

type LegacyRegistrationRow = {
  id: string
  status: string
  submitted_at: string | null
  cap_setting_id: string
}

type RegistrationRow = LegacyRegistrationRow & {
  option_form_status: OptionFormStatus
  option_form_submitted_at: string | null
}

const capSettingColumns = 'id, name, is_active, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at'
const registrationColumns = 'id, status, submitted_at, cap_setting_id, option_form_status, option_form_submitted_at'
const legacyRegistrationColumns = 'id, status, submitted_at, cap_setting_id'

export default async function CapRegistrationPage() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()

  if (authError || !user) redirect('/')

  const [applicationResult, profileResult, settingsResult, moduleSettingResult] = await Promise.all([
    supabase
      .from('applications')
      .select('id, application_number, course_name, exam_year, personal_data, academic_data')
      .eq('user_id', user.id)
      .eq('course_name', 'Linux CS')
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('full_name, mobile, date_of_birth, category, domicile_state')
      .eq('id', user.id)
      .maybeSingle(),
    supabase
      .from('cap_settings')
      .select(capSettingColumns)
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('module_settings')
      .select('value')
      .eq('key', 'cap_registration_enabled')
      .maybeSingle(),
  ])

  const application = applicationResult.data
  let capSetting = (settingsResult.data as CapSetting | null) ?? null
  let registration: RegistrationRow | null = null
  let hasSavedPreferences = false
  let documents: Array<{
    id: string
    file_name: string
    file_size: number | null
    created_at: string
    signed_url: string | null
  }> = []
  let registrationError = false
  let optionError = false
  let documentsError = false

  if (application) {
    const [registrationResult, documentsResult] = await Promise.all([
      supabase
        .from('cap_registrations')
        .select(registrationColumns)
        .eq('application_id', application.id)
        .maybeSingle(),
      supabase
        .from('documents')
        .select('id, file_name, file_size, created_at, storage_path')
        .eq('application_id', application.id)
        .eq('document_type', 'cap_supporting_document')
        .order('created_at', { ascending: false }),
    ])

    if (registrationResult.error && isMissingOptionFormColumnsError(registrationResult.error)) {
      const legacyResult = await supabase
        .from('cap_registrations')
        .select(legacyRegistrationColumns)
        .eq('application_id', application.id)
        .maybeSingle()
      registrationError = Boolean(legacyResult.error)
      const legacy = (legacyResult.data as LegacyRegistrationRow | null) ?? null
      registration = legacy
        ? { ...legacy, option_form_status: 'draft', option_form_submitted_at: null }
        : null
    } else {
      registrationError = Boolean(registrationResult.error)
      const row = (registrationResult.data as RegistrationRow | null) ?? null
      registration = row
        ? { ...row, option_form_status: normalizeOptionFormStatus(row.option_form_status) }
        : null
    }
    documentsError = Boolean(documentsResult.error)
    documents = await Promise.all((documentsResult.data ?? []).map(async (document) => {
      if (!document.storage_path) {
        return { ...document, signed_url: null }
      }
      const { data } = await supabase.storage.from('documents').createSignedUrl(document.storage_path, 3600)
      return { ...document, signed_url: data?.signedUrl ?? null }
    }))

    if (registration) {
      const [optionsResult, settingResult] = await Promise.all([
        supabase
          .from('cap_options')
          .select('id')
          .eq('registration_id', registration.id)
          .limit(1),
        capSetting && capSetting.id === registration.cap_setting_id
          ? Promise.resolve({ data: capSetting, error: null })
          : supabase
              .from('cap_settings')
              .select(capSettingColumns)
              .eq('id', registration.cap_setting_id)
              .eq('is_active', true)
              .maybeSingle(),
      ])

      optionError = Boolean(optionsResult.error)
      hasSavedPreferences = (optionsResult.data?.length ?? 0) > 0
      if (settingResult.error) {
        registrationError = true
      } else {
        capSetting = (settingResult.data as CapSetting | null) ?? null
      }
    }
  }

  const dataError = Boolean(
    applicationResult.error ||
    profileResult.error ||
    settingsResult.error ||
    moduleSettingResult.error ||
    registrationError ||
    optionError ||
    documentsError,
  )

  return (
    <CapRegistrationForm
      userId={user.id}
      email={user.email ?? ''}
      application={application ? {
        id: application.id,
        applicationNumber: application.application_number,
        courseName: application.course_name,
        examYear: application.exam_year,
        personalData: (application.personal_data ?? {}) as JsonRecord,
        academicData: (application.academic_data ?? {}) as JsonRecord,
      } : null}
      profile={profileResult.data}
      capSetting={capSetting}
      moduleEnabled={isModuleEnabled(moduleSettingResult.data?.value)}
      registration={registration ? {
        status: registration.status as 'draft' | 'submitted' | 'locked' | null,
        submitted_at: registration.submitted_at,
        cap_setting_id: registration.cap_setting_id,
        optionFormStatus: registration.option_form_status,
        optionFormSubmittedAt: registration.option_form_submitted_at,
      } : null}
      hasSavedPreferences={hasSavedPreferences}
      documents={documents}
      dataError={dataError}
    />
  )
}

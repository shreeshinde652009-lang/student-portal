import { redirect } from 'next/navigation'
import CapRegistrationForm from '@/components/cap-registration-form'
import { createClient } from '@/lib/supabase/server'

type JsonRecord = Record<string, unknown>

function isModuleEnabled(value: unknown) {
  if (value === true || value === 'true') return true
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as JsonRecord).enabled === true
  }
  return false
}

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
      .select('id, name, registration_opens_at, registration_closes_at')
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
  let registration = null
  let documents: Array<{
    id: string
    file_name: string
    file_size: number | null
    created_at: string
    signed_url: string | null
  }> = []
  let registrationError = false
  let documentsError = false

  if (application) {
    const [registrationResult, documentsResult] = await Promise.all([
      supabase
        .from('cap_registrations')
        .select('status, submitted_at, cap_setting_id')
        .eq('application_id', application.id)
        .maybeSingle(),
      supabase
        .from('documents')
        .select('id, file_name, file_size, created_at, storage_path')
        .eq('application_id', application.id)
        .eq('document_type', 'cap_supporting_document')
        .order('created_at', { ascending: false }),
    ])

    registration = registrationResult.data
    registrationError = Boolean(registrationResult.error)
    documentsError = Boolean(documentsResult.error)
    documents = await Promise.all((documentsResult.data ?? []).map(async (document) => {
      if (!document.storage_path) {
        return { ...document, signed_url: null }
      }
      const { data } = await supabase.storage.from('documents').createSignedUrl(document.storage_path, 3600)
      return { ...document, signed_url: data?.signedUrl ?? null }
    }))
  }

  const dataError = Boolean(
    applicationResult.error ||
    profileResult.error ||
    settingsResult.error ||
    moduleSettingResult.error ||
    registrationError ||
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
      capSetting={settingsResult.data}
      moduleEnabled={isModuleEnabled(moduleSettingResult.data?.value)}
      registration={registration}
      documents={documents}
      dataError={dataError}
    />
  )
}

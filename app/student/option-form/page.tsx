import { redirect } from 'next/navigation'
import CapOptionForm from '@/components/cap-option-form'
import { createClient } from '@/lib/supabase/server'
import {
  isMissingOptionFormColumnsError,
  normalizeOptionFormStatus,
  type DirectoryCollege,
  type OptionFormStatus,
  type OptionWindowState,
  type SavedPreference,
} from '@/lib/cap-options'

type JsonRecord = Record<string, unknown>

type CapSettingRow = {
  id: string
  name: string
  is_active: boolean
  option_form_opens_at: string | null
  option_form_closes_at: string | null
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

const registrationColumns = 'id, status, submitted_at, cap_setting_id, option_form_status, option_form_submitted_at'
const legacyRegistrationColumns = 'id, status, submitted_at, cap_setting_id'

function isModuleEnabled(value: unknown) {
  if (value === true || value === 'true') return true
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as JsonRecord).enabled === true
  }
  return false
}

function textValue(...values: unknown[]) {
  const found = values.find((item) => typeof item === 'string' && item.trim() !== '')
  return found === undefined ? null : String(found)
}

function numberValue(value: unknown) {
  return typeof value === 'number' ? value : null
}

function timestampValue(value: string | null | undefined) {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

export default async function OptionFormPage() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) redirect('/')

  const [applicationResult, profileResult, moduleSettingResult, activeSettingResult] = await Promise.all([
    supabase
      .from('applications')
      .select('id, application_number, course_name, exam_year, personal_data')
      .eq('user_id', user.id)
      .eq('course_name', 'Linux CS')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('full_name, mobile')
      .eq('id', user.id)
      .maybeSingle(),
    supabase
      .from('module_settings')
      .select('value')
      .eq('key', 'cap_registration_enabled')
      .maybeSingle(),
    supabase
      .from('cap_settings')
      .select('id, name, is_active, option_form_opens_at, option_form_closes_at')
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  const application = applicationResult.data ?? null
  const moduleEnabled = isModuleEnabled(moduleSettingResult.data?.value)
  const activeSetting = (activeSettingResult.data as CapSettingRow | null) ?? null
  let dataError = Boolean(
    applicationResult.error ||
    profileResult.error ||
    moduleSettingResult.error ||
    activeSettingResult.error,
  )

  let registration: RegistrationRow | null = null
  if (application) {
    const extendedResult = await supabase
      .from('cap_registrations')
      .select(registrationColumns)
      .eq('application_id', application.id)
      .maybeSingle()

    if (extendedResult.error && isMissingOptionFormColumnsError(extendedResult.error)) {
      const legacyResult = await supabase
        .from('cap_registrations')
        .select(legacyRegistrationColumns)
        .eq('application_id', application.id)
        .maybeSingle()
      if (legacyResult.error) dataError = true
      const legacy = (legacyResult.data as LegacyRegistrationRow | null) ?? null
      registration = legacy
        ? { ...legacy, option_form_status: 'draft', option_form_submitted_at: null }
        : null
    } else {
      if (extendedResult.error) dataError = true
      const row = (extendedResult.data as RegistrationRow | null) ?? null
      registration = row
        ? { ...row, option_form_status: normalizeOptionFormStatus(row.option_form_status) }
        : null
    }
  }

  let capSetting: CapSettingRow | null = activeSetting
  if (registration) {
    if (activeSetting && activeSetting.id === registration.cap_setting_id) {
      capSetting = activeSetting
    } else {
      const { data, error } = await supabase
        .from('cap_settings')
        .select('id, name, is_active, option_form_opens_at, option_form_closes_at')
        .eq('id', registration.cap_setting_id)
        .eq('is_active', true)
        .maybeSingle()
      if (error) dataError = true
      capSetting = (data as CapSettingRow | null) ?? null
    }
  }

  const now = Date.now()
  const opensAt = timestampValue(capSetting?.option_form_opens_at)
  const closesAt = timestampValue(capSetting?.option_form_closes_at)
  let windowState: OptionWindowState
  if (!moduleEnabled) windowState = 'disabled'
  else if (!capSetting || !capSetting.is_active) windowState = 'unavailable'
  else if (opensAt !== null && now < opensAt) windowState = 'not-open'
  else if (closesAt !== null && now > closesAt) windowState = 'closed'
  else windowState = 'open'

  const optionFormSubmitted = registration?.option_form_status === 'submitted'
  const canEdit = windowState === 'open' && registration?.status === 'submitted' && !optionFormSubmitted

  let initialPreferences: SavedPreference[] = []
  let lastSavedAt: string | null = null

  if (registration) {
    const { data: optionData, error: optionError } = await supabase
      .from('cap_options')
      .select('course_id, preference_rank, created_at')
      .eq('registration_id', registration.id)
      .order('preference_rank', { ascending: true })
    if (optionError) dataError = true

    const optionRows = (optionData ?? []) as Array<{ course_id: string; preference_rank: number; created_at: string }>
    const seen = new Set<string>()
    const uniqueRows = optionRows.filter((row) => {
      if (seen.has(row.course_id)) return false
      seen.add(row.course_id)
      return true
    })

    lastSavedAt = uniqueRows.reduce<string | null>(
      (latest, row) => (!latest || row.created_at > latest ? row.created_at : latest),
      null,
    )

    if (uniqueRows.length > 0) {
      const { data: courseData, error: courseError } = await supabase
        .from('courses')
        .select('id, code, name, college_id')
        .in('id', uniqueRows.map((row) => row.course_id))
      if (courseError) dataError = true

      const savedCourses = (courseData ?? []) as Array<{ id: string; code: string; name: string; college_id: string }>
      const courseById = new Map(savedCourses.map((course) => [course.id, course]))
      const collegeIds = Array.from(new Set(savedCourses.map((course) => course.college_id)))

      let collegeById = new Map<string, { id: string; code: string; name: string }>()
      if (collegeIds.length > 0) {
        const { data: collegeData, error: collegeError } = await supabase
          .from('colleges')
          .select('id, code, name')
          .in('id', collegeIds)
        if (collegeError) dataError = true
        collegeById = new Map(
          ((collegeData ?? []) as Array<{ id: string; code: string; name: string }>).map((college) => [college.id, college]),
        )
      }

      initialPreferences = uniqueRows.map((row) => {
        const course = courseById.get(row.course_id)
        const college = course ? collegeById.get(course.college_id) : undefined
        return {
          courseId: row.course_id,
          courseName: course?.name ?? null,
          courseCode: course?.code ?? null,
          collegeId: college?.id ?? null,
          collegeName: college?.name ?? null,
          collegeCode: college?.code ?? null,
          available: true,
        }
      })
    }
  }

  let colleges: DirectoryCollege[] = []
  if (canEdit) {
    const [collegesResult, coursesResult] = await Promise.all([
      supabase
        .from('colleges')
        .select('id, code, name, district, address')
        .eq('status', 'approved')
        .order('name', { ascending: true }),
      supabase
        .from('courses')
        .select('id, code, name, college_id, duration_years, seat_capacity')
        .eq('status', 'active')
        .order('name', { ascending: true }),
    ])
    if (collegesResult.error || coursesResult.error) dataError = true

    const collegesById = new Map<string, DirectoryCollege>()
    for (const college of (collegesResult.data ?? []) as Array<{
      id: string
      code: string
      name: string
      district: string | null
      address: string | null
    }>) {
      collegesById.set(college.id, {
        id: college.id,
        code: college.code,
        name: college.name,
        district: college.district ?? null,
        address: college.address ?? null,
        courses: [],
      })
    }

    for (const course of (coursesResult.data ?? []) as Array<{
      id: string
      code: string
      name: string
      college_id: string
      duration_years: number | null
      seat_capacity: number | null
    }>) {
      const college = collegesById.get(course.college_id)
      if (!college) continue
      college.courses.push({
        id: course.id,
        code: course.code,
        name: course.name,
        durationYears: numberValue(course.duration_years),
        seatCapacity: numberValue(course.seat_capacity),
      })
    }

    colleges = Array.from(collegesById.values())
      .filter((college) => college.courses.length > 0)
      .map((college) => ({
        ...college,
        courses: [...college.courses].sort((first, second) => first.name.localeCompare(second.name)),
      }))
      .sort((first, second) => first.name.localeCompare(second.name))

    const eligibleCourseIds = new Set(colleges.flatMap((college) => college.courses.map((course) => course.id)))
    initialPreferences = initialPreferences.map((preference) => ({
      ...preference,
      available: eligibleCourseIds.has(preference.courseId),
    }))
  }

  const personal = (application?.personal_data ?? {}) as JsonRecord

  return (
    <CapOptionForm
      student={{
        fullName: textValue(profileResult.data?.full_name, personal.fullName),
        email: user.email ?? textValue(personal.email),
        mobile: textValue(profileResult.data?.mobile, personal.mobile),
        applicationNumber: application?.application_number ?? null,
        courseName: application?.course_name ?? null,
        examYear: numberValue(application?.exam_year),
      }}
      hasApplication={Boolean(application)}
      registration={registration ? {
        status: registration.status,
        submittedAt: registration.submitted_at,
        optionFormStatus: registration.option_form_status,
        optionFormSubmittedAt: registration.option_form_submitted_at,
      } : null}
      moduleEnabled={moduleEnabled}
      windowState={windowState}
      capSetting={capSetting ? {
        name: capSetting.name,
        optionFormOpensAt: capSetting.option_form_opens_at,
        optionFormClosesAt: capSetting.option_form_closes_at,
      } : null}
      canEdit={canEdit}
      colleges={colleges}
      initialPreferences={initialPreferences}
      lastSavedAt={lastSavedAt}
      dataError={dataError}
    />
  )
}

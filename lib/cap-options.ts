export const MAX_OPTION_PREFERENCES = 20

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type OptionFormStatus = 'draft' | 'submitted'

export type DirectoryCourse = {
  id: string
  code: string
  name: string
  durationYears: number | null
  seatCapacity: number | null
}

export type DirectoryCollege = {
  id: string
  code: string
  name: string
  district: string | null
  address: string | null
  courses: DirectoryCourse[]
}

export type SavedPreference = {
  courseId: string
  courseName: string | null
  courseCode: string | null
  collegeId: string | null
  collegeName: string | null
  collegeCode: string | null
  available: boolean
}

export type OptionWindowState = 'disabled' | 'unavailable' | 'not-open' | 'open' | 'closed'

export type SaveOptionsMode = 'draft' | 'final'

export type SaveOptionsResult =
  | {
      ok: true
      mode: SaveOptionsMode
      optionFormStatus: OptionFormStatus
      savedCount: number
      savedAt: string
      submittedAt: string | null
    }
  | { ok: false; message: string }

export type ValidatedOptionInput =
  | { ok: true; mode: SaveOptionsMode; courseIds: string[] }
  | { ok: false; message: string }

export function normalizeOptionFormStatus(value: unknown): OptionFormStatus {
  return value === 'submitted' ? 'submitted' : 'draft'
}

export function isMissingOptionFormColumnsError(
  error: { code?: string | null; message?: string | null } | null | undefined,
) {
  if (!error) return false
  if (error.code === '42703') return true
  const message = (error.message ?? '').toLowerCase()
  const mentionsColumn = message.includes('option_form_status') || message.includes('option_form_submitted_at')
  return mentionsColumn && (message.includes('does not exist') || message.includes('schema cache'))
}

export function validateOptionPreferencesInput(
  input: { courseIds?: unknown; mode?: unknown } | null | undefined,
): ValidatedOptionInput {
  const courseIds = input && typeof input === 'object' ? input.courseIds : null
  const mode = input && typeof input === 'object' ? input.mode : null

  if (mode !== 'draft' && mode !== 'final') {
    return { ok: false, message: 'Invalid request. Refresh the page and try again.' }
  }
  if (!Array.isArray(courseIds) || courseIds.length === 0) {
    return { ok: false, message: 'Select at least one preference before saving.' }
  }
  if (courseIds.length > MAX_OPTION_PREFERENCES) {
    return { ok: false, message: `You can select a maximum of ${MAX_OPTION_PREFERENCES} preferences.` }
  }
  if (!courseIds.every((id): id is string => typeof id === 'string' && uuidPattern.test(id))) {
    return { ok: false, message: 'One or more selected preferences are invalid. Refresh the page and try again.' }
  }

  const uniqueIds = Array.from(new Set(courseIds))
  if (uniqueIds.length !== courseIds.length) {
    return { ok: false, message: 'Duplicate preferences are not allowed.' }
  }

  return { ok: true, mode, courseIds: uniqueIds }
}

export function mapSaveOptionsError(errorMessage: string) {
  const message = errorMessage.toLowerCase()
  if (message.includes('authentication required')) return 'Your session has expired. Sign in again to continue.'
  if (message.includes('invalid option form mode')) return 'Invalid request. Refresh the page and try again.'
  if (message.includes('select at least one preference')) return 'Select at least one preference before saving.'
  if (message.includes('maximum of 20')) return `You can select a maximum of ${MAX_OPTION_PREFERENCES} preferences.`
  if (message.includes('duplicate course preferences')) return 'Duplicate preferences are not allowed.'
  if (message.includes('choose distinct active courses')) {
    return 'One or more selected preferences are no longer available. Remove them and try again.'
  }
  if (message.includes('registration not found')) {
    return 'We could not find a CAP registration linked to your account. Refresh the page and try again.'
  }
  if (message.includes('cap registration is locked')) {
    return 'Your CAP registration is locked, so preferences cannot be changed.'
  }
  if (message.includes('only submitted registrations can edit options')) {
    return 'Your CAP registration must be submitted before preferences can be saved.'
  }
  if (message.includes('option form has already been submitted')) {
    return 'Your Option Form has already been submitted and is locked. Refresh the page to view your final preferences.'
  }
  if (message.includes('currently disabled')) return 'CAP is currently disabled. Preferences cannot be saved right now.'
  if (message.includes('not available for this cap cycle')) {
    return 'The CAP Option Form is not available for your CAP cycle right now.'
  }
  if (message.includes('has not opened yet')) {
    return 'The CAP Option Form has not opened yet. Check the Option Form schedule.'
  }
  if (message.includes('deadline has passed') || message.includes('option form is not open')) {
    return 'The CAP Option Form deadline has passed. Preferences can no longer be saved.'
  }
  return 'Your preferences could not be saved. Please refresh the page and try again.'
}

export function parseSaveOptionsResult(
  data: unknown,
  mode: SaveOptionsMode,
): SaveOptionsResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {
      ok: false,
      message: 'Your preferences may have been saved, but the confirmation could not be verified. Refresh the page to check their status.',
    }
  }

  const result = data as Record<string, unknown>
  const savedCount = result.saved_count
  const optionFormStatus = result.option_form_status
  const savedAt = result.saved_at
  const submittedAt = result.submitted_at
  const expectedStatus: OptionFormStatus = mode === 'final' ? 'submitted' : 'draft'
  const validSavedAt = typeof savedAt === 'string' && !Number.isNaN(Date.parse(savedAt))
  const validSubmittedAt = mode === 'final'
    ? typeof submittedAt === 'string' && !Number.isNaN(Date.parse(submittedAt))
    : submittedAt === null

  if (
    typeof savedCount !== 'number' ||
    !Number.isInteger(savedCount) ||
    savedCount < 1 ||
    optionFormStatus !== expectedStatus ||
    !validSavedAt ||
    !validSubmittedAt
  ) {
    return {
      ok: false,
      message: 'Your preferences may have been saved, but the confirmation could not be verified. Refresh the page to check their status.',
    }
  }

  return {
    ok: true,
    mode,
    optionFormStatus: expectedStatus,
    savedCount,
    savedAt: savedAt as string,
    submittedAt: mode === 'final' ? (submittedAt as string) : null,
  }
}

export function formatOptionDateTime(value: string | null | undefined) {
  if (!value) return 'To be announced'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return 'To be announced'
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(parsed)
}

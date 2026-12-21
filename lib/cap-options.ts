export const MAX_OPTION_PREFERENCES = 20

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
  | { ok: true; mode: SaveOptionsMode; savedCount: number; savedAt: string }
  | { ok: false; message: string }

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

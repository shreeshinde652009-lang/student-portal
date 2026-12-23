import { describe, expect, it } from 'vitest'
import {
  isMissingOptionFormColumnsError,
  mapSaveOptionsError,
  normalizeOptionFormStatus,
  parseSaveOptionsResult,
  validateOptionPreferencesInput,
} from '@/lib/cap-options'

const courseA = '11111111-1111-4111-8111-111111111111'
const courseB = '22222222-2222-4222-8222-222222222222'

describe('validateOptionPreferencesInput', () => {
  it('accepts ordered draft and final payloads', () => {
    expect(validateOptionPreferencesInput({ courseIds: [courseA, courseB], mode: 'draft' })).toEqual({
      ok: true,
      mode: 'draft',
      courseIds: [courseA, courseB],
    })
    expect(validateOptionPreferencesInput({ courseIds: [courseB], mode: 'final' })).toEqual({
      ok: true,
      mode: 'final',
      courseIds: [courseB],
    })
  })

  it.each([
    { label: 'null input', input: null, message: 'Invalid request' },
    { label: 'array input', input: [] as never, message: 'Invalid request' },
    { label: 'invalid mode', input: { courseIds: [courseA], mode: 'submit' }, message: 'Invalid request' },
    { label: 'missing list', input: { mode: 'draft' }, message: 'Select at least one preference' },
    { label: 'empty list', input: { courseIds: [], mode: 'draft' }, message: 'Select at least one preference' },
    { label: 'non-array list', input: { courseIds: courseA, mode: 'draft' }, message: 'Select at least one preference' },
    {
      label: 'more than 20',
      input: { courseIds: Array.from({ length: 21 }, (_, index) => `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`), mode: 'draft' },
      message: 'maximum of 20',
    },
    { label: 'malformed uuid', input: { courseIds: ['not-a-uuid'], mode: 'draft' }, message: 'invalid' },
    { label: 'non-string id', input: { courseIds: [123], mode: 'final' }, message: 'invalid' },
    { label: 'duplicate ids', input: { courseIds: [courseA, courseA], mode: 'draft' }, message: 'Duplicate preferences' },
  ])('rejects $label', ({ input, message }) => {
    const result = validateOptionPreferencesInput(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain(message)
  })
})

describe('parseSaveOptionsResult', () => {
  const savedAt = '2026-12-21T10:00:00.000Z'
  const submittedAt = '2026-12-21T10:00:01.000Z'

  it('parses a draft result', () => {
    expect(parseSaveOptionsResult({
      saved_count: 2,
      option_form_status: 'draft',
      saved_at: savedAt,
      submitted_at: null,
    }, 'draft')).toEqual({
      ok: true,
      mode: 'draft',
      optionFormStatus: 'draft',
      savedCount: 2,
      savedAt,
      submittedAt: null,
    })
  })

  it('parses a final result with its persisted submission time', () => {
    expect(parseSaveOptionsResult({
      saved_count: 1,
      option_form_status: 'submitted',
      saved_at: savedAt,
      submitted_at: submittedAt,
    }, 'final')).toEqual({
      ok: true,
      mode: 'final',
      optionFormStatus: 'submitted',
      savedCount: 1,
      savedAt,
      submittedAt,
    })
  })

  it.each([
    { payload: null, mode: 'draft' as const },
    { payload: 'submitted', mode: 'final' as const },
    { payload: {}, mode: 'draft' as const },
    { payload: { saved_count: 0, option_form_status: 'draft', saved_at: savedAt, submitted_at: null }, mode: 'draft' as const },
    { payload: { saved_count: 1.5, option_form_status: 'draft', saved_at: savedAt, submitted_at: null }, mode: 'draft' as const },
    { payload: { saved_count: 1, option_form_status: 'submitted', saved_at: savedAt, submitted_at: null }, mode: 'final' as const },
    { payload: { saved_count: 1, option_form_status: 'draft', saved_at: savedAt, submitted_at: savedAt }, mode: 'draft' as const },
    { payload: { saved_count: 1, option_form_status: 'draft', saved_at: 'invalid', submitted_at: null }, mode: 'draft' as const },
  ])('refuses to report a verified save for malformed payload %#', ({ payload, mode }) => {
    const result = parseSaveOptionsResult(payload, mode)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('Refresh the page')
  })
})

describe('mapSaveOptionsError', () => {
  it.each([
    ['Authentication required', 'session has expired'],
    ['Invalid option form mode', 'Invalid request'],
    ['A maximum of 20 course preferences is allowed', 'maximum of 20'],
    ['Duplicate course preferences are not allowed', 'Duplicate preferences'],
    ['Choose distinct active courses from approved colleges', 'no longer available'],
    ['Registration not found', 'could not find a CAP registration'],
    ['Only submitted registrations can edit options', 'must be submitted'],
    ['CAP registration is locked', 'CAP registration is locked'],
    ['Option Form has already been submitted and cannot be modified', 'already been submitted and is locked'],
    ['CAP registration is currently disabled', 'currently disabled'],
    ['The CAP Option Form is not available for this CAP cycle', 'not available for your CAP cycle'],
    ['The CAP Option Form has not opened yet', 'has not opened yet'],
    ['The CAP Option Form deadline has passed', 'deadline has passed'],
  ])('maps %s to a user-facing message', (error, expected) => {
    expect(mapSaveOptionsError(error)).toContain(expected)
  })

  it('does not echo unknown database errors', () => {
    expect(mapSaveOptionsError('relation "secret_table" does not exist')).toBe(
      'Your preferences could not be saved. Please refresh the page and try again.',
    )
  })
})

describe('option form compatibility helpers', () => {
  it('normalizes unknown status values to draft', () => {
    expect(normalizeOptionFormStatus('submitted')).toBe('submitted')
    expect(normalizeOptionFormStatus('draft')).toBe('draft')
    expect(normalizeOptionFormStatus(undefined)).toBe('draft')
    expect(normalizeOptionFormStatus('unexpected')).toBe('draft')
  })

  it('detects missing option form columns from PostgREST and Postgres errors', () => {
    expect(isMissingOptionFormColumnsError({ code: '42703', message: 'column does not exist' })).toBe(true)
    expect(isMissingOptionFormColumnsError({
      code: 'PGRST204',
      message: "Could not find the 'option_form_status' column of 'cap_registrations' in the schema cache",
    })).toBe(true)
    expect(isMissingOptionFormColumnsError({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(isMissingOptionFormColumnsError(null)).toBe(false)
  })
})

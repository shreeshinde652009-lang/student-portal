import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createClientMock, revalidatePathMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  revalidatePathMock: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createClient: createClientMock }))
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }))

import { saveOptionPreferences } from '@/app/student/option-form/actions'

const courseA = '11111111-1111-4111-8111-111111111111'
const courseB = '22222222-2222-4222-8222-222222222222'
const savedAt = '2026-12-21T10:00:00.000Z'

const getUser = vi.fn()
const rpc = vi.fn()

beforeEach(() => {
  createClientMock.mockResolvedValue({ auth: { getUser }, rpc })
})

describe('saveOptionPreferences server action', () => {
  it('rejects a missing session before calling the database', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: new Error('expired') })

    const result = await saveOptionPreferences({ courseIds: [courseA], mode: 'draft' })

    expect(result).toEqual({ ok: false, message: 'Your session has expired. Sign in again to continue.' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'invalid mode', input: { courseIds: [courseA], mode: 'submit' } },
    { label: 'empty list', input: { courseIds: [], mode: 'draft' } },
    { label: 'duplicate ids', input: { courseIds: [courseA, courseA], mode: 'final' } },
    { label: 'malformed id', input: { courseIds: ['course-a'], mode: 'draft' } },
  ])('rejects $label before calling the database', async ({ input }) => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })

    const result = await saveOptionPreferences(input)

    expect(result.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('saves a draft through the auth-derived RPC without a registration id', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
    rpc.mockResolvedValue({
      data: { saved_count: 2, option_form_status: 'draft', saved_at: savedAt, submitted_at: null },
      error: null,
    })

    const result = await saveOptionPreferences({ courseIds: [courseB, courseA], mode: 'draft' })

    expect(rpc).toHaveBeenCalledWith('save_cap_options', {
      p_course_ids: [courseB, courseA],
      p_mode: 'draft',
    })
    expect(rpc.mock.calls[0][1]).not.toHaveProperty('p_registration_id')
    expect(result).toEqual({
      ok: true,
      mode: 'draft',
      optionFormStatus: 'draft',
      savedCount: 2,
      savedAt,
      submittedAt: null,
    })
    expect(revalidatePathMock).toHaveBeenCalledWith('/student/option-form')
    expect(revalidatePathMock).toHaveBeenCalledWith('/student/cap-registration')
  })

  it('returns the persisted lock timestamp for final submission', async () => {
    const submittedAt = '2026-12-21T10:00:01.000Z'
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
    rpc.mockResolvedValue({
      data: { saved_count: 2, option_form_status: 'submitted', saved_at: savedAt, submitted_at: submittedAt },
      error: null,
    })

    const result = await saveOptionPreferences({ courseIds: [courseA, courseB], mode: 'final' })

    expect(rpc).toHaveBeenCalledWith('save_cap_options', {
      p_course_ids: [courseA, courseB],
      p_mode: 'final',
    })
    expect(result).toEqual({
      ok: true,
      mode: 'final',
      optionFormStatus: 'submitted',
      savedCount: 2,
      savedAt,
      submittedAt,
    })
  })

  it('maps an already-submitted lock error for the client', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'Option Form has already been submitted and cannot be modified' },
    })

    const result = await saveOptionPreferences({ courseIds: [courseA], mode: 'draft' })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('already been submitted and is locked')
    expect(revalidatePathMock).not.toHaveBeenCalled()
  })

  it('does not report success when the RPC response cannot be verified', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
    rpc.mockResolvedValue({ data: null, error: null })

    const result = await saveOptionPreferences({ courseIds: [courseA], mode: 'final' })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('Refresh the page')
    expect(revalidatePathMock).toHaveBeenCalledWith('/student/option-form')
  })
})

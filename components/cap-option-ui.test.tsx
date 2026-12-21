// @vitest-environment jsdom

import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { saveOptionPreferencesMock } = vi.hoisted(() => ({
  saveOptionPreferencesMock: vi.fn(),
}))

vi.mock('@/app/student/option-form/actions', () => ({
  saveOptionPreferences: saveOptionPreferencesMock,
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

import CapOptionForm from '@/components/cap-option-form'
import CapRegistrationForm from '@/components/cap-registration-form'

const courseAId = '11111111-1111-4111-8111-111111111111'
const courseBId = '22222222-2222-4222-8222-222222222222'
const testNow = Date.now()
const hoursFromNow = (hours: number) => new Date(testNow + hours * 60 * 60 * 1000).toISOString()
const submittedAt = hoursFromNow(-1)

const colleges = [
  {
    id: 'college-1',
    code: 'C1',
    name: 'Test College',
    district: 'Pune',
    address: 'Main Road',
    courses: [
      { id: courseAId, code: 'K1', name: 'Course A', durationYears: 3, seatCapacity: 60 },
      { id: courseBId, code: 'K2', name: 'Course B', durationYears: 4, seatCapacity: 30 },
    ],
  },
]

const preferences = [
  {
    courseId: courseAId,
    courseName: 'Course A',
    courseCode: 'K1',
    collegeId: 'college-1',
    collegeName: 'Test College',
    collegeCode: 'C1',
    available: true,
  },
]

const optionFormProps = {
  student: {
    fullName: 'Test Student',
    email: 'student@example.com',
    mobile: '9999999999',
    applicationNumber: 'APP-1',
    courseName: 'Linux CS',
    examYear: 2026,
  },
  hasApplication: true,
  registration: {
    status: 'submitted',
    submittedAt: '2026-12-20T10:00:00.000Z',
    optionFormStatus: 'draft' as const,
    optionFormSubmittedAt: null,
  },
  moduleEnabled: true,
  windowState: 'open' as const,
  capSetting: {
    name: 'CAP 2026',
    optionFormOpensAt: hoursFromNow(-2),
    optionFormClosesAt: hoursFromNow(24 * 10),
  },
  canEdit: true,
  colleges,
  initialPreferences: preferences,
  lastSavedAt: hoursFromNow(-2),
  dataError: false,
}

const registrationFormProps = {
  userId: 'user-1',
  email: 'student@example.com',
  application: {
    id: 'app-1',
    applicationNumber: 'APP-1',
    courseName: 'Linux CS',
    examYear: 2026,
    personalData: { fullName: 'Test Student' },
    academicData: {},
  },
  profile: {
    full_name: 'Test Student',
    mobile: '9999999999',
    date_of_birth: null,
    category: null,
    domicile_state: null,
  },
  capSetting: {
    id: 'setting-1',
    name: 'CAP 2026',
    is_active: true,
    registration_opens_at: hoursFromNow(-24),
    registration_closes_at: hoursFromNow(24 * 10),
    option_form_opens_at: hoursFromNow(-2),
    option_form_closes_at: hoursFromNow(24 * 10),
  },
  moduleEnabled: true,
  registration: {
    status: 'submitted' as const,
    submitted_at: '2026-12-20T10:00:00.000Z',
    cap_setting_id: 'setting-1',
    optionFormStatus: 'draft' as const,
    optionFormSubmittedAt: null,
  },
  hasSavedPreferences: true,
  documents: [],
  dataError: false,
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open')
  }
})

beforeEach(() => {
  saveOptionPreferencesMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('CapOptionForm final submission lock', () => {
  it('renders a persisted submitted Option Form as read-only after reload', () => {
    render(
      <CapOptionForm
        {...optionFormProps}
        canEdit={false}
        registration={{
          status: 'submitted',
          submittedAt: '2026-12-20T10:00:00.000Z',
          optionFormStatus: 'submitted',
          optionFormSubmittedAt: submittedAt,
        }}
      />,
    )

    expect(screen.getAllByText('Final submitted').length).toBeGreaterThan(0)
    expect(screen.getByText('Option Form submitted')).toBeTruthy()
    expect(screen.getByText(/are now locked\. They cannot be changed\./)).toBeTruthy()
    expect(screen.getByText('Final submission successful')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Final submit/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Save draft/i })).toBeNull()
    const addedButton = screen.getByRole('button', { name: /Course A at Test College is already selected/i }) as HTMLButtonElement
    expect(addedButton.disabled).toBe(true)
  })

  it('warns that final submission is permanent before confirming', () => {
    render(<CapOptionForm {...optionFormProps} />)

    fireEvent.click(screen.getByRole('button', { name: /Final submit/i }))

    expect(screen.getByText(/Final submission is permanent/i)).toBeTruthy()
    expect(screen.getByText(/cannot be changed, even if the Option Form deadline has not passed/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Confirm final submission/i })).toBeTruthy()
  })

  it('locks the form immediately after a successful final submission', async () => {
    saveOptionPreferencesMock.mockResolvedValue({
      ok: true,
      mode: 'final',
      optionFormStatus: 'submitted',
      savedCount: 1,
      savedAt: submittedAt,
      submittedAt,
    })

    render(<CapOptionForm {...optionFormProps} />)
    fireEvent.click(screen.getByRole('button', { name: /Final submit/i }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm final submission/i }))

    await waitFor(() => {
      expect(screen.getByText(/Final submission successful/i)).toBeTruthy()
    })
    expect(saveOptionPreferencesMock).toHaveBeenCalledWith({ courseIds: [courseAId], mode: 'final' })
    expect(screen.getAllByText('Final submitted').length).toBeGreaterThan(0)
    expect(screen.getByText('Option Form submitted')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Final submit/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Save draft/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirm final submission/i })).toBeNull()
  })

  it('keeps draft saving editable and does not lock the Option Form', async () => {
    saveOptionPreferencesMock.mockResolvedValue({
      ok: true,
      mode: 'draft',
      optionFormStatus: 'draft',
      savedCount: 2,
      savedAt: '2026-12-21T10:06:00.000Z',
      submittedAt: null,
    })

    render(<CapOptionForm {...optionFormProps} />)
    fireEvent.click(screen.getByRole('button', { name: /Add Course B at Test College as a preference/i }))

    const saveDraft = screen.getByRole('button', { name: /Save draft/i }) as HTMLButtonElement
    expect(saveDraft.disabled).toBe(false)
    fireEvent.click(saveDraft)

    await waitFor(() => {
      expect(screen.getByText(/Draft saved successfully/i)).toBeTruthy()
    })
    expect(saveOptionPreferencesMock).toHaveBeenCalledWith({ courseIds: [courseAId, courseBId], mode: 'draft' })
    expect(screen.getByRole('button', { name: /Final submit/i })).toBeTruthy()
    expect(screen.queryByText('Option Form submitted')).toBeNull()
  })
})

describe('CapRegistrationForm Option Form entry point', () => {
  it('replaces Open Option Form with a submitted status and read-only view link', () => {
    render(
      <CapRegistrationForm
        {...registrationFormProps}
        registration={{
          ...registrationFormProps.registration,
          optionFormStatus: 'submitted',
          optionFormSubmittedAt: submittedAt,
        }}
      />,
    )

    expect(screen.getByText('Option Form Submitted')).toBeTruthy()
    expect(screen.getByText(/are now locked\. They cannot be changed\./)).toBeTruthy()
    const viewLink = screen.getByRole('link', { name: 'View Submitted Option Form' })
    expect(viewLink.getAttribute('href')).toBe('/student/option-form')
    expect(screen.queryByRole('link', { name: 'Open Option Form' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open Option Form' })).toBeNull()
    expect(screen.queryByText('Preferences Saved')).toBeNull()
  })

  it('keeps Open Option Form available for an editable draft during the window', () => {
    render(<CapRegistrationForm {...registrationFormProps} />)

    const openLink = screen.getByRole('link', { name: 'Open Option Form' })
    expect(openLink.getAttribute('href')).toBe('/student/option-form')
    expect(screen.queryByText('Option Form Submitted')).toBeNull()
    expect(screen.getByText('Preferences Saved')).toBeTruthy()
  })
})

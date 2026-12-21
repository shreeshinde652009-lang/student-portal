'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  ArrowLeft,
  BadgeCheck,
  CalendarDays,
  CheckCircle2,
  Clock3,
  FileCheck2,
  Info,
  ListOrdered,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react'
import CapOptionDirectory from '@/components/cap-option-directory'
import CapOptionPreferences, { SavedPreferenceList } from '@/components/cap-option-preferences'
import SubmitConfirmDialog from '@/components/cap-option-submit-dialog'
import { Button } from '@/components/ui/button'
import { saveOptionPreferences } from '@/app/student/option-form/actions'
import {
  formatOptionDateTime,
  MAX_OPTION_PREFERENCES,
  type DirectoryCollege,
  type DirectoryCourse,
  type OptionWindowState,
  type SavedPreference,
} from '@/lib/cap-options'

type BusyMode = 'draft' | 'final' | null

type CapOptionFormProps = {
  student: {
    fullName: string | null
    email: string | null
    mobile: string | null
    applicationNumber: string | null
    courseName: string | null
    examYear: number | null
  }
  hasApplication: boolean
  registration: {
    status: string
    submittedAt: string | null
    optionFormStatus: 'draft' | 'submitted'
    optionFormSubmittedAt: string | null
  } | null
  moduleEnabled: boolean
  windowState: OptionWindowState
  capSetting: {
    name: string
    optionFormOpensAt: string | null
    optionFormClosesAt: string | null
  } | null
  canEdit: boolean
  colleges: DirectoryCollege[]
  initialPreferences: SavedPreference[]
  lastSavedAt: string | null
  dataError: boolean
}

type NoticeTone = 'info' | 'waiting' | 'locked' | 'required' | 'submitted'

type Notice = {
  title: string
  description: string
  tone: NoticeTone
  actionHref?: string
  actionLabel?: string
}

function registrationStatusLabel(status: string | null) {
  if (status === 'submitted') return 'Submitted'
  if (status === 'draft') return 'Draft'
  if (status === 'locked') return 'Locked'
  return 'Not started'
}

export default function CapOptionForm({
  student,
  hasApplication,
  registration,
  moduleEnabled,
  windowState,
  capSetting,
  canEdit,
  colleges,
  initialPreferences,
  lastSavedAt,
  dataError,
}: CapOptionFormProps) {
  const maxPreferences = MAX_OPTION_PREFERENCES
  const [preferences, setPreferences] = useState<SavedPreference[]>(initialPreferences)
  const [savedIds, setSavedIds] = useState<string[]>(() => initialPreferences.map((preference) => preference.courseId))
  const [savedAt, setSavedAt] = useState<string | null>(lastSavedAt)
  const [submittedAt, setSubmittedAt] = useState<string | null>(
    registration?.optionFormStatus === 'submitted' ? registration.optionFormSubmittedAt : null,
  )
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<BusyMode>(null)
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const submissionLocked = submittedAt !== null
  const editingAllowed = canEdit && !dataError && !submissionLocked
  const workspaceVisible = canEdit || submissionLocked
  const selectedCourseIds = useMemo(() => new Set(preferences.map((preference) => preference.courseId)), [preferences])
  const limitReached = preferences.length >= maxPreferences
  const overLimit = preferences.length > maxPreferences
  const hasUnavailable = preferences.some((preference) => !preference.available)
  const currentIds = preferences.map((preference) => preference.courseId)
  const dirty = currentIds.length !== savedIds.length || currentIds.some((id, index) => id !== savedIds[index])

  const closesLabel = capSetting?.optionFormClosesAt
    ? formatOptionDateTime(capSetting.optionFormClosesAt)
    : 'the announced closing date'
  const opensLabel = capSetting?.optionFormOpensAt
    ? formatOptionDateTime(capSetting.optionFormOpensAt)
    : 'a date to be announced'

  useEffect(() => {
    if (!editingAllowed || !dirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [editingAllowed, dirty])

  function addPreference(college: DirectoryCollege, course: DirectoryCourse) {
    if (!editingAllowed || busy !== null) return
    setFeedback(null)
    if (preferences.length >= maxPreferences) {
      setFeedback({ kind: 'error', text: `You can select a maximum of ${maxPreferences} preferences. Remove a preference before adding another course.` })
      return
    }
    if (preferences.some((preference) => preference.courseId === course.id)) {
      setFeedback({ kind: 'error', text: 'This course is already in your preferences.' })
      return
    }
    setPreferences((current) => {
      if (current.length >= maxPreferences || current.some((preference) => preference.courseId === course.id)) {
        return current
      }
      return [
        ...current,
        {
          courseId: course.id,
          courseName: course.name,
          courseCode: course.code,
          collegeId: college.id,
          collegeName: college.name,
          collegeCode: college.code,
          available: true,
        },
      ]
    })
  }

  function movePreference(index: number, direction: -1 | 1) {
    if (!editingAllowed || busy !== null) return
    setFeedback(null)
    setPreferences((current) => {
      const target = index + direction
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function removePreference(index: number) {
    if (!editingAllowed || busy !== null) return
    setFeedback(null)
    setPreferences((current) => current.filter((_, itemIndex) => itemIndex !== index))
  }

  function validateBeforePersist(mode: BusyMode) {
    if (preferences.length === 0) {
      setFeedback({
        kind: 'error',
        text: mode === 'final'
          ? 'Select at least one preference before final submission.'
          : 'Select at least one preference before saving a draft.',
      })
      return false
    }
    if (preferences.length > maxPreferences) {
      setFeedback({ kind: 'error', text: `Remove preferences to bring the list to ${maxPreferences} or fewer.` })
      return false
    }
    if (hasUnavailable) {
      setFeedback({ kind: 'error', text: 'Remove preferences marked as no longer available before saving.' })
      return false
    }
    return true
  }

  async function persistPreferences(mode: 'draft' | 'final') {
    if (!editingAllowed || busy !== null) return
    if (!validateBeforePersist(mode)) return

    const courseIds = preferences.map((preference) => preference.courseId)
    setBusy(mode)
    setFeedback(null)

    try {
      const result = await saveOptionPreferences({ courseIds, mode })
      if (!result.ok) {
        setConfirmOpen(false)
        setFeedback({ kind: 'error', text: result.message })
        return
      }

      setSavedIds(courseIds)
      setSavedAt(result.savedAt)

      if (mode === 'final') {
        const submittedTimestamp = result.submittedAt ?? result.savedAt
        setSubmittedAt(submittedTimestamp)
        setConfirmOpen(false)
        setFeedback({
          kind: 'success',
          text: `Final submission successful. Your ${courseIds.length === 1 ? 'preference was' : `${courseIds.length} preferences were`} submitted on ${formatOptionDateTime(submittedTimestamp)} and ${courseIds.length === 1 ? 'is' : 'are'} now locked.`,
        })
      } else {
        setFeedback({
          kind: 'success',
          text: `Draft saved successfully on ${formatOptionDateTime(result.savedAt)}. You can return and edit it until the Option Form closes.`,
        })
      }
    } catch {
      setConfirmOpen(false)
      setFeedback({ kind: 'error', text: 'Your preferences could not be saved. Check your connection and try again.' })
    } finally {
      setBusy(null)
    }
  }

  function requestFinalSubmit() {
    if (!editingAllowed || busy !== null) return
    if (!validateBeforePersist('final')) return
    setFeedback(null)
    setConfirmOpen(true)
  }

  function goToPreferences() {
    document.getElementById('preferences-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const registrationStatus = registration?.status ?? null
  const registrationLabel = registrationStatusLabel(registrationStatus)
  const registrationSubmittedLabel = registration?.submittedAt
    ? formatOptionDateTime(registration.submittedAt)
    : 'Not submitted'
  const submittedLabel = submittedAt ? formatOptionDateTime(submittedAt) : 'Not submitted'

  let statusLabel = 'Not started'
  let StatusIcon = Clock3

  if (submissionLocked) {
    statusLabel = 'Final submitted'
    StatusIcon = BadgeCheck
  } else if (!moduleEnabled || windowState === 'disabled') {
    statusLabel = 'CAP disabled'
    StatusIcon = LockKeyhole
  } else if (!hasApplication) {
    statusLabel = 'Application required'
    StatusIcon = FileCheck2
  } else if (!registration) {
    statusLabel = 'Registration required'
    StatusIcon = Clock3
  } else if (registrationStatus === 'draft') {
    statusLabel = 'Registration in draft'
    StatusIcon = Clock3
  } else if (registrationStatus !== 'submitted') {
    statusLabel = 'Locked'
    StatusIcon = LockKeyhole
  } else if (windowState === 'unavailable') {
    statusLabel = 'Unavailable'
    StatusIcon = LockKeyhole
  } else if (windowState === 'not-open') {
    statusLabel = 'Not yet open'
    StatusIcon = CalendarDays
  } else if (windowState === 'closed') {
    statusLabel = 'Closed'
    StatusIcon = LockKeyhole
  } else if (preferences.length > 0) {
    statusLabel = dirty ? 'Unsaved changes' : 'Draft saved'
    StatusIcon = dirty ? Clock3 : CheckCircle2
  }

  let notice: Notice | null = null
  if (submissionLocked) {
    notice = {
      tone: 'submitted',
      title: 'Option Form submitted',
      description: `Your final preferences were submitted on ${submittedLabel} and are now locked. They cannot be changed.`,
    }
  } else if (!moduleEnabled || windowState === 'disabled') {
    notice = {
      tone: 'locked',
      title: 'CAP is currently disabled',
      description: 'The CAP Option Form will be available once CAP is enabled by the admission authority. Any saved preferences remain listed below.',
    }
  } else if (!hasApplication) {
    notice = {
      tone: 'required',
      title: 'No eligible application found',
      description: 'Complete your CET application first. Once it is available in your Student Portal, return here for the CAP Option Form.',
      actionHref: '/dashboard/linux-cs-registration',
      actionLabel: 'Open CET Registration',
    }
  } else if (!registration) {
    notice = {
      tone: 'required',
      title: 'CAP registration required',
      description: 'Submit your CAP registration before choosing preferences in the Option Form.',
      actionHref: '/student/cap-registration',
      actionLabel: 'Open CAP Registration',
    }
  } else if (registrationStatus === 'draft') {
    notice = {
      tone: 'required',
      title: 'CAP registration not submitted',
      description: 'Your CAP registration is still a draft. Submit it to unlock the Option Form.',
      actionHref: '/student/cap-registration',
      actionLabel: 'Open CAP Registration',
    }
  } else if (registrationStatus !== 'submitted') {
    notice = {
      tone: 'locked',
      title: 'Option Form locked',
      description: 'Your CAP registration is locked, so preferences can no longer be changed. Saved preferences are shown below.',
    }
  } else if (windowState === 'unavailable') {
    notice = {
      tone: 'locked',
      title: 'Option Form unavailable',
      description: 'The CAP Option Form is not available for your CAP cycle right now.',
    }
  } else if (windowState === 'not-open') {
    notice = {
      tone: 'waiting',
      title: 'Option Form not yet open',
      description: `The Option Form opens on ${opensLabel} and closes on ${closesLabel}. You can choose preferences once it opens.`,
    }
  } else if (windowState === 'closed') {
    notice = {
      tone: 'locked',
      title: 'Option Form deadline passed',
      description: `The Option Form closed on ${closesLabel}. Saved preferences can no longer be changed.`,
    }
  }

  const NoticeIcon = notice?.tone === 'submitted'
    ? BadgeCheck
    : notice?.tone === 'waiting'
    ? CalendarDays
    : notice?.tone === 'locked'
      ? LockKeyhole
      : notice?.tone === 'required'
        ? FileCheck2
        : Info

  const infoItems: Array<[string, string]> = [
    ['Candidate name', student.fullName ?? 'Not provided'],
    ['Application number', student.applicationNumber ?? 'Not assigned'],
    ['Course', student.courseName ?? 'Not provided'],
    ['Exam year', student.examYear ? String(student.examYear) : 'Not provided'],
    ['Email address', student.email ?? 'Not provided'],
    ['Mobile number', student.mobile ?? 'Not provided'],
    ['CAP registration', registrationLabel],
    ['CAP registration submitted', registrationSubmittedLabel],
  ]

  return (
    <main className="min-h-screen bg-secondary/30 px-4 pb-24 pt-5 text-foreground sm:px-8 sm:pt-8 lg:pb-8">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-card px-4 py-4 sm:px-6">
          <Link href="/dashboard" className="inline-flex items-center gap-2 rounded-md font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ArrowLeft aria-hidden="true" size={18} /> Back to Dashboard
          </Link>
          <span className="text-sm font-semibold text-muted-foreground">Academic Year 2026–27</span>
        </header>

        <section className="mt-5 overflow-hidden border border-border bg-card shadow-sm sm:mt-7">
          <div className="flex flex-col items-center gap-4 border-b border-border px-5 py-6 text-center sm:flex-row sm:justify-center sm:gap-5 sm:text-left">
            <img src="/ashoka-emblem.png" alt="Government of Maharashtra emblem" className="size-14 object-contain" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Government of Maharashtra</p>
              <h1 className="mt-1 text-xl font-bold text-primary sm:text-2xl">State Common Entrance Test Cell</h1>
              <p className="mt-1 text-sm text-muted-foreground">Centralised Admission Process · 2026–27</p>
            </div>
            <img src="/cet-logo.png" alt="State CET Cell logo" className="size-14 object-contain" />
          </div>

          <div className="flex flex-wrap items-start justify-between gap-5 px-5 py-6 sm:px-8 sm:py-8">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-[0.17em] text-accent-foreground">Student Portal</p>
              <h2 className="mt-2 text-3xl font-bold text-balance text-primary">CAP Option Form</h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
                Search approved colleges, choose up to 20 course preferences in the order you want them considered, and save or submit your CAP Option Form.
              </p>
            </div>
            <div className="inline-flex items-center gap-2 border border-border bg-secondary px-3 py-2 text-sm font-semibold" aria-live="polite">
              <StatusIcon aria-hidden="true" size={18} />
              <span>{statusLabel}</span>
            </div>
          </div>

          {feedback && (
            <div
              role={feedback.kind === 'error' ? 'alert' : 'status'}
              className={`mx-5 mb-5 flex items-start gap-2 border px-4 py-3 text-sm leading-relaxed sm:mx-8 ${feedback.kind === 'error' ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-primary/25 bg-primary/5 text-primary'}`}
            >
              {feedback.kind === 'error'
                ? <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
                : <CheckCircle2 aria-hidden="true" size={17} className="mt-0.5 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          {dataError && (
            <div role="alert" className="mx-5 mb-5 border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-relaxed text-destructive sm:mx-8">
              Some Option Form information could not be loaded. Refresh the page before saving or submitting.
            </div>
          )}

          {notice && (
            <div className="mx-5 mb-8 border border-border bg-background p-5 sm:mx-8 sm:p-7">
              <div className="flex items-start gap-3">
                <NoticeIcon className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                <div>
                  <h3 className="font-semibold text-primary">{notice.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{notice.description}</p>
                  {notice.actionHref && notice.actionLabel && (
                    <Link href={notice.actionHref} className="mt-4 inline-flex font-semibold text-primary underline underline-offset-4">
                      {notice.actionLabel}
                    </Link>
                  )}
                </div>
              </div>
            </div>
          )}

          <section className="border-t border-border px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="student-info-title">
            <div className="flex items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center border border-border bg-secondary text-primary">
                <ShieldCheck aria-hidden="true" size={20} />
              </span>
              <div>
                <h3 id="student-info-title" className="font-semibold text-primary">Student and application information</h3>
                <p className="text-sm text-muted-foreground">Verified details from your application and CAP registration</p>
              </div>
            </div>

            <dl className="mt-5 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-4">
              {infoItems.map(([label, value]) => (
                <div key={label} className="border-b border-border py-3">
                  <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                  <dd className="mt-1 break-words text-sm font-semibold text-foreground">{value}</dd>
                </div>
              ))}
            </dl>

            {capSetting && (
              <p className="mt-5 flex items-start gap-2 border-l-2 border-accent bg-secondary/70 px-3 py-2.5 text-sm leading-relaxed text-foreground">
                <CalendarDays aria-hidden="true" size={17} className="mt-0.5 shrink-0 text-primary" />
                <span>
                  {capSetting.name} Option Form: opens {opensLabel} and closes {closesLabel}. All times are India Standard Time (IST).
                </span>
              </p>
            )}
          </section>

          {workspaceVisible && (
            <div className="grid border-t border-border lg:grid-cols-[1.15fr_0.85fr]">
              <div className="border-b border-border px-5 py-6 sm:px-8 sm:py-7 lg:border-b-0 lg:border-r">
                <CapOptionDirectory
                  colleges={colleges}
                  query={query}
                  onQueryChange={setQuery}
                  selectedCourseIds={selectedCourseIds}
                  editingAllowed={editingAllowed}
                  busy={busy !== null}
                  limitReached={limitReached}
                  maxPreferences={maxPreferences}
                  readOnlyNote={submissionLocked ? 'Your final preferences have been submitted and are permanently locked. Course selection is read-only.' : null}
                  onAdd={addPreference}
                />
              </div>
              <div id="preferences-panel" className="scroll-mt-4 px-5 py-6 sm:px-8 sm:py-7">
                <CapOptionPreferences
                  preferences={preferences}
                  maxPreferences={maxPreferences}
                  editingAllowed={editingAllowed}
                  busy={busy}
                  dirty={dirty}
                  savedAt={savedAt}
                  submittedAt={submittedAt}
                  hasUnavailable={hasUnavailable}
                  overLimit={overLimit}
                  closesLabel={closesLabel}
                  onMove={movePreference}
                  onRemove={removePreference}
                  onSaveDraft={() => persistPreferences('draft')}
                  onRequestFinalSubmit={requestFinalSubmit}
                />
              </div>
            </div>
          )}

          {!workspaceVisible && preferences.length > 0 && (
            <section className="border-t border-border px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="saved-preferences-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="saved-preferences-title" className="font-semibold text-primary">Saved preferences</h3>
                <span className="inline-flex items-center border border-border bg-secondary px-2.5 py-1 text-sm font-semibold text-primary">
                  {preferences.length} / {maxPreferences}
                </span>
              </div>
              <SavedPreferenceList preferences={preferences} />
              {savedAt && (
                <p className="mt-3 text-xs text-muted-foreground">Last saved {formatOptionDateTime(savedAt)}</p>
              )}
            </section>
          )}

          <footer className="flex flex-col gap-3 border-t border-border px-5 py-4 text-xs leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
            <span>State Common Entrance Test Cell · Student services</span>
            <Link href="/student/cap-registration" className="font-semibold text-primary underline underline-offset-4">
              View CAP Registration
            </Link>
          </footer>
        </section>
      </div>

      {editingAllowed && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] lg:hidden">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-primary" aria-live="polite">{preferences.length} / {maxPreferences} selected</p>
              <p className="truncate text-xs text-muted-foreground">
                {dirty ? 'Unsaved changes' : hasUnavailable ? 'Remove unavailable preferences' : savedAt ? 'All changes saved' : 'Not saved yet'}
              </p>
            </div>
            <Button type="button" className="h-10 shrink-0 gap-2 px-4" onClick={goToPreferences}>
              <ListOrdered aria-hidden="true" /> Review &amp; submit
            </Button>
          </div>
        </div>
      )}

      <SubmitConfirmDialog
        open={confirmOpen}
        preferences={preferences}
        busy={busy === 'final'}
        onDismiss={() => setConfirmOpen(false)}
        onConfirm={() => persistPreferences('final')}
      />
    </main>
  )
}

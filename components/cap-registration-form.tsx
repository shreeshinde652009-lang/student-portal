'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, BadgeCheck, CalendarDays, Check, ClipboardList, Clock3, FileCheck2, FileUp, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { formatOptionDateTime } from '@/lib/cap-options'
import { createClient } from '@/lib/supabase/client'

type JsonRecord = Record<string, unknown>
type RegistrationStatus = 'draft' | 'submitted' | 'locked' | null

type CapDocument = {
  id: string
  file_name: string
  file_size: number | null
  created_at: string
  signed_url: string | null
}

type Props = {
  userId: string
  email: string
  application: null | {
    id: string
    applicationNumber: string | null
    courseName: string | null
    examYear: number
    personalData: JsonRecord
    academicData: JsonRecord
  }
  profile: null | {
    full_name: string | null
    mobile: string | null
    date_of_birth: string | null
    category: string | null
    domicile_state: string | null
  }
  capSetting: null | {
    id: string
    name: string
    is_active: boolean
    registration_opens_at: string | null
    registration_closes_at: string | null
    option_form_opens_at: string | null
    option_form_closes_at: string | null
  }
  moduleEnabled: boolean
  registration: null | {
    status: RegistrationStatus
    submitted_at: string | null
    cap_setting_id: string
    optionFormStatus: 'draft' | 'submitted'
    optionFormSubmittedAt: string | null
  }
  hasSavedPreferences: boolean
  documents: CapDocument[]
  dataError: boolean
}

const acceptedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png'])
const maxFileSize = 10 * 1024 * 1024

function value(...values: unknown[]) {
  const found = values.find((item) => typeof item === 'string' || typeof item === 'number')
  return found === undefined || found === null || found === '' ? 'Not provided' : String(found)
}

function formatDate(date: string | null | undefined) {
  if (!date) return 'To be announced'
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return 'To be announced'
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata',
  }).format(parsed)
}

function formatFileSize(size: number | null) {
  if (!size || size < 1) return 'File size unavailable'
  return size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function statusLabel(status: RegistrationStatus) {
  if (status === 'draft') return 'CAP Registration Pending'
  if (status === 'submitted') return 'CAP Registration Submitted'
  if (status === 'locked') return 'CAP Registration Locked'
  return 'CAP Registration Pending'
}

export default function CapRegistrationForm({
  userId,
  email,
  application,
  profile,
  capSetting,
  moduleEnabled,
  registration,
  hasSavedPreferences,
  documents: initialDocuments,
  dataError,
}: Props) {
  const [status, setStatus] = useState<RegistrationStatus>(registration?.status ?? null)
  const [documents, setDocuments] = useState(initialDocuments)
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState<'draft' | 'submit' | 'upload' | null>(null)
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const now = Date.now()
  const opensAt = capSetting?.registration_opens_at ? new Date(capSetting.registration_opens_at).getTime() : null
  const closesAt = capSetting?.registration_closes_at ? new Date(capSetting.registration_closes_at).getTime() : null
  const beforeOpen = opensAt !== null && now < opensAt
  const afterClose = closesAt !== null && now > closesAt
  const registrationOpen = Boolean(moduleEnabled && capSetting && !beforeOpen && !afterClose)
  const terminalStatus = status === 'submitted' || status === 'locked'
  const canEdit = Boolean(application && registrationOpen && !terminalStatus)

  const registrationSubmitted = status === 'submitted' || status === 'locked'
  const optionOpensAt = capSetting?.option_form_opens_at ? new Date(capSetting.option_form_opens_at).getTime() : null
  const optionClosesAt = capSetting?.option_form_closes_at ? new Date(capSetting.option_form_closes_at).getTime() : null
  const optionBeforeOpen = optionOpensAt !== null && now < optionOpensAt
  const optionAfterClose = optionClosesAt !== null && now > optionClosesAt
  const optionWindowOpen = Boolean(moduleEnabled && capSetting?.is_active && !optionBeforeOpen && !optionAfterClose)
  const optionFormSubmitted = registration?.optionFormStatus === 'submitted'
  const optionFormSubmittedAt = registration?.optionFormSubmittedAt ?? null
  const canOpenOptionForm = Boolean(application && status === 'submitted' && optionWindowOpen)

  let optionStatusLabel = 'Option Form Not Started'
  let optionStatusTone: 'open' | 'closed' | 'waiting' | 'submitted' = 'waiting'
  let optionStatusDescription = 'Complete your CET application and submit your CAP Registration to unlock the Option Form.'

  if (application && registrationSubmitted) {
    if (optionFormSubmitted) {
      optionStatusLabel = 'Option Form Submitted'
      optionStatusTone = 'submitted'
      optionStatusDescription = `Your final preferences were submitted on ${formatOptionDateTime(optionFormSubmittedAt)} and are now locked. They cannot be changed.`
    } else if (status !== 'submitted') {
      optionStatusLabel = 'Option Form Closed'
      optionStatusTone = 'closed'
      optionStatusDescription = 'Your CAP Registration is locked, so Option Form preferences can no longer be changed.'
    } else if (!moduleEnabled || !capSetting || !capSetting.is_active) {
      optionStatusDescription = 'The Option Form has not been enabled by the admission authority yet.'
    } else if (optionAfterClose) {
      optionStatusLabel = 'Option Form Closed'
      optionStatusTone = 'closed'
      optionStatusDescription = `The Option Form closed on ${formatOptionDateTime(capSetting.option_form_closes_at)}. Option Form preferences can no longer be changed.`
    } else if (optionBeforeOpen) {
      optionStatusDescription = `The Option Form opens on ${formatOptionDateTime(capSetting.option_form_opens_at)} and closes on ${formatOptionDateTime(capSetting.option_form_closes_at)}. You can choose preferences once it opens.`
    } else {
      optionStatusLabel = 'Option Form Open'
      optionStatusTone = 'open'
      optionStatusDescription = 'Your CAP Registration is submitted. Open the Option Form to choose and save your college and course preferences.'
    }
  } else if (application && !registrationSubmitted) {
    optionStatusDescription = 'Submit your CAP Registration to unlock the Option Form.'
  }

  const personal = application?.personalData ?? {}
  const academic = application?.academicData ?? {}
  const candidateName = value(profile?.full_name, personal.fullName)
  const details = [
    ['Full name', candidateName],
    ['Application number', application?.applicationNumber ?? 'Not assigned'],
    ['Course', application?.courseName ?? 'Not provided'],
    ['Exam year', application?.examYear ?? 'Not provided'],
    ['Date of birth', value(profile?.date_of_birth, personal.dateOfBirth)],
    ['Category', value(profile?.category)],
    ['Mobile number', value(profile?.mobile, personal.mobile)],
    ['Email address', email || value(personal.email)],
    ['Domicile state', value(profile?.domicile_state, personal.state)],
    ['School / college', value(academic.schoolName)],
    ['Board', value(academic.board)],
  ]

  async function saveDraft() {
    if (!application || !capSetting || !canEdit) return
    setBusy('draft')
    setFeedback(null)
    const supabase = createClient()
    const { error } = await supabase.from('cap_registrations').upsert({
      application_id: application.id,
      cap_setting_id: capSetting.id,
      status: 'draft',
      updated_at: new Date().toISOString(),
    }, { onConflict: 'application_id' })

    if (error) {
      setFeedback({ kind: 'error', text: 'Your draft could not be saved. Please refresh and try again.' })
    } else {
      setStatus('draft')
      setFeedback({ kind: 'success', text: 'Your CAP registration draft has been saved.' })
    }
    setBusy(null)
  }

  async function submitRegistration() {
    if (!application || !capSetting || !canEdit) return
    if (!confirmed) {
      setFeedback({ kind: 'error', text: 'Confirm that your application details are correct before submitting.' })
      return
    }

    setBusy('submit')
    setFeedback(null)
    const supabase = createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user || user.id !== userId) {
      setFeedback({ kind: 'error', text: 'Your session has expired. Sign in again to continue.' })
      setBusy(null)
      return
    }

    const { error } = await supabase.rpc('submit_cap_registration', {
      p_application_id: application.id,
      p_cap_setting_id: capSetting.id,
    })

    if (error) {
      const message = error.message.toLowerCase()
      const text = message.includes('not open') || message.includes('disabled')
        ? 'CAP registration is not currently open. Refresh this page for the latest schedule.'
        : message.includes('already been submitted')
          ? 'This CAP registration has already been submitted or locked.'
          : 'Your CAP registration could not be submitted. Please refresh and try again.'
      setFeedback({ kind: 'error', text })
    } else {
      setStatus('submitted')
      setFeedback({ kind: 'success', text: 'Your CAP registration has been submitted successfully.' })
    }
    setBusy(null)
  }

  function chooseFiles(fileList: FileList | null) {
    const files = Array.from(fileList ?? [])
    setFeedback(null)
    const invalidFile = files.find((file) => !acceptedTypes.has(file.type) || file.size > maxFileSize)
    if (invalidFile) {
      setSelectedFiles([])
      setFeedback({ kind: 'error', text: 'Use PDF, JPG, or PNG files no larger than 10 MB each.' })
      return
    }
    if (files.length + documents.length > 5) {
      setSelectedFiles([])
      setFeedback({ kind: 'error', text: 'You can attach up to 5 supporting documents.' })
      return
    }
    setSelectedFiles(files)
  }

  async function uploadDocuments() {
    if (!application || !canEdit || selectedFiles.length === 0) return
    setBusy('upload')
    setFeedback(null)
    const supabase = createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user || user.id !== userId) {
      setFeedback({ kind: 'error', text: 'Your session has expired. Sign in again to upload documents.' })
      setBusy(null)
      return
    }

    const uploaded: CapDocument[] = []
    let uploadFailed = false
    for (const file of selectedFiles) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-100) || 'document'
      const ownerFolder = application.applicationNumber ?? application.id
      const path = `${user.id}/${ownerFolder}/cap/${crypto.randomUUID()}-${safeName}`
      const { error: uploadError } = await supabase.storage.from('documents').upload(path, file, {
        contentType: file.type,
        upsert: false,
      })

      if (uploadError) {
        uploadFailed = true
        break
      }

      const { error: recordError } = await supabase.from('documents').insert({
        application_id: application.id,
        user_id: user.id,
        document_type: 'cap_supporting_document',
        file_name: file.name,
        mime_type: file.type,
        file_size: file.size,
        storage_path: path,
      })

      if (recordError) {
        uploadFailed = true
        await supabase.storage.from('documents').remove([path])
        break
      }

      const { data: signed } = await supabase.storage.from('documents').createSignedUrl(path, 3600)
      uploaded.push({
        id: crypto.randomUUID(),
        file_name: file.name,
        file_size: file.size,
        created_at: new Date().toISOString(),
        signed_url: signed?.signedUrl ?? null,
      })
    }

    if (uploaded.length > 0) {
      setDocuments((current) => [...uploaded, ...current])
      setSelectedFiles([])
      if (fileInput.current) fileInput.current.value = ''
      setFeedback(uploadFailed
        ? { kind: 'error', text: `${uploaded.length} file(s) uploaded. The remaining document could not be saved; try it again.` }
        : { kind: 'success', text: `${uploaded.length} supporting ${uploaded.length === 1 ? 'document was' : 'documents were'} uploaded.` })
    } else if (uploadFailed) {
      setFeedback({ kind: 'error', text: 'The selected document could not be saved. Please try again.' })
    }
    setBusy(null)
  }

  return (
    <main className="min-h-screen bg-secondary/30 px-4 py-5 text-foreground sm:px-8 sm:py-8">
      <div className="mx-auto max-w-5xl">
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
              <h2 className="mt-2 text-3xl font-bold text-primary text-balance">CAP Registration</h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
                Review the details from your existing application, attach supporting documents, and save or submit your CAP registration.
              </p>
            </div>
            <div className="inline-flex items-center gap-2 border border-border bg-secondary px-3 py-2 text-sm font-semibold" aria-live="polite">
              {status === 'submitted' ? <BadgeCheck aria-hidden="true" size={18} /> : status === 'locked' ? <LockKeyhole aria-hidden="true" size={18} /> : <Clock3 aria-hidden="true" size={18} />}
              <span>{statusLabel(status)}</span>
            </div>
          </div>

          {feedback && (
            <div role={feedback.kind === 'error' ? 'alert' : 'status'} className={`mx-5 mb-5 border px-4 py-3 text-sm leading-relaxed sm:mx-8 ${feedback.kind === 'error' ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-primary/25 bg-primary/5 text-primary'}`}>
              {feedback.text}
            </div>
          )}

          {dataError && (
            <div role="alert" className="mx-5 mb-5 border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-relaxed text-destructive sm:mx-8">
              Some registration information could not be loaded. Refresh the page before saving or submitting.
            </div>
          )}

          {!application ? (
            <div className="mx-5 mb-8 border border-border bg-background p-5 sm:mx-8 sm:p-7">
              <div className="flex items-start gap-3">
                <FileCheck2 className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                <div>
                  <h3 className="font-semibold text-primary">No eligible application found</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Complete your CET application first. Once it is available in your Student Portal, return here to continue with CAP registration.</p>
                  <Link href="/dashboard/linux-cs-registration" className="mt-4 inline-flex font-semibold text-primary underline underline-offset-4">Open CET Registration</Link>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid gap-0 border-t border-border lg:grid-cols-[1.15fr_0.85fr]">
              <section className="border-b border-border px-5 py-6 sm:px-8 sm:py-7 lg:border-b-0 lg:border-r" aria-labelledby="application-details-title">
                <div className="flex items-center gap-3">
                  <span className="grid size-10 place-items-center border border-border bg-secondary text-primary"><ShieldCheck aria-hidden="true" size={20} /></span>
                  <div>
                    <h3 id="application-details-title" className="font-semibold text-primary">Application details</h3>
                    <p className="text-sm text-muted-foreground">Read-only details from your CET application</p>
                  </div>
                </div>
                <dl className="mt-5 grid gap-x-5 sm:grid-cols-2">
                  {details.map(([label, detail]) => (
                    <div key={label} className="border-b border-border py-3">
                      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                      <dd className="mt-1 break-words text-sm font-semibold text-foreground">{detail}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <div className="flex flex-col">
                <section className="border-b border-border px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="window-title">
                  <div className="flex items-center gap-3">
                    <span className="grid size-10 place-items-center border border-border bg-secondary text-primary"><CalendarDays aria-hidden="true" size={20} /></span>
                    <div>
                      <h3 id="window-title" className="font-semibold text-primary">Registration window</h3>
                      <p className="text-sm text-muted-foreground">{capSetting?.name ?? 'CAP schedule'}</p>
                    </div>
                  </div>
                  {capSetting ? (
                    <dl className="mt-4 grid gap-3 text-sm">
                      <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">Opens</dt><dd className="text-right font-medium">{formatDate(capSetting.registration_opens_at)}</dd></div>
                      <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">Closes</dt><dd className="text-right font-medium">{formatDate(capSetting.registration_closes_at)}</dd></div>
                    </dl>
                  ) : <p className="mt-4 text-sm leading-relaxed text-muted-foreground">The CAP schedule has not been published yet.</p>}
                  <p className="mt-4 border-l-2 border-accent bg-secondary/70 px-3 py-2 text-sm leading-relaxed text-foreground">
                    {!moduleEnabled ? 'CAP registration is currently disabled.' : beforeOpen ? 'Registration has not opened yet.' : afterClose ? 'The registration window has closed.' : capSetting ? 'Registration is open.' : 'Registration is not available yet.'}
                  </p>
                </section>

                <section className="flex-1 px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="documents-title">
                  <div className="flex items-center gap-3">
                    <span className="grid size-10 place-items-center border border-border bg-secondary text-primary"><FileUp aria-hidden="true" size={20} /></span>
                    <div>
                      <h3 id="documents-title" className="font-semibold text-primary">Supporting documents</h3>
                      <p className="text-sm text-muted-foreground">PDF, JPG, or PNG · up to 10 MB each</p>
                    </div>
                  </div>
                  <p className="mt-4 text-sm leading-relaxed text-muted-foreground">Upload documents relevant to your CAP application. Specific requirements are set by the admission authority; this portal does not mark any document type as mandatory.</p>

                  {documents.length > 0 && (
                    <ul className="mt-4 flex flex-col gap-2" aria-label="Uploaded CAP supporting documents">
                      {documents.map((document) => (
                        <li key={document.id} className="flex items-center justify-between gap-3 border border-border bg-background px-3 py-2.5 text-sm">
                          <span className="flex min-w-0 items-center gap-2"><Check aria-hidden="true" className="shrink-0 text-primary" size={16} /><span className="truncate font-medium">{document.file_name}</span></span>
                          <span className="shrink-0 text-xs text-muted-foreground">{formatFileSize(document.file_size)}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <input
                      ref={fileInput}
                      id="cap-documents"
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                      multiple
                      disabled={!canEdit || busy !== null || documents.length >= 5}
                      onChange={(event) => chooseFiles(event.target.files)}
                      className="sr-only"
                      aria-describedby="cap-documents-help"
                    />
                    <label htmlFor="cap-documents" className={`inline-flex min-h-10 cursor-pointer items-center gap-2 border border-border px-3 py-2 text-sm font-semibold text-primary transition hover:bg-secondary focus-within:outline-none focus-within:ring-2 focus-within:ring-ring ${(!canEdit || busy !== null || documents.length >= 5) ? 'pointer-events-none opacity-50' : ''}`}>
                      <FileUp aria-hidden="true" size={17} /> Choose files
                    </label>
                    <span id="cap-documents-help" className="text-xs text-muted-foreground">{selectedFiles.length ? `${selectedFiles.length} file(s) selected` : `${documents.length}/5 uploaded`}</span>
                  </div>
                  {selectedFiles.length > 0 && canEdit && (
                    <Button type="button" variant="outline" className="mt-3" disabled={busy !== null} onClick={uploadDocuments}>
                      {busy === 'upload' ? 'Uploading…' : 'Upload selected files'}
                    </Button>
                  )}
                </section>
              </div>
            </div>
          )}

          <section className="border-t border-border px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="option-form-title">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center border border-border bg-secondary text-primary"><ClipboardList aria-hidden="true" size={20} /></span>
                <div>
                  <h3 id="option-form-title" className="font-semibold text-primary">Option Form</h3>
                  <p className="text-sm text-muted-foreground">Choose and save your college and course preferences</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-2 border px-3 py-2 text-sm font-semibold ${optionStatusTone === 'open' || optionStatusTone === 'submitted' ? 'border-primary/25 bg-primary/5 text-primary' : 'border-border bg-secondary text-foreground'}`} aria-live="polite">
                  {optionStatusTone === 'submitted' ? <BadgeCheck aria-hidden="true" size={18} /> : optionStatusTone === 'open' ? <BadgeCheck aria-hidden="true" size={18} /> : optionStatusTone === 'closed' ? <LockKeyhole aria-hidden="true" size={18} /> : <Clock3 aria-hidden="true" size={18} />}
                  <span>{optionStatusLabel}</span>
                </span>
                {hasSavedPreferences && !optionFormSubmitted && (
                  <span className="inline-flex items-center gap-2 border border-border bg-background px-3 py-2 text-sm font-semibold text-primary">
                    <Check aria-hidden="true" size={16} /> Preferences Saved
                  </span>
                )}
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{optionStatusDescription}</p>

            {capSetting && status === 'submitted' && (
              <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2 sm:gap-4">
                <div className="flex flex-col gap-1 border-b border-border py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4"><dt className="text-muted-foreground">Option Form opens</dt><dd className="font-medium sm:text-right">{formatOptionDateTime(capSetting.option_form_opens_at)}</dd></div>
                <div className="flex flex-col gap-1 border-b border-border py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4"><dt className="text-muted-foreground">Option Form closes</dt><dd className="font-medium sm:text-right">{formatOptionDateTime(capSetting.option_form_closes_at)}</dd></div>
              </dl>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              {optionFormSubmitted ? (
                <Link href="/student/option-form" className={buttonVariants({ variant: 'outline', className: 'h-10 px-4' })}>
                  View Submitted Option Form
                </Link>
              ) : canOpenOptionForm ? (
                <Link href="/student/option-form" className={buttonVariants({ className: 'h-10 px-4' })}>
                  Open Option Form
                </Link>
              ) : (
                <Button type="button" className="h-10 px-4" disabled>
                  Open Option Form
                </Button>
              )}
              {!canOpenOptionForm && !optionFormSubmitted && (
                <p className="text-xs leading-relaxed text-muted-foreground">The Option Form becomes available only after your CAP Registration is submitted, the Option Form is enabled, and its date window is open.</p>
              )}
            </div>
          </section>

          {application && (
            <section className="border-t border-border bg-secondary/50 px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="declaration-title">
              <h3 id="declaration-title" className="font-semibold text-primary">Review and submit</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">CAP registration saves your status and attached documents. This existing portal schema does not store separate CAP answer fields, so your application details above remain read-only.</p>
              <label className={`mt-4 flex cursor-pointer items-start gap-3 border border-border bg-card p-4 text-sm leading-relaxed ${terminalStatus ? 'opacity-70' : ''}`}>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={!canEdit}
                  className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <span>I confirm that the details shown are accurate to the best of my knowledge and that my supporting documents are correct.</span>
              </label>

              <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="inline-flex items-center gap-2 text-xs leading-relaxed text-muted-foreground"><ShieldCheck aria-hidden="true" size={16} /> Your registration is protected by your signed-in account.</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" variant="outline" onClick={saveDraft} disabled={!canEdit || dataError || busy !== null}>
                    {busy === 'draft' ? 'Saving…' : 'Save draft'}
                  </Button>
                  <Button type="button" onClick={submitRegistration} disabled={!canEdit || dataError || busy !== null}>
                    {busy === 'submit' ? 'Submitting…' : 'Final submit'}
                  </Button>
                </div>
              </div>
              {terminalStatus && registration?.submitted_at && (
                <p className="mt-4 text-sm text-muted-foreground">Submitted on {formatDate(registration.submitted_at)}. This registration is read-only.</p>
              )}
              {!registrationOpen && !terminalStatus && (
                <p className="mt-4 text-sm text-muted-foreground">Draft saving and submission are available only during the active CAP registration window.</p>
              )}
            </section>
          )}

          <footer className="flex flex-col gap-3 border-t border-border px-5 py-4 text-xs leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
            <span>State Common Entrance Test Cell · Student services</span>
          </footer>
        </section>
      </div>
    </main>
  )
}

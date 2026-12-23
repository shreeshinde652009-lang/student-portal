'use client'

import { useEffect, useRef } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SavedPreference } from '@/lib/cap-options'

type SubmitConfirmDialogProps = {
  open: boolean
  preferences: SavedPreference[]
  busy: boolean
  onDismiss: () => void
  onConfirm: () => void
}

export default function SubmitConfirmDialog({
  open,
  preferences,
  busy,
  onDismiss,
  onConfirm,
}: SubmitConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      dialog.querySelector<HTMLElement>('#cap-option-cancel-button')?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="confirm-submit-title"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[34rem] overflow-y-auto rounded-lg border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-foreground/50"
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) onDismiss()
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      onClose={onDismiss}
    >
      {open && (
        <div className="p-6">
          <p className="text-xs font-bold uppercase tracking-[0.17em] text-accent-foreground">CAP Option Form</p>
          <h2 id="confirm-submit-title" className="mt-2 text-2xl font-bold text-balance text-primary">Confirm final submission</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Review your preferences in priority order. Once submitted, they will be recorded against your CAP registration and the Option Form will be locked.
          </p>

          <ol className="mt-4 max-h-64 overflow-y-auto border border-border bg-background" aria-label="Preferences to be submitted">
            {preferences.map((preference, index) => (
              <li key={preference.courseId} className="flex items-start gap-3 border-b border-border px-3 py-2.5 text-sm last:border-b-0">
                <span className="grid size-6 shrink-0 place-items-center bg-primary text-xs font-bold text-primary-foreground" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block break-words font-semibold">{preference.courseName ?? 'Course no longer listed'}</span>
                  <span className="block break-words text-xs text-muted-foreground">
                    {preference.collegeName ?? 'College details unavailable'}
                  </span>
                </span>
              </li>
            ))}
          </ol>

          <p className="mt-4 border-l-2 border-accent bg-secondary/70 px-3 py-2 text-sm leading-relaxed text-foreground">
            Final submission is permanent. After you confirm, these preferences cannot be changed, even if the Option Form deadline has not passed yet.
          </p>

          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button id="cap-option-cancel-button" type="button" variant="outline" className="h-10 px-4" onClick={onDismiss} disabled={busy}>
              Go back and edit
            </Button>
            <Button type="button" className="h-10 gap-2 px-4" onClick={onConfirm} disabled={busy}>
              <Send aria-hidden="true" /> {busy ? 'Submitting…' : 'Confirm final submission'}
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}

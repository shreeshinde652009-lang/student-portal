'use client'

import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  CheckCircle2,
  CircleDot,
  ListOrdered,
  Save,
  Send,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatOptionDateTime, type SavedPreference } from '@/lib/cap-options'

type BusyMode = 'draft' | 'final' | null

type PreferencePanelProps = {
  preferences: SavedPreference[]
  maxPreferences: number
  editingAllowed: boolean
  busy: BusyMode
  dirty: boolean
  savedAt: string | null
  submittedAt: string | null
  hasUnavailable: boolean
  overLimit: boolean
  closesLabel: string
  onMove: (index: number, direction: -1 | 1) => void
  onRemove: (index: number) => void
  onSaveDraft: () => void
  onRequestFinalSubmit: () => void
}

function PreferenceDescription({ preference }: { preference: SavedPreference }) {
  return (
    <>
      <p className="break-words text-sm font-semibold text-foreground">
        {preference.courseName ?? 'Course no longer listed'}
      </p>
      <p className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">
        {preference.collegeName
          ? `${preference.collegeName}${preference.collegeCode ? ` (${preference.collegeCode})` : ''}`
          : 'College details unavailable'}
        {preference.courseCode ? ` · Course code ${preference.courseCode}` : ''}
      </p>
    </>
  )
}

export function SavedPreferenceList({ preferences }: { preferences: SavedPreference[] }) {
  return (
    <ol className="mt-4 flex flex-col gap-2" aria-label="Saved course preferences">
      {preferences.map((preference, index) => (
        <li key={preference.courseId} className="flex items-start gap-3 border border-border bg-background px-3 py-3">
          <span className="grid size-7 shrink-0 place-items-center bg-primary text-xs font-bold text-primary-foreground" aria-hidden="true">
            {index + 1}
          </span>
          <div className="min-w-0">
            <PreferenceDescription preference={preference} />
            <span className="sr-only">Preference {index + 1}</span>
          </div>
        </li>
      ))}
    </ol>
  )
}

export default function CapOptionPreferences({
  preferences,
  maxPreferences,
  editingAllowed,
  busy,
  dirty,
  savedAt,
  submittedAt,
  hasUnavailable,
  overLimit,
  closesLabel,
  onMove,
  onRemove,
  onSaveDraft,
  onRequestFinalSubmit,
}: PreferencePanelProps) {
  const count = preferences.length
  const progress = Math.min(100, (count / maxPreferences) * 100)
  const saveBlocked = busy !== null || count === 0 || overLimit || hasUnavailable

  return (
    <section aria-labelledby="preferences-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center border border-border bg-secondary text-primary">
            <ListOrdered aria-hidden="true" size={20} />
          </span>
          <div>
            <h3 id="preferences-title" className="font-semibold text-primary">Your preferences</h3>
            <p className="text-sm text-muted-foreground">Higher preferences are considered first</p>
          </div>
        </div>
        <span className="inline-flex items-center border border-border bg-secondary px-2.5 py-1 text-sm font-semibold text-primary" aria-live="polite">
          {count} / {maxPreferences}
        </span>
      </div>

      <div
        className="mt-4 h-1.5 w-full overflow-hidden bg-secondary"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={maxPreferences}
        aria-valuenow={Math.min(count, maxPreferences)}
        aria-label="Preferences selected"
      >
        <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${progress}%` }} />
      </div>

      {submittedAt && (
        <div className="mt-4 border border-primary/25 bg-primary/5 px-4 py-3 text-sm leading-relaxed" role="status">
          <p className="flex items-center gap-2 font-semibold text-primary">
            <BadgeCheck aria-hidden="true" size={18} /> Final submission successful
          </p>
          <p className="mt-1 text-foreground">
            Your preferences were submitted on {formatOptionDateTime(submittedAt)}.
          </p>
        </div>
      )}

      {count === 0 ? (
        <div className="mt-5 border border-dashed border-border bg-background px-4 py-6 text-sm leading-relaxed text-muted-foreground">
          {editingAllowed
            ? 'No preferences selected yet. Search colleges and add courses in the order you want them considered.'
            : 'No preferences have been saved for this CAP registration yet.'}
        </div>
      ) : (
        <ol className="mt-5 flex flex-col gap-2" aria-label="Selected course preferences in priority order">
          {preferences.map((preference, index) => (
            <li key={preference.courseId} className="flex items-start gap-3 border border-border bg-background px-3 py-3">
              <span className="grid size-7 shrink-0 place-items-center bg-primary text-xs font-bold text-primary-foreground" aria-hidden="true">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <PreferenceDescription preference={preference} />
                <span className="sr-only">Preference {index + 1}</span>
                {!preference.available && editingAllowed && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-xs font-semibold leading-relaxed text-destructive">
                    <AlertCircle aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
                    <span>No longer available. Remove this preference before saving.</span>
                  </p>
                )}
              </div>
              {editingAllowed && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onMove(index, -1)}
                    disabled={index === 0 || busy !== null}
                    aria-label={`Move ${preference.courseName ?? 'preference'} up from preference ${index + 1}`}
                    title="Move up"
                    className="grid size-8 place-items-center border border-border text-primary transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ArrowUp aria-hidden="true" size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMove(index, 1)}
                    disabled={index === count - 1 || busy !== null}
                    aria-label={`Move ${preference.courseName ?? 'preference'} down from preference ${index + 1}`}
                    title="Move down"
                    className="grid size-8 place-items-center border border-border text-primary transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ArrowDown aria-hidden="true" size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(index)}
                    disabled={busy !== null}
                    aria-label={`Remove ${preference.courseName ?? 'preference'} at ${preference.collegeName ?? 'selected college'} from preferences`}
                    title="Remove"
                    className="grid size-8 place-items-center border border-border text-destructive transition hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      {editingAllowed && (
        <div className="mt-5 border-t border-border pt-5">
          <div className="flex flex-col gap-2">
            {overLimit && (
              <p role="alert" className="flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm leading-relaxed text-destructive">
                <AlertCircle aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
                <span>You have more than {maxPreferences} preferences. Remove {count - maxPreferences} to continue.</span>
              </p>
            )}
            {hasUnavailable && !overLimit && (
              <p role="alert" className="flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm leading-relaxed text-destructive">
                <AlertCircle aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
                <span>Remove preferences marked as no longer available before saving.</span>
              </p>
            )}
            {dirty ? (
              <p className="flex items-center gap-1.5 text-xs font-semibold text-accent-foreground" role="status">
                <CircleDot aria-hidden="true" size={14} /> Unsaved changes
              </p>
            ) : savedAt ? (
              <p className="flex items-center gap-1.5 text-xs font-semibold text-primary" role="status">
                <CheckCircle2 aria-hidden="true" size={14} /> All changes saved
              </p>
            ) : null}
          </div>

          <div className="mt-3 flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-10 gap-2 px-4"
              onClick={onSaveDraft}
              disabled={saveBlocked || !dirty}
            >
              <Save aria-hidden="true" /> {busy === 'draft' ? 'Saving draft…' : 'Save draft'}
            </Button>
            <Button
              type="button"
              className="h-10 gap-2 px-4"
              onClick={onRequestFinalSubmit}
              disabled={saveBlocked}
            >
              <Send aria-hidden="true" /> {busy === 'final' ? 'Submitting…' : 'Final submit'}
            </Button>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            {savedAt ? `Last saved ${formatOptionDateTime(savedAt)}. ` : ''}
            Draft changes are stored against your CAP registration. Preferences can be revised until the Option Form closes on {closesLabel}.
          </p>
        </div>
      )}
    </section>
  )
}

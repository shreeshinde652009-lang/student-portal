'use client'

import { useMemo } from 'react'
import { Building2, Check, Plus, Search, X } from 'lucide-react'
import type { DirectoryCollege, DirectoryCourse } from '@/lib/cap-options'

type CapOptionDirectoryProps = {
  colleges: DirectoryCollege[]
  query: string
  onQueryChange: (value: string) => void
  selectedCourseIds: ReadonlySet<string>
  editingAllowed: boolean
  busy: boolean
  limitReached: boolean
  maxPreferences: number
  readOnlyNote: string | null
  onAdd: (college: DirectoryCollege, course: DirectoryCourse) => void
}

export default function CapOptionDirectory({
  colleges,
  query,
  onQueryChange,
  selectedCourseIds,
  editingAllowed,
  busy,
  limitReached,
  maxPreferences,
  readOnlyNote,
  onAdd,
}: CapOptionDirectoryProps) {
  const normalizedQuery = query.trim().toLowerCase()
  const filteredColleges = useMemo(() => {
    if (!normalizedQuery) return colleges
    return colleges.filter((college) =>
      college.name.toLowerCase().includes(normalizedQuery) ||
      college.code.toLowerCase().includes(normalizedQuery),
    )
  }, [colleges, normalizedQuery])

  return (
    <section aria-labelledby="college-directory-title">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center border border-border bg-secondary text-primary">
          <Building2 aria-hidden="true" size={20} />
        </span>
        <div>
          <h3 id="college-directory-title" className="font-semibold text-primary">Available colleges and courses</h3>
          <p className="text-sm text-muted-foreground">Approved colleges with active courses in this CAP cycle</p>
        </div>
      </div>

      {readOnlyNote && (
        <p role="status" className="mt-4 flex items-start gap-2 border border-border bg-secondary px-3 py-2.5 text-sm leading-relaxed text-primary">
          <Check aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
          <span>{readOnlyNote}</span>
        </p>
      )}

      {colleges.length === 0 ? (
        <div className="mt-5 border border-dashed border-border bg-background px-4 py-6">
          <h4 className="text-sm font-semibold text-primary">No eligible colleges available</h4>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            There are no approved colleges with active courses for this CAP cycle yet. Check back later.
          </p>
        </div>
      ) : (
        <>
          <div className="mt-5">
            <label htmlFor="college-search" className="text-sm font-semibold text-primary">Search colleges</label>
            <div className="relative mt-2">
              <Search aria-hidden="true" size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                id="college-search"
                type="search"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder="Search by college name or code"
                autoComplete="off"
                className="h-10 w-full rounded-md border border-border bg-background pl-9 pr-10 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:appearance-none"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  onClick={() => onQueryChange('')}
                  aria-label="Clear college search"
                  className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded text-muted-foreground transition hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X aria-hidden="true" size={15} />
                </button>
              )}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground" aria-live="polite">
              {normalizedQuery
                ? `Showing ${filteredColleges.length} of ${colleges.length} ${colleges.length === 1 ? 'college' : 'colleges'}`
                : `${colleges.length} ${colleges.length === 1 ? 'college' : 'colleges'} available`}
            </p>
          </div>

          {limitReached && editingAllowed && (
            <p className="mt-4 flex items-start gap-2 border border-border bg-secondary px-3 py-2.5 text-sm leading-relaxed text-primary" role="status">
              <Building2 aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
              <span>You have selected the maximum of {maxPreferences} preferences. Remove a preference to add another course.</span>
            </p>
          )}

          {filteredColleges.length === 0 ? (
            <div className="mt-4 border border-dashed border-border bg-background px-4 py-6">
              <h4 className="text-sm font-semibold text-primary">No colleges match your search</h4>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                Try a different college name or code, or clear the search to see all available colleges.
              </p>
              <button
                type="button"
                onClick={() => onQueryChange('')}
                className="mt-3 inline-flex h-9 items-center gap-2 border border-border bg-background px-3 text-sm font-semibold text-primary transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Clear search
              </button>
            </div>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {filteredColleges.map((college) => (
                <li key={college.id} className="border border-border bg-background">
                  <div className="border-b border-border px-4 py-3">
                    <h4 className="break-words text-sm font-semibold text-primary">{college.name}</h4>
                    <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
                      College code {college.code}
                      {college.district ? ` · ${college.district}` : ''}
                      {college.address ? ` · ${college.address}` : ''}
                    </p>
                  </div>
                  <ul className="divide-y divide-border">
                    {college.courses.map((course) => {
                      const selected = selectedCourseIds.has(course.id)
                      const addDisabled = !editingAllowed || busy || selected || limitReached
                      const addLabel = selected
                        ? `${course.name} at ${college.name} is already selected`
                        : limitReached
                          ? `Maximum of ${maxPreferences} preferences reached. Remove a preference before adding ${course.name} at ${college.name}`
                          : `Add ${course.name} at ${college.name} as a preference`

                      return (
                        <li key={course.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <div className="min-w-0">
                            <p className="break-words text-sm font-semibold text-foreground">{course.name}</p>
                            <p className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">
                              Course code {course.code}
                              {course.durationYears ? ` · ${course.durationYears} ${course.durationYears === 1 ? 'year' : 'years'}` : ''}
                              {course.seatCapacity ? ` · ${course.seatCapacity} seats` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onAdd(college, course)}
                            disabled={addDisabled}
                            aria-label={addLabel}
                            className={selected
                              ? 'inline-flex h-9 shrink-0 items-center gap-1.5 border border-primary/30 bg-secondary px-3 text-xs font-semibold text-primary'
                              : 'inline-flex h-9 shrink-0 items-center gap-1.5 border border-border bg-background px-3 text-xs font-semibold text-primary transition hover:border-primary hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50'}
                          >
                            {selected
                              ? <><Check aria-hidden="true" size={15} /> Added</>
                              : <><Plus aria-hidden="true" size={15} /> Add preference</>}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

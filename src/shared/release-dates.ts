// Shared release dates: the MusicBrainz first-release dates one Mac has worked
// out, handed to every other app through the tagger (or, for the friends
// build, a public copy), so "release date" sorts the same everywhere. Each Mac
// used to know only the albums it had looked up itself.
//
// Pure helpers; the fetching lives in src/main/release-dates-sync.ts and the
// tagger side in service/app/release_dates.py.

import type { OriginalDateEntry } from './original-year.js'

const KEY_RE = /^\d{1,12}$/
const DATE_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/

/** Keep only ratingKey → date pairs in the shapes the tagger stores. */
export function cleanSharedDates(raw: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && KEY_RE.test(key) && DATE_RE.test(value)) out.set(key, value)
  }
  return out
}

/** What this Mac knows that the shared list doesn't: its own dates that are
 *  missing there or differ. `sent` holds what was already uploaded this run
 *  ("key=date"), so two Macs that read MusicBrainz differently for one album
 *  don't trade the same pair back and forth on every pass. */
export function datesToShare(
  local: ReadonlyMap<string, OriginalDateEntry>,
  shared: ReadonlyMap<string, string>,
  sent: ReadonlySet<string> = new Set()
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of local) {
    if (typeof value !== 'string' || !KEY_RE.test(key) || !DATE_RE.test(value)) continue
    if (shared.get(key) === value || sent.has(`${key}=${value}`)) continue
    out[key] = value
  }
  return out
}

/** The shared dates that change what this Mac shows: every one the Mac has no
 *  date of its own for. Its own MusicBrainz reading always wins here. */
export function effectiveSharedDates(
  local: ReadonlyMap<string, OriginalDateEntry>,
  shared: ReadonlyMap<string, string>
): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of shared) {
    if (typeof local.get(key) !== 'string') out.set(key, value)
  }
  return out
}

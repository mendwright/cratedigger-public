// Studio badges: "recorded by Albini" and friends. The people are a short
// hand-picked list (Settings → studio badges); their albums come from the
// MusicBrainz credits Cratedigger already caches for the library, so there is
// nothing to scrape. Only behind-the-board roles count — a songwriting credit
// or band membership alone doesn't make it "an Albini record".

export const DEFAULT_STUDIO_PEOPLE: readonly string[] = [
  'Steve Albini',
  'Rudy Van Gelder',
  'Martin Hannett',
  'Conny Plank',
  'Kevin Shields',
  'Adam Selzer'
]

export type StudioHow = 'recorded' | 'produced' | 'mixed'

const RECORDED = new Set(['recording', 'engineer', 'recording engineer', 'audio'])
const PRODUCED = new Set(['producer', 'production'])
const MIXED = new Set(['mix', 'mixer'])

/** The strongest board role in a person's credits on one album, or null. */
export function studioHow(roles: readonly { role: string }[]): StudioHow | null {
  let produced = false
  let mixed = false
  for (const { role } of roles) {
    const r = role.toLowerCase()
    if (RECORDED.has(r)) return 'recorded'
    if (PRODUCED.has(r)) produced = true
    else if (MIXED.has(r)) mixed = true
  }
  return produced ? 'produced' : mixed ? 'mixed' : null
}

export function studioLabel(how: StudioHow, name: string): string {
  return `${how === 'recorded' ? 'Recorded' : how === 'produced' ? 'Produced' : 'Mixed'} by ${name}`
}

/** Case/accent-insensitive name key ("Rudy van Gelder" = "Rudy Van Gelder"). */
export function personNameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Clean a user-typed list: trimmed, non-empty, first spelling of each name wins. */
export function cleanStudioPeople(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const n = raw.trim()
    const k = personNameKey(n)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(n)
  }
  return out
}

/** One configured person and their board credits in the library. */
export interface StudioPerson {
  /** The name as configured in Settings. */
  name: string
  /** MusicBrainz artist id with the most board credits (for the credits page). */
  mbid: string | null
  /** plexRatingKey → strongest board role on that album. */
  albums: Record<string, StudioHow>
}

/** Board credits from the tagger's Discogs + Wikipedia pass
 *  (service/app/studio_credits.py): plexRatingKey → names by job. */
export type ExtraStudioCredits = Record<string, Partial<Record<StudioHow, string[]>>>

const HOW_RANK: Record<StudioHow, number> = { recorded: 3, produced: 2, mixed: 1 }

/** Add the Discogs / Wikipedia credits to what MusicBrainz gave each person.
 *  MusicBrainz misses a lot of producers, so these fill in; where both name
 *  the person on an album, the stronger job wins (recorded > produced > mixed). */
export function addExtraStudioCredits(
  people: readonly StudioPerson[],
  extra: ExtraStudioCredits
): StudioPerson[] {
  const wanted = new Map(people.map((p) => [personNameKey(p.name), { ...p, albums: { ...p.albums } }]))
  if (wanted.size === 0) return []
  for (const [ratingKey, jobs] of Object.entries(extra)) {
    for (const how of ['recorded', 'produced', 'mixed'] as const) {
      for (const name of jobs[how] ?? []) {
        const person = wanted.get(personNameKey(name))
        if (!person) continue
        const prev = person.albums[ratingKey]
        if (!prev || HOW_RANK[how] > HOW_RANK[prev]) person.albums[ratingKey] = how
      }
    }
  }
  return people.map((p) => wanted.get(personNameKey(p.name))!)
}

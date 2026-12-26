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

import type { LabelReleaseGroup } from './plex.js'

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

// ---- A person's records you don't own (the studio shelf's second half) ----

// "Executive producer", "assistant engineer" and "additional production"
// don't make it the person's record.
const NOT_THE_BOARD = new Set(['executive', 'assistant', 'additional'])

/** Does this MusicBrainz relationship put the person behind the board? */
export function isBoardRelation(type: string, attributes: readonly string[] = []): boolean {
  const t = type.toLowerCase()
  if (!RECORDED.has(t) && !PRODUCED.has(t) && !MIXED.has(t)) return false
  return !attributes.some((a) => NOT_THE_BOARD.has(a.toLowerCase()))
}

/** One sighting of a record the person has a board credit on. MusicBrainz
 *  hangs most of these on single tracks, so a row is either "the whole
 *  release" (`recordingMbid: null`) or "this one track, found on this release". */
export interface StudioCreditRow {
  rgMbid: string
  title: string
  artist: string
  date: string | null
  primaryType: string | null
  secondaryTypes: string[]
  /** Tracks on the release the row came from, when known. */
  trackCount: number | null
  recordingMbid: string | null
  /** The release the row came from; null for a release-group credit. */
  releaseMbid: string | null
}

/** A record plus the editions of it we saw. Plex files an album under its
 *  edition's id, so these are what tell "you own this" when the artist is
 *  credited differently ("Genius/GZA" on MusicBrainz, "GZA/Genius" in Plex). */
export type StudioReleaseGroup = LabelReleaseGroup & { releaseMbids: string[] }

/** A person's board credits as MusicBrainz knows them, one entry per record. */
export interface StudioDiscography {
  groups: StudioReleaseGroup[]
  /** True when there were more track credits than we walk, or MusicBrainz
   *  stopped answering partway. */
  truncated: boolean
}

// A record counts when the person is credited on the release itself, on at
// least half its tracks (by its shortest edition), or on this many tracks.
// Less than that is a guest spot, not "an Albini record".
const ENOUGH_TRACKS = 5
// Plenty to catch the edition someone owns without a box-set-happy record
// (a hundred pressings of Kind of Blue) bloating the cache.
const MAX_EDITIONS = 80

/** Roll release and track credits up into records. */
export function foldStudioCredits(rows: readonly StudioCreditRow[]): StudioReleaseGroup[] {
  interface Acc {
    group: StudioReleaseGroup
    whole: boolean
    recordings: Set<string>
    minTracks: number | null
  }
  const byRg = new Map<string, Acc>()
  for (const row of rows) {
    if (!row.rgMbid) continue
    let acc = byRg.get(row.rgMbid)
    if (!acc) {
      acc = {
        group: {
          rgMbid: row.rgMbid,
          title: row.title,
          artist: row.artist,
          firstReleaseDate: null,
          primaryType: row.primaryType,
          secondaryTypes: [...row.secondaryTypes],
          releaseMbids: []
        },
        whole: false,
        recordings: new Set(),
        minTracks: null
      }
      byRg.set(row.rgMbid, acc)
    }
    const g = acc.group
    if (!g.title) g.title = row.title
    if (!g.artist) g.artist = row.artist
    if (!g.primaryType) g.primaryType = row.primaryType
    for (const t of row.secondaryTypes) if (!g.secondaryTypes.includes(t)) g.secondaryTypes.push(t)
    // Earliest date seen: a 2007 reissue shouldn't date a 1993 record.
    if (row.date && (!g.firstReleaseDate || row.date < g.firstReleaseDate)) g.firstReleaseDate = row.date
    if (row.releaseMbid && g.releaseMbids.length < MAX_EDITIONS && !g.releaseMbids.includes(row.releaseMbid)) {
      g.releaseMbids.push(row.releaseMbid)
    }
    if (row.recordingMbid) acc.recordings.add(row.recordingMbid)
    else acc.whole = true
    if (row.trackCount && (acc.minTracks === null || row.trackCount < acc.minTracks)) {
      acc.minTracks = row.trackCount
    }
  }
  const out: StudioReleaseGroup[] = []
  for (const acc of byRg.values()) {
    const n = acc.recordings.size
    const mostOfIt = acc.minTracks !== null && n * 2 >= acc.minTracks
    if (acc.whole || n >= ENOUGH_TRACKS || mostOfIt) out.push(acc.group)
  }
  return out
}

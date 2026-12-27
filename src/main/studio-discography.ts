import { JsonCache } from './mb-cache.js'
import { mbFetch } from './musicbrainz.js'
import {
  foldStudioCredits,
  isBoardRelation,
  type StudioCreditRow,
  type StudioDiscography
} from '../shared/studio.js'

// Everything a producer or engineer has a board credit on, per MusicBrainz —
// the studio shelf's "not in your library" half.
//
// MusicBrainz hangs most of these credits on single tracks, not on the album
// (RZA: 19 album credits, 438 track credits), so the album-level relations
// alone make a thin list. The walk is:
//   1. one artist lookup for every release / release-group / recording the
//      person is credited on;
//   2. search-by-id in batches of 100 to turn those ids into records with an
//      artist, a type and a date (a lookup per id would be hundreds of paced
//      calls; a batch is one);
//   3. shared/studio.ts rolls tracks up into records.

interface MbArtistCredit {
  name?: string
  joinphrase?: string
  artist?: { name?: string }
}

interface MbReleaseGroupRef {
  id?: string
  title?: string
  'primary-type'?: string | null
  'secondary-types'?: string[]
  'first-release-date'?: string
  'artist-credit'?: MbArtistCredit[]
}

interface MbReleaseHit {
  id?: string
  title?: string
  date?: string
  'track-count'?: number
  'artist-credit'?: MbArtistCredit[]
  'release-group'?: MbReleaseGroupRef
}

interface MbBoardRelations {
  relations?: Array<{
    type: string
    attributes?: string[]
    release?: { id: string }
    'release-group'?: { id: string }
    recording?: { id: string }
  }>
}

interface StudioDiscographyEntry {
  fetchedAt: number
  discography: StudioDiscography
}

const cache = new JsonCache<StudioDiscographyEntry>('studio-discography-v2')
// Who produced a 1975 record doesn't change; this only has to catch new work
// and new MusicBrainz edits.
const TTL_MS = 30 * 24 * 60 * 60 * 1000

const BATCH = 100
// 40 batches is ~45s paced against musicbrainz.org (nothing against a mirror
// with a search index). Rudy Van Gelder has 10,000 track credits; past the
// cap the list is marked truncated rather than walked for five minutes.
const MAX_RECORDING_BATCHES = 40
// MusicBrainz 503s a good share of search calls when it's busy.
const ATTEMPTS = 6

function creditName(credit: MbArtistCredit[] | undefined): string {
  return (credit ?? [])
    .map((c) => `${c.name ?? c.artist?.name ?? ''}${c.joinphrase ?? ''}`)
    .join('')
    .trim()
}

function releaseRow(
  r: MbReleaseHit,
  recordingMbid: string | null,
  fallbackArtist = ''
): StudioCreditRow | null {
  const rg = r['release-group']
  if (!rg?.id) return null
  return {
    rgMbid: rg.id,
    title: rg.title ?? r.title ?? '',
    artist: creditName(r['artist-credit']) || fallbackArtist,
    date: r.date || null,
    primaryType: rg['primary-type'] ?? null,
    secondaryTypes: rg['secondary-types'] ?? [],
    trackCount: r['track-count'] ?? null,
    recordingMbid,
    releaseMbid: r.id ?? null
  }
}

function idQuery(field: string, ids: string[]): string {
  return encodeURIComponent(`${field}:(${ids.join(' OR ')})`)
}

function* batches(ids: string[]): Generator<string[]> {
  for (let i = 0; i < ids.length; i += BATCH) yield ids.slice(i, i + BATCH)
}

async function walk(mbid: string): Promise<{ discography: StudioDiscography; complete: boolean }> {
  const data = await mbFetch<MbBoardRelations>(
    `/artist/${mbid}?inc=release-rels+release-group-rels+recording-rels&fmt=json`,
    ATTEMPTS
  )
  const releaseIds = new Set<string>()
  const groupIds = new Set<string>()
  const recordingIds = new Set<string>()
  for (const rel of data.relations ?? []) {
    if (!isBoardRelation(rel.type, rel.attributes)) continue
    if (rel['release-group']) groupIds.add(rel['release-group'].id)
    else if (rel.release) releaseIds.add(rel.release.id)
    else if (rel.recording) recordingIds.add(rel.recording.id)
  }

  const rows: StudioCreditRow[] = []
  let truncated = false
  // MusicBrainz 503s search calls in bursts when it's busy. One lost batch
  // shouldn't cost the rest of the list, but two in a row means it's down:
  // stop and keep what landed. The caller won't cache a list with holes.
  let failed = 0
  let failedInARow = 0
  const batch = async <T>(path: string, take: (res: T) => void): Promise<void> => {
    if (failedInARow >= 2) return
    try {
      take(await mbFetch<T>(path, ATTEMPTS))
      failedInARow = 0
    } catch (err) {
      failed++
      failedInARow++
      console.warn(
        `[mb] studio credits for ${mbid}: lost a batch: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  for (const ids of batches([...groupIds])) {
    await batch<{ 'release-groups'?: MbReleaseGroupRef[] }>(
      `/release-group?query=${idQuery('rgid', ids)}&limit=${BATCH}&fmt=json`,
      (res) => {
        for (const rg of res['release-groups'] ?? []) {
          if (!rg.id) continue
          rows.push({
            rgMbid: rg.id,
            title: rg.title ?? '',
            artist: creditName(rg['artist-credit']),
            date: rg['first-release-date'] || null,
            primaryType: rg['primary-type'] ?? null,
            secondaryTypes: rg['secondary-types'] ?? [],
            trackCount: null,
            recordingMbid: null,
            releaseMbid: null
          })
        }
      }
    )
  }
  for (const ids of batches([...releaseIds])) {
    await batch<{ releases?: MbReleaseHit[] }>(
      `/release?query=${idQuery('reid', ids)}&limit=${BATCH}&fmt=json`,
      (res) => {
        for (const r of res.releases ?? []) {
          const row = releaseRow(r, null)
          if (row) rows.push(row)
        }
      }
    )
  }
  const recordings = [...recordingIds]
  if (recordings.length > MAX_RECORDING_BATCHES * BATCH) {
    truncated = true
    recordings.length = MAX_RECORDING_BATCHES * BATCH
  }
  for (const ids of batches(recordings)) {
    await batch<{
      recordings?: Array<{ id?: string; 'artist-credit'?: MbArtistCredit[]; releases?: MbReleaseHit[] }>
    }>(`/recording?query=${idQuery('rid', ids)}&limit=${BATCH}&fmt=json`, (res) => {
      for (const rec of res.recordings ?? []) {
        if (!rec.id) continue
        const artist = creditName(rec['artist-credit'])
        for (const r of rec.releases ?? []) {
          const row = releaseRow(r, rec.id, artist)
          if (row) rows.push(row)
        }
      }
    })
  }
  const complete = failed === 0
  if (!complete) truncated = true
  return { discography: { groups: foldStudioCredits(rows), truncated }, complete }
}

// One walk per person at a time: clicking away and back joins the walk
// already running instead of doubling the MusicBrainz traffic.
const walks = new Map<string, Promise<StudioDiscography>>()

export async function getStudioDiscography(mbid: string): Promise<StudioDiscography> {
  const cached = await cache.get(mbid)
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) return cached.discography
  let running = walks.get(mbid)
  if (!running) {
    running = walk(mbid)
      .then(async ({ discography, complete }) => {
        if (complete) await cache.set(mbid, { fetchedAt: Date.now(), discography })
        return discography
      })
      .finally(() => walks.delete(mbid))
    walks.set(mbid, running)
  }
  try {
    return await running
  } catch (err) {
    // A stale list beats none.
    if (cached) return cached.discography
    throw err
  }
}

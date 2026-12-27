import type {
  ContinuationPick,
  ListenLaterEntry,
  PlayerContext,
  PlexAlbum,
  PlayQueueSnapshot,
  RadioHistoryEntry,
  RadioSteer,
  ServerContext
} from '../../shared/plex.js'
import { plexHeaders } from './headers.js'
import { plexFetch } from './http.js'
import {
  getAlbumDetail,
  listAllAlbums,
  listSharedMusicSections,
  listSimilarArtists,
  listSonicallySimilarAlbums
} from './library.js'

let commandCounter = 0

function nextCommandId(): number {
  return ++commandCounter
}

interface PlayQueueCreated {
  playQueueID: number
  playQueueSelectedItemID?: number
}

async function createPlayQueue(
  server: ServerContext,
  libraryUri: string,
  startKey: string | undefined
): Promise<PlayQueueCreated> {
  const url = new URL(`${server.baseUrl}/playQueues`)
  url.searchParams.set('type', 'audio')
  url.searchParams.set('uri', libraryUri)
  if (startKey) url.searchParams.set('key', startKey)
  url.searchParams.set('shuffle', '0')
  // Always 0. continuous=1 hands the queue to Plex's OWN radio, which appends
  // its own similar tracks server-side — a second radio running alongside
  // ours, playing by rules we don't set and can't steer. It ignores our veto,
  // our steer, and our play history, and because it keeps the queue topped up
  // our album picker never reaches the tail that would let it stage anything.
  // Every "why does it always follow Zach Bryan with Tyler Childers" was this.
  url.searchParams.set('continuous', '0')
  url.searchParams.set('repeat', '0')

  const res = await plexFetch(url, { method: 'POST', headers: plexHeaders(server.token) })
  if (!res.ok) throw new Error(`Play queue create failed: ${res.status} ${await res.text()}`)
  const json = (await res.json()) as { MediaContainer: PlayQueueCreated }
  return json.MediaContainer
}

function libraryUri(serverId: string, ratingKey: string): string {
  return `server://${serverId}/com.plexapp.plugins.library/library/metadata/${ratingKey}`
}

async function sendPlayMedia(
  server: ServerContext,
  player: PlayerContext,
  queue: PlayQueueCreated
): Promise<void> {
  const serverUrl = new URL(server.baseUrl)
  const port = serverUrl.port || (serverUrl.protocol === 'https:' ? '443' : '80')

  const url = new URL(`${player.baseUrl}/player/playback/playMedia`)
  url.searchParams.set('key', `/playQueues/${queue.playQueueID}`)
  url.searchParams.set('containerKey', `/playQueues/${queue.playQueueID}?own=1`)
  url.searchParams.set('offset', '0')
  url.searchParams.set('commandID', String(nextCommandId()))
  url.searchParams.set('machineIdentifier', server.id)
  url.searchParams.set('address', serverUrl.hostname)
  url.searchParams.set('port', port)
  url.searchParams.set('protocol', serverUrl.protocol.replace(':', ''))
  url.searchParams.set('token', server.token)
  if (queue.playQueueSelectedItemID) {
    url.searchParams.set('playQueueItemID', String(queue.playQueueSelectedItemID))
  }

  const res = await plexFetch(url, {
    headers: {
      ...plexHeaders(player.token),
      'X-Plex-Target-Client-Identifier': player.id
    }
  })
  if (!res.ok) {
    throw new Error(`Cast to ${player.name} failed: ${res.status} ${await res.text()}`)
  }
}

export async function playAlbumOnPlayer(
  server: ServerContext,
  player: PlayerContext,
  albumRatingKey: string,
  startTrackRatingKey: string | undefined
): Promise<number> {
  const startKey = startTrackRatingKey ? `/library/metadata/${startTrackRatingKey}` : undefined
  const queue = await createPlayQueue(
    server,
    libraryUri(server.id, albumRatingKey),
    startKey
  )
  await sendPlayMedia(server, player, queue)
  return queue.playQueueID
}

export async function playTrackOnPlayer(
  server: ServerContext,
  player: PlayerContext,
  trackRatingKey: string
): Promise<number> {
  const queue = await createPlayQueue(
    server,
    libraryUri(server.id, trackRatingKey),
    undefined
  )
  await sendPlayMedia(server, player, queue)
  return queue.playQueueID
}

// Local-player queue creation: same /playQueues POST as the cast variants but
// without the player-side `playMedia` companion call. The renderer drives the
// `<audio>` element itself, but we still use Plex's play queue as the source
// of truth for "what plays next" so queueUpdate / getPlayQueue work uniformly.
export async function createAlbumPlayQueue(
  server: ServerContext,
  albumRatingKey: string,
  startTrackRatingKey: string | undefined
): Promise<number> {
  const startKey = startTrackRatingKey ? `/library/metadata/${startTrackRatingKey}` : undefined
  const queue = await createPlayQueue(
    server,
    libraryUri(server.id, albumRatingKey),
    startKey
  )
  return queue.playQueueID
}

export async function createTrackPlayQueue(
  server: ServerContext,
  trackRatingKey: string
): Promise<number> {
  const queue = await createPlayQueue(
    server,
    libraryUri(server.id, trackRatingKey),
    undefined
  )
  return queue.playQueueID
}

// Playlists queue by id, not uri, and carry their own shuffle choice.
async function createPlaylistQueue(
  server: ServerContext,
  playlistRatingKey: string,
  shuffle: boolean
): Promise<PlayQueueCreated> {
  const url = new URL(`${server.baseUrl}/playQueues`)
  url.searchParams.set('type', 'audio')
  url.searchParams.set('playlistID', playlistRatingKey)
  url.searchParams.set('shuffle', shuffle ? '1' : '0')
  url.searchParams.set('continuous', '0')
  url.searchParams.set('repeat', '0')
  const res = await plexFetch(url, { method: 'POST', headers: plexHeaders(server.token) })
  if (!res.ok) throw new Error(`Playlist queue create failed: ${res.status} ${await res.text()}`)
  const json = (await res.json()) as { MediaContainer: PlayQueueCreated }
  return json.MediaContainer
}

export async function playPlaylistOnPlayer(
  server: ServerContext,
  player: PlayerContext,
  playlistRatingKey: string,
  shuffle: boolean
): Promise<number> {
  const queue = await createPlaylistQueue(server, playlistRatingKey, shuffle)
  await sendPlayMedia(server, player, queue)
  return queue.playQueueID
}

export async function createLocalPlaylistQueue(
  server: ServerContext,
  playlistRatingKey: string,
  shuffle: boolean
): Promise<number> {
  const queue = await createPlaylistQueue(server, playlistRatingKey, shuffle)
  return queue.playQueueID
}

export async function playMoodOnPlayer(
  server: ServerContext,
  player: PlayerContext,
  sectionKey: string,
  moodId: string
): Promise<number> {
  // Build a section-filter URI; Plex resolves it server-side into a queue of
  // every track tagged with the given mood. Same play-queue contract as
  // album/track casts — just a longer URI.
  const sectionPath = `/library/sections/${sectionKey}/all?type=10&track.mood=${encodeURIComponent(moodId)}`
  const moodUri = `server://${server.id}/com.plexapp.plugins.library${sectionPath}`
  const url = new URL(`${server.baseUrl}/playQueues`)
  url.searchParams.set('type', 'audio')
  url.searchParams.set('uri', moodUri)
  url.searchParams.set('shuffle', '1')
  url.searchParams.set('continuous', '0')
  url.searchParams.set('repeat', '0')
  const res = await plexFetch(url, { method: 'POST', headers: plexHeaders(server.token) })
  if (!res.ok) throw new Error(`Mood queue create failed: ${res.status} ${await res.text()}`)
  const json = (await res.json()) as { MediaContainer: PlayQueueCreated }
  await sendPlayMedia(server, player, json.MediaContainer)
  return json.MediaContainer.playQueueID
}

export async function addToPlayQueue(
  server: ServerContext,
  playQueueId: number,
  ratingKey: string,
  mode: 'next' | 'end'
): Promise<void> {
  // Plex's next=0 isn't always the end: in a queue started from a song partway
  // into an album, it lands right after the playing song, ahead of the rest of
  // the album (checked against PMS 2026-12-24). So for 'end', note the old
  // last item and walk anything that landed elsewhere in behind it.
  const before = mode === 'end' ? await getPlayQueue(server, playQueueId) : null
  const url = new URL(`${server.baseUrl}/playQueues/${playQueueId}`)
  url.searchParams.set('uri', libraryUri(server.id, ratingKey))
  url.searchParams.set('type', 'audio')
  url.searchParams.set('next', mode === 'next' ? '1' : '0')
  const res = await plexFetch(url, { method: 'PUT', headers: plexHeaders(server.token) })
  if (!res.ok) throw new Error(`Queue update failed: ${res.status} ${await res.text()}`)
  const lastBefore = before?.items[before.items.length - 1]
  if (!before || !lastBefore) return
  const after = await getPlayQueue(server, playQueueId)
  const beforeIds = new Set(before.items.map((it) => it.playQueueItemID))
  const added = after.items.filter((it) => !beforeIds.has(it.playQueueItemID))
  const tail = after.items.slice(after.items.length - added.length)
  if (tail.every((it, i) => it.playQueueItemID === added[i]?.playQueueItemID)) return
  let anchor = lastBefore.playQueueItemID
  for (const it of added) {
    await moveQueueItem(server, playQueueId, it.playQueueItemID, anchor)
    anchor = it.playQueueItemID
  }
}

// Reorder a single queue item to sit directly after another. Verified against
// python-plexapi's PlayQueue.moveItem — `after` names the playQueueItemID to
// land behind.
export async function moveQueueItem(
  server: ServerContext,
  playQueueId: number,
  playQueueItemId: number,
  afterItemId: number
): Promise<void> {
  const url = new URL(`${server.baseUrl}/playQueues/${playQueueId}/items/${playQueueItemId}/move`)
  url.searchParams.set('after', String(afterItemId))
  const res = await plexFetch(url, { method: 'PUT', headers: plexHeaders(server.token) })
  if (!res.ok) throw new Error(`Queue move failed: ${res.status} ${await res.text()}`)
}

// Insert an album/track directly after a specific queue item. Plex's PUT only
// supports "next" (after the playing item) and "end", so anything else is
// append + move-into-place: snapshot, append, diff for the new items, walk
// them in behind the anchor.
export async function insertIntoPlayQueueAfterItem(
  server: ServerContext,
  playQueueId: number,
  ratingKey: string,
  afterItemId: number
): Promise<void> {
  const before = await getPlayQueue(server, playQueueId)
  const beforeIds = new Set(before.items.map((it) => it.playQueueItemID))
  await addToPlayQueue(server, playQueueId, ratingKey, 'end')
  const after = await getPlayQueue(server, playQueueId)
  const newItems = after.items.filter((it) => !beforeIds.has(it.playQueueItemID))
  let anchor = afterItemId
  for (const it of newItems) {
    await moveQueueItem(server, playQueueId, it.playQueueItemID, anchor)
    anchor = it.playQueueItemID
  }
}

// Plexamp owns the play queue after playMedia (containerKey?own=1) and caches
// it locally, so server-side mutations to /playQueues/{id} don't reach the
// player unless we explicitly tell it to re-read the queue.
export async function refreshPlayQueueOnPlayer(
  player: PlayerContext,
  playQueueId: number
): Promise<void> {
  const url = new URL(`${player.baseUrl}/player/playback/refreshPlayQueue`)
  url.searchParams.set('playQueueID', String(playQueueId))
  url.searchParams.set('type', 'music')
  url.searchParams.set('commandID', String(nextCommandId()))
  const res = await plexFetch(url, {
    headers: {
      ...plexHeaders(player.token),
      'X-Plex-Target-Client-Identifier': player.id
    }
  })
  if (!res.ok) {
    throw new Error(`refreshPlayQueue failed: ${res.status} ${await res.text()}`)
  }
}

// Plexamp occasionally drops a refreshPlayQueue command (mid-transition, LAN
// blip). Retry with short backoff and report whether any attempt landed, so
// callers can surface a soft "may not have reached the speaker" warning
// instead of silently leaving the player on a stale queue.
export async function refreshPlayQueueReliable(
  player: PlayerContext,
  playQueueId: number
): Promise<boolean> {
  const delaysMs = [0, 250, 500, 750]
  for (const delay of delaysMs) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay))
    try {
      await refreshPlayQueueOnPlayer(player, playQueueId)
      return true
    } catch {
      // retry after the next backoff step
    }
  }
  return false
}

interface RawQueueItem {
  playQueueItemID: number
  ratingKey: string
  title?: string
  grandparentTitle?: string
  parentTitle?: string
  parentRatingKey?: string
  parentThumb?: string
  thumb?: string
  duration?: number
}

interface PlayQueueResponse {
  MediaContainer: {
    playQueueID: number
    playQueueSelectedItemID?: number
    Metadata?: RawQueueItem[]
  }
}

export async function getPlayQueue(
  server: ServerContext,
  playQueueId: number
): Promise<PlayQueueSnapshot> {
  // Without an explicit window, Plex returns ~30 items centered on the
  // selected track — additions past the window silently never show up.
  // Ask for the whole queue (history included); personal queues are small.
  const url = new URL(`${server.baseUrl}/playQueues/${playQueueId}`)
  url.searchParams.set('window', '1000')
  url.searchParams.set('includeBefore', '1')
  url.searchParams.set('includeAfter', '1')
  url.searchParams.set('X-Plex-Container-Start', '0')
  url.searchParams.set('X-Plex-Container-Size', '1000')
  const res = await plexFetch(url, {
    headers: plexHeaders(server.token)
  })
  if (!res.ok) throw new Error(`Queue fetch failed: ${res.status}`)
  const json = (await res.json()) as PlayQueueResponse
  const mc = json.MediaContainer
  return {
    playQueueID: mc.playQueueID,
    selectedItemID: mc.playQueueSelectedItemID ?? null,
    items: (mc.Metadata ?? []).map((m) => ({
      playQueueItemID: m.playQueueItemID,
      ratingKey: m.ratingKey,
      title: m.title ?? '',
      artist: m.grandparentTitle ?? '',
      album: m.parentTitle ?? '',
      albumRatingKey: m.parentRatingKey ?? null,
      thumb: m.parentThumb ?? m.thumb ?? null,
      duration: m.duration ?? 0
    }))
  }
}

export interface ContinuationOpts {
  currentAlbumRatingKey: string
  // Albums radio recently played or the user vetoed this session — never
  // re-picked while in the window.
  excludeAlbumRatingKeys?: string[]
  // The user's Listen Later shelf (insertion-ordered, oldest first). Passed
  // in by the IPC layer so this module stays store-free and testable.
  listenLater?: ListenLaterEntry[]
  // Steering: drift (default) follows the vibe; label/genre/era lock the pool
  // to the current album's; surprise ignores affinity.
  steer?: RadioSteer
  // The MB label index (albumRatingKey → label names) from the store.
  albumLabels?: Record<string, string[]>
  // Persisted radio picks — long-term repeat exclusion + artist fatigue.
  history?: RadioHistoryEntry[]
  // Random source for the weighted similar-album pick; tests seed this.
  rng?: () => number
}

// Weighted random choice — probability proportional to weightOf(item), with
// a small floor so zero-weight items stay reachable.
export function weightedPick<T>(
  items: T[],
  weightOf: (item: T) => number,
  rng: () => number = Math.random
): T | null {
  if (items.length === 0) return null
  const weights = items.map((it) => Math.max(0.5, weightOf(it)))
  const total = weights.reduce((a, b) => a + b, 0)
  let r = rng() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

// How long a radio-played album stays off the table, and how long an artist
// counts as "we just heard them" (scored down, not banned).
const RADIO_ALBUM_REPEAT_MS = 30 * 24 * 3600_000
const RADIO_ARTIST_FATIGUE_MS = 7 * 24 * 3600_000

// MusicBrainz files self-released albums under bracketed special-purpose
// labels ("[no label]") — never a real shared-label signal.
function realLabels(names: string[]): string[] {
  return names
    .map((n) => n.trim())
    .filter((n) => n && !(n.startsWith('[') && n.endsWith(']')))
}

// Sharing one of these is a distribution fact, not a taste signal: Bruce
// Cockburn and Suede are both Columbia, The Angels and Boston are both Epic,
// and Mobile Fidelity has pressed everything ever made. Indie labels are the
// opposite — "also on Drag City" is exactly the thread worth pulling — so only
// the majors and the audiophile reissue houses are blocked, and jazz labels
// with a real identity (Blue Note, Verve, Impulse!, Nonesuch, ECM) are not.
const GENERIC_LABELS = new Set([
  'a&m',
  'abc',
  'arista',
  'atco',
  'atlantic',
  'capitol',
  'cbs',
  'chrysalis',
  'columbia',
  'decca',
  'def jam',
  'elektra',
  'emi',
  'epic',
  'geffen',
  'interscope',
  'island',
  'mca',
  'mercury',
  'parlophone',
  'philips',
  'polydor',
  'polygram',
  'rca',
  'reprise',
  'rhino',
  'sire',
  'sony',
  'universal',
  'virgin',
  'warner',
  // Audiophile reissue houses — a catalogue, not a roster.
  'acoustic sounds',
  'analogue productions',
  'audio fidelity',
  'classic',
  'dcc compact classics',
  'friday',
  'hdtracks',
  'intervention',
  'mfsl',
  'mobile fidelity',
  'mobile fidelity sound lab',
  'on vinyl',
  'original recordings',
  'plain',
  'simply vinyl',
  'speakers corner'
])

// "Warner Bros. Records", "Warner Records" and "EMI Records USA" are all the
// same signal; strip the boilerplate so one entry in the set covers them.
export function normalizeLabelName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,'\u2019]/g, '')
    .replace(/\b(records|recordings|record co|music|group|entertainment|ltd|inc)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isGenericLabel(name: string): boolean {
  const n = normalizeLabelName(name)
  if (!n) return false
  if (GENERIC_LABELS.has(n)) return true
  // "emi usa", "columbia legacy" — the generic name is the head of the name.
  return [...GENERIC_LABELS].some((m) => n.startsWith(m + ' '))
}

// Plex's genre tags run from useful ("Samba", "Post-Punk", "Noise Rock") to
// meaningless umbrellas — "Rock" covers 557 albums of a 4,087-album library,
// so "also tagged Rock" was letting Bob Dylan follow Bad Religion and Bark
// Psychosis follow Queensrÿche. A tag only counts as affinity when it's
// specific enough to mean something, and the cutoff scales with the library
// so it isn't tuned to one collection.
const BROAD_TAG_SHARE = 0.02
const MIN_TAG_POOL = 30

// Plex spells the same tag several ways — "Pop/Rock" and "Pop Rock", "Indie"
// and "Indie.1". Fold them together or each spelling looks rare on its own and
// slips past the breadth check.
export function normalizeGenreName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.\d+$/, '')
    .replace(/[/&_+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Never a taste signal at any library size — the breadth check already catches
// these in a big collection, but a small one needs the floor held.
const UMBRELLA_GENRES = new Set([
  'rock',
  'pop',
  'pop rock',
  'alternative',
  'alternative rock',
  'alt rock',
  'alt. rock',
  'indie',
  'music',
  'other',
  'general',
  'unknown',
  'misc',
  'miscellaneous'
])

function tagIsSpecific(
  counts: Record<string, number> | undefined,
  librarySize: number | undefined,
  key: string
): boolean {
  // No histogram (unit tests, cold cache) — don't gate on a signal we lack.
  if (!counts) return true
  const n = counts[key]
  if (n === undefined) return true
  return n <= Math.max(MIN_TAG_POOL, (librarySize ?? 0) * BROAD_TAG_SHARE)
}

export interface RadioCandidate {
  album: PlexAlbum
  origin: ContinuationPick['source']
}

export interface RadioChoiceArgs {
  currentAlbum: PlexAlbum
  currentGenres: string[]
  currentLabels: string[]
  candidates: RadioCandidate[]
  steer: RadioSteer
  albumLabels: Record<string, string[]>
  history: RadioHistoryEntry[]
  excludedAlbumKeys: Set<string>
  now: number
  rng?: () => number
  /** How many albums in the library carry each genre / label, lowercased.
   *  Used to tell a specific tag ("Samba") from an umbrella ("Rock"); omit
   *  and every tag is treated as specific. */
  genreCounts?: Record<string, number>
  labelCounts?: Record<string, number>
  librarySize?: number
  /** Plex sonic distance from the current album, keyed by album ratingKey,
   *  for its nearest neighbors only. Omit when the server has no analysis. */
  sonicDistances?: Record<string, number>
}

// Sonic distance at which a neighbor stops earning anything, and the distance
// at or under which it earns the full bonus. On a 4,300-album library the
// nearest few sit around 0.08–0.15 and 0.3 is already a different room.
export const SONIC_RADIO_MAX_DISTANCE = 0.3
const SONIC_FULL_BONUS_DISTANCE = 0.1
const SONIC_MAX_BONUS = 4

// The pure heart of radio: filter, score, and sample the next album from an
// already-gathered candidate pool. Kept network-free so the scoring rules are
// unit-testable; pickContinuationAlbum does the gathering.
export function chooseRadioAlbum(args: RadioChoiceArgs): ContinuationPick | null {
  const specificGenre = (g: string): boolean => {
    const key = normalizeGenreName(g)
    if (UMBRELLA_GENRES.has(key)) return false
    return tagIsSpecific(args.genreCounts, args.librarySize, key)
  }
  // A label is worth following only if it isn't a major and isn't so broadly
  // represented here that it's effectively a distributor.
  const meaningfulLabel = (l: string): boolean =>
    !isGenericLabel(l) && tagIsSpecific(args.labelCounts, args.librarySize, normalizeLabelName(l))

  const currentGenres = new Set(args.currentGenres.map(normalizeGenreName))
  const currentSpecificGenres = new Set(
    args.currentGenres.filter(specificGenre).map(normalizeGenreName)
  )
  const currentLabels = new Set(
    realLabels(args.currentLabels)
      .filter(meaningfulLabel)
      .map((l) => l.toLowerCase())
  )
  const currentYear = args.currentAlbum.year
  // Lock steers degrade to drift when the current album lacks the signal —
  // a label lock on an unlabeled record would otherwise go silent.
  let steer = args.steer
  if (steer === 'label' && currentLabels.size === 0) steer = 'drift'
  if (steer === 'genre' && currentGenres.size === 0) steer = 'drift'
  if (steer === 'era' && !currentYear) steer = 'drift'

  const blockedAlbums = new Set<string>()
  const tiredArtists = new Set<string>()
  for (const h of args.history) {
    if (args.now - h.at < RADIO_ALBUM_REPEAT_MS) blockedAlbums.add(h.albumRatingKey)
    if (h.artistRatingKey && args.now - h.at < RADIO_ARTIST_FATIGUE_MS) {
      tiredArtists.add(h.artistRatingKey)
    }
  }

  const labelsOf = (a: PlexAlbum): string[] =>
    realLabels([...(args.albumLabels[a.ratingKey] ?? []), ...(a.studio ? [a.studio] : [])])
  const sharedLabel = (a: PlexAlbum): string | null =>
    labelsOf(a).find((l) => currentLabels.has(l.toLowerCase())) ?? null
  const sharedGenre = (a: PlexAlbum): string | null =>
    a.genres.find((g) => currentGenres.has(normalizeGenreName(g))) ?? null
  // The genre match that actually means something — an umbrella tag in common
  // is not a reason to play a record next.
  const sharedSpecificGenre = (a: PlexAlbum): string | null =>
    a.genres.find((g) => currentSpecificGenres.has(normalizeGenreName(g))) ?? null
  const eraClose = (a: PlexAlbum, window: number): boolean =>
    !!currentYear && !!a.year && Math.abs(a.year - currentYear) <= window
  // How much "it sounds like this" is worth — full marks for a near twin,
  // tapering to nothing at the edge of the neighbor list.
  const sonicBonus = (a: PlexAlbum): number => {
    const d = args.sonicDistances?.[a.ratingKey]
    if (d === undefined) return 0
    const span = SONIC_RADIO_MAX_DISTANCE - SONIC_FULL_BONUS_DISTANCE
    return SONIC_MAX_BONUS * Math.min(1, Math.max(0, (SONIC_RADIO_MAX_DISTANCE - d) / span))
  }
  const novelty = (a: PlexAlbum): number => {
    if (!a.viewCount) return 2
    if (a.lastViewedAt && args.now / 1000 - a.lastViewedAt > 365 * 24 * 3600) return 1.5
    return 0
  }

  // Dedupe by album, keeping the most specific origin (candidates arrive in
  // priority order: listen-later, similar, sonic, label-mate, same-artist,
  // library).
  const seen = new Set<string>()
  const eligible: RadioCandidate[] = []
  for (const raw of args.candidates) {
    const rk = raw.album.ratingKey
    if (seen.has(rk)) continue
    seen.add(rk)
    if (rk === args.currentAlbum.ratingKey) continue
    if (args.excludedAlbumKeys.has(rk)) continue
    if (blockedAlbums.has(rk)) continue
    // A label-mate whose only tie is a major (or a house that dominates the
    // shelves) isn't one — demote it to a plain library neighbor so it still
    // has to earn entry on genre rather than riding the label bonus.
    const c: RadioCandidate =
      raw.origin === 'label-mate' && !sharedLabel(raw.album)
        ? { album: raw.album, origin: 'library' }
        : raw
    // Listen Later joins the pool only when it fits the vibe — a shelved
    // album from another world shouldn't hijack the night. Surprise mode has
    // no vibe to fit.
    if (
      c.origin === 'listen-later' &&
      steer !== 'surprise' &&
      sonicBonus(c.album) === 0 &&
      !sharedSpecificGenre(c.album) &&
      !(sharedGenre(c.album) && eraClose(c.album, 7))
    ) {
      continue
    }
    // Steer locks are hard filters.
    if (steer === 'label' && !sharedLabel(c.album)) continue
    if (steer === 'genre' && !sharedGenre(c.album)) continue
    if (steer === 'era' && !eraClose(c.album, 5)) continue
    // Whole-library candidates must earn entry with real affinity. Era alone
    // is not affinity — Blood Sugar Sex Magik is "within 7 years" of
    // Philophobia, and its 10.0 critic rating once carried it into the top
    // picks on that alone. Never again. Nor is an umbrella genre: "also Rock"
    // put Bob Dylan after Bad Religion and Prince after the Hoodoo Gurus.
    if (c.origin === 'library' && steer === 'drift' && !sharedSpecificGenre(c.album)) continue
    eligible.push(c)
  }
  if (eligible.length === 0) return null

  const score = (c: RadioCandidate): number => {
    const a = c.album
    // Plex's `rating` is the imported critic/audience score, not the user's —
    // capped to a tiebreak so canonical mainstream albums can't out-shout the
    // vibe signals (the +rating/2 era shipped exactly one pick: RHCP after
    // Arab Strap).
    const ratingNudge = a.rating ? Math.min(1, a.rating / 10) : 0
    if (steer === 'surprise') {
      // Affinity is the point of the other steers; surprise wants fresh digs.
      return novelty(a) * 2 + ratingNudge
    }
    let s = 0
    if (sharedSpecificGenre(a)) s += 3
    else if (sharedGenre(a)) s += 0.5 // an umbrella tag is a tiebreak, not affinity
    if (eraClose(a, 7)) s += 2
    if (sharedLabel(a)) s += 2
    // Plex's similar-artists graph is the strongest signal we have (it had
    // Low/Codeine/Mogwai ready for Arab Strap) — let it dominate.
    if (c.origin === 'similar') s += 4
    if (c.origin === 'listen-later') s += 3
    // Sonic analysis hears what the tags miss — it applies whatever origin
    // the album arrived under, so a similar artist that also *sounds* close
    // outranks one that only shares a Last.fm neighborhood.
    s += sonicBonus(a)
    s += ratingNudge
    s += novelty(a)
    if (a.artistRatingKey && a.artistRatingKey === args.currentAlbum.artistRatingKey) s -= 2
    if (a.artistRatingKey && tiredArtists.has(a.artistRatingKey)) s -= 4
    return s
  }

  // Tier the pool by who we're willing to hear right now. An artist radio
  // played in the last week is set aside, and so is the artist already
  // playing — another record by them isn't radio, it's the discography.
  // Either comes back only if the shelf has nothing else to offer, so a
  // sparse corner of the library still gets a continuation instead of silence.
  const isTired = (c: RadioCandidate): boolean =>
    !!c.album.artistRatingKey && tiredArtists.has(c.album.artistRatingKey)
  const notSelf = eligible.filter((c) => c.origin !== 'same-artist')
  const pool = notSelf.filter((c) => !isTired(c)).length
    ? notSelf.filter((c) => !isTired(c))
    : notSelf.length
      ? notSelf
      : eligible

  // Group by artist before sampling. Picking among albums let a well-stocked
  // artist buy the whole shortlist — R.E.M. has eight records here, so every
  // draw after Vic Chesnutt was R.E.M. One entry per artist, then a second
  // draw inside the winner, keeps the field wide.
  const byArtist = new Map<string, RadioCandidate[]>()
  for (const c of pool) {
    const key = c.album.artistRatingKey ?? `name:${c.album.artist.toLowerCase()}`
    const group = byArtist.get(key)
    if (group) group.push(c)
    else byArtist.set(key, [c])
  }
  const groups = [...byArtist.values()]
  for (const g of groups) {
    g.sort((a, b) => score(b) - score(a) || a.album.title.localeCompare(b.album.title))
  }
  const groupScore = (g: RadioCandidate[]): number => score(g[0])

  let group: RadioCandidate[] | null
  if (steer === 'surprise') {
    // Sample the whole eligible pool — top-slicing would defeat the point.
    group = weightedPick(groups, groupScore, args.rng)
  } else {
    groups.sort(
      (a, b) => groupScore(b) - groupScore(a) || a[0].album.artist.localeCompare(b[0].album.artist)
    )
    // Sample among the strongest artists rather than crowning groups[0] — a
    // deterministic top pick makes radio a fixed function of the current
    // album and the same rut comes back every day.
    group = weightedPick(groups.slice(0, 12), (g) => groupScore(g) + 1, args.rng)
  }
  if (!group) return null
  const winner = weightedPick(group, (c) => score(c) + 1, args.rng)
  if (!winner) return null

  const via =
    winner.origin === 'label-mate'
      ? sharedLabel(winner.album)
      : winner.origin === 'library'
        ? sharedSpecificGenre(winner.album) ??
          sharedGenre(winner.album) ??
          (eraClose(winner.album, 7) ? 'same era' : null)
        : null
  return {
    albumRatingKey: winner.album.ratingKey,
    title: winner.album.title,
    artist: winner.album.artist,
    artistRatingKey: winner.album.artistRatingKey ?? null,
    source: steer === 'surprise' ? 'surprise' : winner.origin,
    via
  }
}

// The whole library, cached briefly — radio stages at album boundaries, so a
// fetch every ~10 minutes at most. Keyed by server so a server switch never
// serves stale albums.
let radioLibraryCache: { key: string; at: number; albums: PlexAlbum[] } | null = null
const RADIO_LIBRARY_TTL_MS = 10 * 60_000

async function allLibraryAlbums(server: ServerContext): Promise<PlexAlbum[]> {
  const key = server.baseUrl
  const now = Date.now()
  if (radioLibraryCache?.key === key && now - radioLibraryCache.at < RADIO_LIBRARY_TTL_MS) {
    return radioLibraryCache.albums
  }
  const sections = await listSharedMusicSections(server)
  const albums: PlexAlbum[] = []
  for (const s of sections) {
    albums.push(...(await listAllAlbums(server, s.key)))
  }
  radioLibraryCache = { key, at: now, albums }
  return albums
}

// Choose the album radio plays next. Gathers one candidate pool from several
// sources — Listen Later (vibe-gated), label-mates via the MB label index,
// Plex's similar artists, the same artist, and the whole library as genre/era
// neighbors — then defers to chooseRadioAlbum for scoring and the pick.
export async function pickContinuationAlbum(
  server: ServerContext,
  opts: ContinuationOpts
): Promise<ContinuationPick | null> {
  const excluded = new Set(opts.excludeAlbumRatingKeys ?? [])

  let current
  try {
    current = await getAlbumDetail(server, opts.currentAlbumRatingKey)
  } catch {
    return null
  }

  let all: PlexAlbum[]
  try {
    all = await allLibraryAlbums(server)
  } catch {
    return null
  }
  const byKey = new Map(all.map((a) => [a.ratingKey, a]))

  const albumLabels = opts.albumLabels ?? {}
  const currentLabels = [
    ...(albumLabels[opts.currentAlbumRatingKey] ?? []),
    ...(current.album.studio ? [current.album.studio] : [])
  ]
  const currentLabelSet = new Set(realLabels(currentLabels).map((l) => l.toLowerCase()))

  let similarArtistKeys = new Set<string>()
  const artistRatingKey = current.album.artistRatingKey
  if (artistRatingKey) {
    try {
      const similar = await listSimilarArtists(server, artistRatingKey)
      similarArtistKeys = new Set(similar.map((s) => s.ratingKey))
    } catch {
      // similar-artist source just contributes nothing
    }
  }

  // Nearest albums by sound, the current artist excluded server-side. Empty
  // (and harmless) on a server without sonic analysis.
  const sonicNeighbors = await listSonicallySimilarAlbums(server, opts.currentAlbumRatingKey, {
    limit: 40,
    maxDistance: SONIC_RADIO_MAX_DISTANCE,
    artistRatingKey: artistRatingKey ?? null
  })
  const sonicDistances: Record<string, number> = {}
  for (const n of sonicNeighbors) sonicDistances[n.album.ratingKey] = n.distance

  // Priority order matters: dedupe in chooseRadioAlbum keeps the first origin.
  const candidates: RadioCandidate[] = []
  for (const entry of (opts.listenLater ?? []).slice(0, 30)) {
    const a = byKey.get(entry.ratingKey)
    if (a && !a.viewCount) candidates.push({ album: a, origin: 'listen-later' })
  }
  // Similar artists before label-mates: Plex's graph is the stronger signal,
  // and dedupe keeps whichever origin an album is first seen under.
  for (const a of all) {
    if (a.artistRatingKey && similarArtistKeys.has(a.artistRatingKey)) {
      candidates.push({ album: a, origin: 'similar' })
    }
  }
  // Sonic neighbors next — the scorer applies their bonus by distance whatever
  // origin they land under; this just lets ones with no tag in common in.
  for (const n of sonicNeighbors) {
    const a = byKey.get(n.album.ratingKey)
    if (a) candidates.push({ album: a, origin: 'sonic' })
  }
  if (currentLabelSet.size > 0) {
    for (const a of all) {
      const labels = realLabels([...(albumLabels[a.ratingKey] ?? []), ...(a.studio ? [a.studio] : [])])
      if (labels.some((l) => currentLabelSet.has(l.toLowerCase()))) {
        candidates.push({ album: a, origin: 'label-mate' })
      }
    }
  }
  if (artistRatingKey) {
    for (const a of all) {
      if (a.artistRatingKey === artistRatingKey) candidates.push({ album: a, origin: 'same-artist' })
    }
  }
  for (const a of all) candidates.push({ album: a, origin: 'library' })

  // How common each tag is in this library — the scorer uses it to tell a
  // genre/label that means something from one that just describes the shelf.
  const genreCounts: Record<string, number> = {}
  const labelCounts: Record<string, number> = {}
  for (const a of all) {
    const gs = new Set(a.genres.map(normalizeGenreName))
    for (const g of gs) genreCounts[g] = (genreCounts[g] ?? 0) + 1
    const ls = new Set(
      realLabels([...(albumLabels[a.ratingKey] ?? []), ...(a.studio ? [a.studio] : [])]).map(
        normalizeLabelName
      )
    )
    for (const l of ls) labelCounts[l] = (labelCounts[l] ?? 0) + 1
  }

  return chooseRadioAlbum({
    currentAlbum: current.album,
    currentGenres: current.genres,
    currentLabels,
    candidates,
    steer: opts.steer ?? 'drift',
    albumLabels,
    history: opts.history ?? [],
    excludedAlbumKeys: excluded,
    now: Date.now(),
    rng: opts.rng,
    genreCounts,
    labelCounts,
    librarySize: all.length,
    sonicDistances
  })
}

// Plex's continuous=1 flag on /playQueues is supposed to auto-extend the queue
// with related tracks when it runs out, but on Plexamp targets this is
// notoriously unreliable — many setups silently stop at the end of the album
// instead. Roll our own: pick the next album (see pickContinuationAlbum) and
// append it. Plexamp advances into the new items after we refresh the queue.
export type ExtendResult =
  | { ok: true; album: ContinuationPick }
  | { ok: false; reason: string }

export async function extendQueueWithSimilarAlbum(
  server: ServerContext,
  player: PlayerContext | null,
  playQueueId: number,
  opts: ContinuationOpts
): Promise<ExtendResult> {
  const picked = await pickContinuationAlbum(server, opts)
  if (!picked) return { ok: false, reason: 'no eligible continuation album' }

  try {
    // PUT /playQueues/{id} with an album-level URI; Plex unfolds it into tracks
    // server-side. type=audio + next=0 appends to the end.
    await addToPlayQueue(server, playQueueId, picked.albumRatingKey, 'end')
    // Plexamp caches the queue locally after the initial playMedia; without
    // refreshPlayQueue it won't see the new items and will stop at what it
    // has. Retried — a stale player here means the record never plays. The
    // in-app player has no companion to nudge; it re-reads the queue itself.
    if (player) await refreshPlayQueueReliable(player, playQueueId)
  } catch (err) {
    return {
      ok: false,
      reason: `append failed: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  return { ok: true, album: picked }
}

export async function removeFromPlayQueue(
  server: ServerContext,
  playQueueId: number,
  playQueueItemId: number
): Promise<void> {
  const res = await plexFetch(
    `${server.baseUrl}/playQueues/${playQueueId}/items/${playQueueItemId}`,
    { method: 'DELETE', headers: plexHeaders(server.token) }
  )
  if (!res.ok) throw new Error(`Queue remove failed: ${res.status} ${await res.text()}`)
}

import { randomUUID } from 'node:crypto'
import { getSlskdUrl, getSlskdApiKey } from './store.js'
import { getSlskdPeerHistory } from './acquisitions.js'
import {
  searchReleaseCandidates,
  getReleaseTracks,
  getReleaseCandidate,
  pickEarliestReleaseInGroup,
  listSameCountSiblings
} from './musicbrainz.js'
import type {
  SlskdAlbumCandidate,
  SlskdAlbumGroup,
  SlskdDownloadFile,
  SlskdDownloads,
  SlskdDownloadUser,
  SlskdEnqueueRequest,
  SlskdEnqueueResult,
  SlskdFile,
  SlskdHealth,
  SlskdReleaseHint,
  SlskdSearchResult,
  SlskdPeerHistory,
  SlskdBrowseAlbum,
  SlskdUserBrowse
} from '../shared/slskd.js'
import { normalizeTitle } from '../shared/title-match.js'
import { splitPath, guessArtistAlbum } from '../shared/slskd-folder.js'
import { classicalParts, classicalSearchQueries, type ClassicalParts } from '../shared/classical-query.js'

// flac only: the user never wants lossy (mp3/m4a/aac/ogg/opus/wma) or wav.
// Dropping everything else at ingest (toFile) means those files vanish from
// search candidates, user browse, and the enqueue list alike — a mixed
// flac/m4a folder comes through flac-only, and an m4a-only share never shows.
const AUDIO_EXT = new Set(['flac'])
const EXT_WEIGHT: Record<string, number> = {
  flac: 1.0,
  wav: 0.85,
  m4a: 0.65,
  aac: 0.65,
  ogg: 0.6,
  opus: 0.6,
  wma: 0.4
}
const MIN_SCORE_THRESHOLD = 0.6
const SEARCH_TIMEOUT_MS = 90_000
const SEARCH_RESPONSE_LIMIT = 50
const POLL_INTERVAL_MS = 1500

function base(): string {
  return getSlskdUrl().replace(/\/$/, '')
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  const key = getSlskdApiKey()
  if (key) h['X-API-Key'] = key
  return h
}

const REQ_TIMEOUT_MS = 30_000

// Injectable fetch so unit tests can stub HTTP without a live slskd.
let fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args)

export function _setFetchForTests(f: typeof fetch): void {
  fetchImpl = f
}

async function req<T>(path: string, init?: RequestInit, timeoutMs = REQ_TIMEOUT_MS): Promise<T> {
  const configuredBase = base()
  if (!configuredBase) throw new Error('slskd is not configured')
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  // If caller passed a signal, abort when either fires.
  const callerSignal = init?.signal
  if (callerSignal) {
    if (callerSignal.aborted) ac.abort()
    else callerSignal.addEventListener('abort', () => ac.abort(), { once: true })
  }
  try {
    const r = await fetchImpl(`${configuredBase}${path}`, {
      ...init,
      headers: { ...headers(), ...(init?.headers ?? {}) },
      signal: ac.signal
    })
    if (!r.ok) {
      const body = await r.text().catch(() => '')
      throw new Error(`slskd ${path}: ${r.status} ${body}`)
    }
    const text = await r.text()
    if (!text) return undefined as T
    return JSON.parse(text) as T
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`slskd ${path}: timed out after ${timeoutMs}ms`)
    }
    throw err
  } finally {
    clearTimeout(t)
  }
}

export async function slskdHealth(): Promise<SlskdHealth> {
  const url = getSlskdUrl()
  try {
    // slskd 0.24+ returns version as { current, full, latest, ... }; older
    // builds returned a plain string. Accept either shape.
    const app = await req<{
      version?: string | { current?: string; full?: string }
    }>('/api/v0/application')
    const v = app.version
    const versionStr =
      typeof v === 'string' ? v : v?.current ?? v?.full ?? null
    return {
      ok: true,
      url,
      reachable: true,
      version: versionStr,
      error: null
    }
  } catch (err) {
    return {
      ok: false,
      url,
      reachable: false,
      version: null,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

// --- text normalization & similarity ---
// Exported for unit tests (and any future caller); pure string logic.

export function tokens(s: string): string[] {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1)
}

export function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const A = new Set(a)
  const B = new Set(b)
  let inter = 0
  for (const t of A) if (B.has(t)) inter++
  const union = A.size + B.size - inter
  return union === 0 ? 0 : inter / union
}

export function containment(query: string[], target: string[]): number {
  if (query.length === 0) return 0
  const T = new Set(target)
  let hit = 0
  for (const q of query) if (T.has(q)) hit++
  return hit / query.length
}

export function similarity(query: string, target: string): number {
  const qTok = tokens(query)
  const tTok = tokens(target)
  if (qTok.length === 0 || tTok.length === 0) return 0
  const j = jaccard(qTok, tTok)
  const c = containment(qTok, tTok)
  return Math.max(j, c)
}

// --- path parsing ---

const FILENAME_CLEANUP = [
  /^\s*\d{1,3}[.\s)-]+\s*/, // "01. ", "01 - "
  /^\s*[A-Z]\d{1,2}[.\s)-]+\s*/i, // "A1 - "
  /\s*\[[^\]]*\]\s*$/, // trailing "[320]"
  /\s*\(\s*\d{4}\s*\)\s*$/ // trailing "(1999)"
]

export function cleanStem(name: string): string {
  let s = name.replace(/\.[a-z0-9]{1,5}$/i, '')
  for (const re of FILENAME_CLEANUP) s = s.replace(re, '')
  return s.trim()
}

function extOf(filename: string): string {
  const i = filename.lastIndexOf('.')
  return i >= 0 ? filename.slice(i + 1).toLowerCase() : ''
}

export { splitPath, guessArtistAlbum } from '../shared/slskd-folder.js'

// --- scoring ---

interface QueryCtx {
  artist: string
  album: string
  artistTokens: string[]
  albumTokens: string[]
}

function matchScore(q: QueryCtx, parts: string[]): { score: number; artist: number; album: number } {
  const { artist: guessedArtist, album: guessedAlbum } = guessArtistAlbum(parts)
  const stem = cleanStem(parts[parts.length - 1] ?? '')

  // Consider the whole path too — lots of shares put artist/album tokens in the folder chain.
  const allPath = parts.join(' ')

  const artistTargets = [guessedArtist ?? '', allPath, stem].join(' ')
  const albumTargets = [guessedAlbum ?? '', allPath].join(' ')

  const artistScore = q.artistTokens.length ? similarity(q.artist, artistTargets) : 0
  const albumScore = q.albumTokens.length ? similarity(q.album, albumTargets) : 0

  // If album score is low because path had no album info, don't let it drag down.
  let albumWeight = 0.6
  let artistWeight = 0.4
  if (albumScore < 0.25) {
    albumWeight = 0
    artistWeight = 1.0
  }
  const score = artistScore * artistWeight + albumScore * albumWeight
  return { score, artist: artistScore, album: albumScore }
}

export function qualityScore(f: {
  extension: string
  bitRate: number | null
  hasFreeUploadSlot: boolean
  uploadSpeed: number
  queueLength: number
}): number {
  let s = EXT_WEIGHT[f.extension] ?? 0.3
  if (f.bitRate !== null) {
    if (f.bitRate >= 320) s += 0.2
    else if (f.bitRate >= 256) s += 0.1
    else if (f.bitRate < 128) s -= 0.3
  }
  if (f.hasFreeUploadSlot) s += 0.1
  if (f.uploadSpeed > 100_000) s += 0.05
  if (f.queueLength > 10) s -= 0.1
  return s
}

function formatSummary(files: SlskdFile[]): string {
  const exts = new Set(files.map((f) => f.extension))
  const extList = [...exts].sort().join('/')
  const bitrates = files.map((f) => f.bitRate).filter((b): b is number => b !== null)
  if (bitrates.length === 0) return `${files.length} · ${extList}`
  const avg = Math.round(bitrates.reduce((a, b) => a + b, 0) / bitrates.length)
  return `${files.length} · ${extList} · ${avg}kbps`
}

interface SlskdBrowseDirectory {
  name: string
  fileCount?: number
  files?: Array<{
    filename: string
    size: number
    bitRate?: number | null
    length?: number | null
  }>
}

interface SlskdBrowseResponse {
  directories?: SlskdBrowseDirectory[]
  lockedDirectories?: SlskdBrowseDirectory[]
}

/** Reduce a potentially enormous share tree to audio-bearing album folders. */
export function browseAlbumsFromResponse(
  response: SlskdBrowseResponse | SlskdBrowseDirectory[]
): { albums: SlskdBrowseAlbum[]; directoryCount: number; fileCount: number } {
  const directories = Array.isArray(response) ? response : (response.directories ?? [])
  const albums: SlskdBrowseAlbum[] = []
  let fileCount = 0
  for (const directory of directories) {
    const rawFiles = directory.files ?? []
    fileCount += directory.fileCount ?? rawFiles.length
    const sep = directory.name.includes('\\') ? '\\' : '/'
    const files = rawFiles
      .map((raw) => toFile({ ...raw, filename: `${directory.name}${sep}${raw.filename}` }))
      .filter((file): file is SlskdFile => file !== null)
      .sort((a, b) => a.filename.localeCompare(b.filename))
    if (files.length === 0) continue
    const parts = splitPath(files[0].filename)
    const guessed = guessArtistAlbum(parts)
    albums.push({
      folder: directory.name,
      name: splitPath(directory.name).at(-1) ?? directory.name,
      guessedArtist: guessed.artist,
      guessedAlbum: guessed.album,
      files,
      formatSummary: formatSummary(files)
    })
  }
  albums.sort((a, b) =>
    (a.guessedArtist ?? '').localeCompare(b.guessedArtist ?? '') ||
    (a.guessedAlbum ?? a.name).localeCompare(b.guessedAlbum ?? b.name)
  )
  return { albums, directoryCount: directories.length, fileCount }
}

export async function browseUser(username: string): Promise<SlskdUserBrowse> {
  const clean = username.trim()
  if (!clean) throw new Error('Soulseek username is required')
  // Large collections can take materially longer than an ordinary API call.
  const response = await req<SlskdBrowseResponse | SlskdBrowseDirectory[]>(
    `/api/v0/users/${encodeURIComponent(clean)}/browse`,
    undefined,
    120_000
  )
  return { username: clean, ...browseAlbumsFromResponse(response) }
}

// --- slskd API types (just what we use) ---

interface SlskdSearchResponse {
  username: string
  hasFreeUploadSlot: boolean
  uploadSpeed: number
  queueLength: number
  files: Array<{
    filename: string
    size: number
    bitRate?: number | null
    length?: number | null
  }>
}

interface SlskdSearchState {
  id: string
  isComplete: boolean
  state: string
  responseCount: number
  fileCount: number
}

// --- public API ---

export async function startSearch(searchText: string): Promise<{ id: string }> {
  const id = randomUUID()
  const text = searchText.trim()
  if (!text) throw new Error('empty search query')
  await req('/api/v0/searches', {
    method: 'POST',
    body: JSON.stringify({
      id,
      searchText: text,
      filterResponses: true,
      minimumPeerUploadSpeed: 10,
      // slskd looks up every responding peer on the Soulseek server. At the
      // default 250 responses a paste-list run made those lookups pile up
      // until every request timed out ("slskd is stuck", three times in 30
      // minutes on 2026-12-24). 100 still jammed on a long list on
      // 2026-12-27, so it is 50 now; that is plenty to rank an album.
      responseLimit: SEARCH_RESPONSE_LIMIT
    })
  })
  return { id }
}

// The Soulseek *server* silently drops searches containing certain overloaded
// terms — most notoriously "beatles", the most-searched artist in Soulseek
// history — relaying them to no peers, so the search times out with 0 responses
// even for ubiquitous albums (verified 2026-06: "abbey road" → 250 responses,
// "beatles abbey road" → 0). To stay resilient we try the full "artist album"
// query first, then fall back to album-only, then artist-only, breaking as soon
// as a query yields responses. MB reconcile + ranking always run on the
// original (artist, album), so dropping the artist from the *network query*
// never costs us the correct release/tracklist or artist-aware scoring.
export function buildSearchQueries(artist: string, album: string): string[] {
  const a = artist.trim()
  const b = album.trim()
  const queries: string[] = []
  const add = (q: string): void => {
    const t = q.trim()
    if (t && !queries.includes(t)) queries.push(t)
  }
  // Classical ("Leif Ove Andsnes" / "Grieg: Lyric Pieces"): short
  // performer-surname + composer + work queries, because shares name these
  // "Grieg - Lyric Pieces (Andsnes)" and every word has to be in the path.
  // The full title and the artist-only fallback just return noise here.
  const cp = classicalParts(a, b)
  if (cp) {
    for (const q of classicalSearchQueries(cp)) add(q)
    return queries
  }
  add([a, b].filter(Boolean).join(' '))
  if (a && b) {
    add(b) // album-only — survives a blocked artist token
    add(a) // artist-only — last resort
  }
  return queries
}

export async function pollResponses(searchId: string): Promise<SlskdSearchResponse[]> {
  return req<SlskdSearchResponse[]>(
    `/api/v0/searches/${encodeURIComponent(searchId)}/responses`
  )
}

export async function getSearchState(searchId: string): Promise<SlskdSearchState> {
  return req<SlskdSearchState>(`/api/v0/searches/${encodeURIComponent(searchId)}`)
}

export async function stopSearch(searchId: string): Promise<void> {
  try {
    await req(`/api/v0/searches/${encodeURIComponent(searchId)}`, { method: 'DELETE' })
  } catch {
    // best-effort cleanup
  }
}

// Some peers share generated digital silence cut to each track's exact
// MusicBrainz length, so name + duration checks pass. Size can't lie: real
// flac sits well above 77 kbit/s on Soulseek, silence compresses to almost
// nothing. Floor borrowed from Aurral's track matcher (48 kbit/s lossless).
const MIN_LOSSLESS_KBPS = 48

/** True when the listed size is too small to hold real audio of the listed length. */
export function isImpossiblySmall(size: number, lengthSec: number | null | undefined): boolean {
  if (!lengthSec || lengthSec <= 0 || !size) return false
  return (size * 8) / lengthSec / 1000 < MIN_LOSSLESS_KBPS
}

function toFile(raw: SlskdSearchResponse['files'][number]): SlskdFile | null {
  const extension = extOf(raw.filename)
  if (!AUDIO_EXT.has(extension)) return null
  if (isImpossiblySmall(raw.size, raw.length)) return null
  return {
    filename: raw.filename,
    size: raw.size,
    bitRate: raw.bitRate ?? null,
    length: raw.length ?? null,
    extension
  }
}

// Drop one-letter filler ("a", "i") so it can't dominate a short title —
// unless that would leave nothing. "A&W" normalizes to "a w", all filler;
// filtering it to zero tokens made the track uncountable, so every copy of
// Lana Del Rey's Ocean Blvd read 14/15.
function dropFiller(tokens: string[]): string[] {
  if (tokens.length <= 1) return tokens
  const kept = tokens.filter((t) => t.length > 1)
  return kept.length > 0 ? kept : tokens
}

// Given an ordered list of expected MB titles and a set of filenames, return
// how many distinct expected titles are covered. Files are matched to expected
// titles by normalized substring/token overlap; greedy per-title.
export function countMatchedTracks(
  expectedTitles: string[],
  files: SlskdFile[]
): number {
  if (expectedTitles.length === 0) return 0
  const stems = files.map((f) => {
    const base = f.filename.split(/[\\/]/).pop() ?? f.filename
    return normalizeTitle(cleanStem(base))
  })
  const used = new Array(stems.length).fill(false)
  let matched = 0
  for (const title of expectedTitles) {
    const nt = normalizeTitle(title)
    if (!nt) continue
    // Token-overlap matcher. Filter out single-char filler ("a", "i") to
    // keep noise from dominating short titles — but only when there's
    // more than one token. Titles like "#1" normalize to a single "1"
    // token and would otherwise be silently dropped (made Strawberry
    // Jam's "#1" track always uncountable, so every upload reported 8/9).
    const allTokens = nt.split(/\s+/).filter(Boolean)
    const titleTokens = dropFiller(allTokens)
    if (titleTokens.length === 0) continue
    let bestIdx = -1
    let bestScore = 0
    for (let i = 0; i < stems.length; i++) {
      if (used[i]) continue
      const stemAll = stems[i].split(/\s+/).filter(Boolean)
      const stemTokens = dropFiller(stemAll)
      if (stemTokens.length === 0) continue
      const set = new Set(stemTokens)
      const hit = titleTokens.filter((t) => set.has(t)).length
      const cov = hit / titleTokens.length
      if (cov > bestScore) {
        bestScore = cov
        bestIdx = i
      }
    }
    if (bestIdx >= 0 && bestScore >= 0.6) {
      used[bestIdx] = true
      matched += 1
    }
  }
  return matched
}

export function rankResponses(
  artist: string,
  album: string,
  responses: SlskdSearchResponse[],
  expectedTitles: string[] = [],
  peerHistory: Record<string, SlskdPeerHistory> = {}
): SlskdAlbumCandidate[] {
  // Classical: score folders on performer + composer surnames and the words
  // that name the work, not the Spotify-style "Composer: Work, Op. 12" title.
  const cp = classicalParts(artist, album)
  const qArtist = cp ? `${cp.performerKey} ${cp.composerKey}` : artist
  const qAlbum = cp ? cp.workWords.join(' ') : album
  const q: QueryCtx = {
    artist: qArtist,
    album: qAlbum,
    artistTokens: tokens(qArtist),
    albumTokens: tokens(qAlbum)
  }
  const performerTokens = cp ? tokens(cp.performerKey) : []

  interface Bucket {
    username: string
    hasFreeUploadSlot: boolean
    uploadSpeed: number
    queueLength: number
    folder: string
    guessedArtist: string | null
    guessedAlbum: string | null
    files: SlskdFile[]
    matchScores: number[]
    albumScores: number[]
    qualityScores: number[]
  }
  const buckets = new Map<string, Bucket>()

  for (const resp of responses) {
    for (const rawFile of resp.files) {
      const file = toFile(rawFile)
      if (!file) continue
      const parts = splitPath(file.filename)
      const { artist: ga, album: gb, folder } = guessArtistAlbum(parts)
      const { score, album: albumScore } = matchScore(q, parts)
      if (score < MIN_SCORE_THRESHOLD && albumScore < 0.5) continue

      const key = `${resp.username}|${folder}`
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = {
          username: resp.username,
          hasFreeUploadSlot: resp.hasFreeUploadSlot,
          uploadSpeed: resp.uploadSpeed,
          queueLength: resp.queueLength,
          folder,
          guessedArtist: ga,
          guessedAlbum: gb,
          files: [],
          matchScores: [],
          albumScores: [],
          qualityScores: []
        }
        buckets.set(key, bucket)
      }
      if (bucket.files.some((f) => f.filename === file.filename)) continue // same share seen by two queries
      bucket.files.push(file)
      bucket.matchScores.push(score)
      bucket.albumScores.push(albumScore)
      bucket.qualityScores.push(
        qualityScore({
          extension: file.extension,
          bitRate: file.bitRate,
          hasFreeUploadSlot: resp.hasFreeUploadSlot,
          uploadSpeed: resp.uploadSpeed,
          queueLength: resp.queueLength
        })
      )
    }
  }

  const candidates: SlskdAlbumCandidate[] = []
  // Relevance tier, sorted ahead of completeness: a folder that names the
  // album you asked for beats a fuller folder of a different record (Paul
  // Lewis's 13-track Mussorgsky must not outrank his Schubert sonatas). For
  // classical, naming the performer counts too: Grieg's Lyric Pieces played
  // by someone else is the wrong recording.
  const tier = new Map<SlskdAlbumCandidate, number>()
  for (const b of buckets.values()) {
    if (b.files.length === 0) continue
    const avg = (xs: number[]): number => xs.reduce((a, v) => a + v, 0) / xs.length
    const avgMatch = avg(b.matchScores)
    const avgAlbum = avg(b.albumScores)
    const pathTokens = new Set(tokens(`${b.folder} ${b.files[0]?.filename ?? ''}`))
    const namesPerformer = performerTokens.length > 0 && performerTokens.every((t) => pathTokens.has(t))
    const avgQuality = avg(b.qualityScores)
    const sortedFiles = b.files.slice().sort((x, y) => x.filename.localeCompare(y.filename))
    const matchedTracks = countMatchedTracks(expectedTitles, sortedFiles)
    let score: number
    if (expectedTitles.length > 0) {
      // With MB data, completeness dominates. A candidate missing tracks gets
      // heavily penalized, even if the files it does have are high quality.
      const completeness = matchedTracks / expectedTitles.length
      score = 0.6 * completeness + 0.25 * avgQuality + 0.15 * avgMatch
    } else {
      // Without MB data, fall back to file-count heuristic (cap at 12).
      const countBonus = Math.min(1, b.files.length / 12)
      score = 0.45 * avgMatch + 0.35 * avgQuality + 0.2 * countBonus
    }
    const candidate: SlskdAlbumCandidate = {
      username: b.username,
      hasFreeUploadSlot: b.hasFreeUploadSlot,
      uploadSpeed: b.uploadSpeed,
      queueLength: b.queueLength,
      folder: b.folder,
      guessedArtist: b.guessedArtist,
      guessedAlbum: b.guessedAlbum,
      files: sortedFiles,
      score,
      avgMatchScore: avgMatch,
      avgQualityScore: avgQuality,
      formatSummary: formatSummary(b.files),
      matchedTracks,
      successfulAlbums: peerHistory[b.username]?.successfulAlbums ?? 0,
      failedAlbums: peerHistory[b.username]?.failedAlbums ?? 0,
      historicalAverageSpeed: peerHistory[b.username]?.averageSpeed ?? 0
    }
    candidates.push(candidate)
    // A folder that matches most of the MB tracklist is the album whatever
    // it's called ("CD1"), so that counts as naming it.
    const namesAlbum = avgAlbum >= 0.5 || (expectedTitles.length > 0 && matchedTracks / expectedTitles.length >= 0.8)
    tier.set(candidate, (namesAlbum ? 1 : 0) + (namesPerformer ? 1 : 0))
  }

  // Album acquisition order is intentionally legible: completeness first,
  // lossless fidelity next, then the peer's currently advertised speed.
  // Reputation is a final tie-break and a visible hint, not permission for a
  // slow familiar peer to outrank a much faster source.
  const completeness = (c: SlskdAlbumCandidate): number => expectedTitles.length > 0
    ? c.matchedTracks / expectedTitles.length
    : Math.min(1, c.files.length / 12)
  const losslessRatio = (c: SlskdAlbumCandidate): number =>
    c.files.filter((f) => f.extension === 'flac' || f.extension === 'wav').length / c.files.length
  candidates.sort((a, b) =>
    (tier.get(b) ?? 0) - (tier.get(a) ?? 0) ||
    completeness(b) - completeness(a) ||
    losslessRatio(b) - losslessRatio(a) ||
    b.uploadSpeed - a.uploadSpeed ||
    b.successfulAlbums - a.successfulAlbums ||
    b.score - a.score
  )
  return candidates.slice(0, 50)
}

function compactKey(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

// Collapse candidates by normalized (artist, album) — many users sharing the
// same release produce separate candidates; the UI wants one album card with
// alternates behind a disclosure.
export function groupCandidatesByAlbum(
  candidates: SlskdAlbumCandidate[]
): SlskdAlbumGroup[] {
  const buckets = new Map<string, SlskdAlbumCandidate[]>()
  for (const c of candidates) {
    const albumPart = compactKey(c.guessedAlbum ?? c.folder)
    const artistPart = compactKey(c.guessedArtist ?? '')
    // Album alone is usually distinctive; include artist only when present to
    // avoid splitting groups when one candidate's parent folder was missing.
    const key = artistPart ? `${artistPart}::${albumPart}` : albumPart || c.folder
    const bucket = buckets.get(key)
    if (bucket) bucket.push(c)
    else buckets.set(key, [c])
  }
  const groups: SlskdAlbumGroup[] = []
  for (const [key, members] of buckets) {
    // Already sorted descending by score within the input; primary = first.
    const primary = members[0]
    groups.push({
      key,
      displayArtist: primary.guessedArtist ?? '',
      displayAlbum: primary.guessedAlbum ?? primary.folder,
      primary,
      alternates: members.slice(1)
    })
  }
  // Map insertion order follows the already-ranked candidates, so retaining
  // it keeps group cards under the same completeness/speed rule.
  return groups
}

/** Does a release title name this classical work? (Most of the work's
 *  significant words appear in it.) */
export function namesWork(cp: ClassicalParts, title: string): boolean {
  const t = new Set(tokens(title))
  const want = cp.workWords.flatMap((w) => tokens(w))
  if (want.length === 0) return false
  const hit = want.filter((w) => t.has(w)).length
  return hit / want.length >= 0.6
}

async function mbReleaseHint(
  artist: string,
  album: string,
  preferredReleaseMbid?: string
): Promise<{ hint: SlskdReleaseHint; titles: string[] } | null> {
  try {
    // User-pinned release takes precedence — skip search entirely.
    if (preferredReleaseMbid) {
      const [cand, titles] = await Promise.all([
        getReleaseCandidate(preferredReleaseMbid),
        getReleaseTracks(preferredReleaseMbid)
      ])
      if (!cand || titles.length === 0) return null
      return {
        hint: {
          mbid: cand.mbid,
          title: cand.title,
          artistName: cand.artistName,
          date: cand.date,
          expectedTrackCount: titles.length
        },
        titles
      }
    }

    if (!album.trim()) return null
    const cp = classicalParts(artist, album)
    // Classical: search MB on performer + the work (no "Grieg:" prefix), and
    // only trust a release whose title actually names the work — otherwise
    // "Andsnes / Grieg: Lyric Pieces" picked his Piano Concertos and scored
    // every Lyric Pieces folder as 2/13.
    const raw = cp
      ? await searchReleaseCandidates(cp.performer, cp.work, 8)
      : await searchReleaseCandidates(artist, album, 5)
    const candidates = cp ? raw.filter((c) => namesWork(cp, c.title)) : raw
    if (candidates.length === 0) return null
    // Prefer the top-scored result whose track count is plausible (>= 2).
    // The threshold rejects 1-track singles. We used to require >= 3 but that
    // also discarded legit 2-track EPs (e.g. Jeff Parker ETA IVtet's "Happy
    // Today"), forcing the resolver onto a longer, non-canonical edition.
    const picked = candidates.find((c) => (c.trackCount ?? 0) >= 2) ?? candidates[0]
    // Bias toward the original release: if the picked release is a deluxe /
    // anniversary / reissue edition, swap to the earliest-dated release in the
    // same release-group. Cratedigger is album-oriented, and user doesn't want
    // expected-track-count inflated by bonus tracks.
    let finalMbid = picked.mbid
    let finalTitle = picked.title
    let finalArtist = picked.artistName
    let finalDate = picked.date
    const earliest = await pickEarliestReleaseInGroup(picked.mbid).catch(() => null)
    if (earliest && earliest !== picked.mbid) {
      const cand = await getReleaseCandidate(earliest).catch(() => null)
      if (cand) {
        finalMbid = cand.mbid
        finalTitle = cand.title
        finalArtist = cand.artistName || picked.artistName
        finalDate = cand.date
      }
    }
    const titles = await getReleaseTracks(finalMbid)
    if (titles.length === 0) return null
    return {
      hint: {
        mbid: finalMbid,
        title: finalTitle,
        artistName: finalArtist,
        date: finalDate,
        expectedTrackCount: titles.length
      },
      titles
    }
  } catch {
    return null
  }
}

// Score same-release-group siblings of `currentMbid` against the actual files
// the user is about to download (the top slskd candidate). Returns a swap if
// any sibling beats the current matched count; otherwise null. Bounded by
// listSameCountSiblings (≤6 MB calls + one per sibling tracklist). See the
// helper in musicbrainz.ts for the Beleléu case that motivated this.
async function maybeSwapToSibling(
  currentMbid: string,
  currentTitles: string[],
  topCandidateFiles: SlskdFile[],
  currentMatched: number
): Promise<{ titles: string[]; hint: SlskdReleaseHint } | null> {
  try {
    const siblings = await listSameCountSiblings(currentMbid)
    if (siblings.length === 0) return null
    const sortedFiles = topCandidateFiles
      .slice()
      .sort((x, y) => x.filename.localeCompare(y.filename))
    let bestMatched = currentMatched
    let bestSibling: { titles: string[]; hint: SlskdReleaseHint } | null = null
    for (const s of siblings) {
      const titles = await getReleaseTracks(s.mbid).catch(() => [] as string[])
      if (titles.length === 0) continue
      const matched = countMatchedTracks(titles, sortedFiles)
      if (matched > bestMatched) {
        // Need the proper hint shape; fetch the candidate row for artist name.
        const cand = await getReleaseCandidate(s.mbid).catch(() => null)
        if (!cand) continue
        bestMatched = matched
        bestSibling = {
          titles,
          hint: {
            mbid: cand.mbid,
            title: cand.title,
            artistName: cand.artistName,
            date: cand.date,
            expectedTrackCount: titles.length
          }
        }
        // Found a perfect-match release; no need to keep checking.
        if (matched === titles.length) break
      }
    }
    return bestSibling
  } catch {
    return null
  }
}

// slskd rejects concurrent /api/v0/searches with 429 ("Only one concurrent
// operation is permitted"), so every searchAndWait must wait its turn. We also
// await stopSearch before releasing, so slskd has finished cleanup before the
// next POST — otherwise DELETE vs POST can still race.
let searchChain: Promise<unknown> = Promise.resolve()
let searchCooldownMs = 10_000
export function _setSearchCooldownForTests(ms: number): void {
  searchCooldownMs = ms
}

// Classical stops widening once this many peers have answered.
const CLASSICAL_ENOUGH_RESPONSES = 8

/** Pool two queries' responses: one entry per peer, files de-duplicated. */
export function mergeResponses(a: SlskdSearchResponse[], b: SlskdSearchResponse[]): SlskdSearchResponse[] {
  const byUser = new Map<string, SlskdSearchResponse>()
  for (const r of [...a, ...b]) {
    const prev = byUser.get(r.username)
    if (!prev) {
      byUser.set(r.username, { ...r, files: [...r.files] })
      continue
    }
    const seen = new Set(prev.files.map((f) => f.filename))
    for (const f of r.files) if (!seen.has(f.filename)) prev.files.push(f)
  }
  return [...byUser.values()]
}

// Start one slskd search for `searchText`, poll until it completes (or the
// timeout elapses), and return the materialised responses. Owns the search's
// full lifecycle including cleanup, so callers can fire several in sequence.
async function searchOnce(
  searchText: string,
  signal?: AbortSignal
): Promise<{ responses: SlskdSearchResponse[]; complete: boolean }> {
  const start = Date.now()
  const { id } = await startSearch(searchText)
  try {
    let lastResponses: SlskdSearchResponse[] = []
    let complete = false
    while (Date.now() - start < SEARCH_TIMEOUT_MS) {
      if (signal?.aborted) break
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      const [state, responses] = await Promise.all([
        getSearchState(id).catch(() => null),
        pollResponses(id).catch(() => [] as SlskdSearchResponse[])
      ])
      lastResponses = responses
      if (state?.isComplete) {
        complete = true
        break
      }
    }
    // slskd only materialises the /responses payload when the search
    // completes, and it lags a beat behind the isComplete flag — so the
    // concurrent fetch on the tick we broke on usually still came back
    // empty, and we'd rank an empty set ("no results" for every search).
    // Now that the search is done, re-poll until the payload shows up
    // (bounded), so a real result set isn't dropped to the materialisation lag.
    if (complete && !signal?.aborted && lastResponses.length === 0) {
      for (let i = 0; i < 3; i++) {
        const fresh = await pollResponses(id).catch(() => [] as SlskdSearchResponse[])
        if (fresh.length > 0) {
          lastResponses = fresh
          break
        }
        if (signal?.aborted) break
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }
    }
    return { responses: lastResponses, complete }
  } finally {
    await stopSearch(id)
  }
}

export function searchAndWait(
  artist: string,
  album: string,
  options: { signal?: AbortSignal; preferredReleaseMbid?: string } = {}
): Promise<SlskdSearchResult> {
  const { signal, preferredReleaseMbid } = options
  const run = async (): Promise<SlskdSearchResult> => {
    const start = Date.now()
    // Kick off MB lookup in parallel with the slskd search; it only delays us
    // if slskd finishes first (rare — slskd is slow). MB always reconciles on
    // the user's full (artist, album), regardless of which network query wins.
    const mbPromise = mbReleaseHint(artist, album, preferredReleaseMbid)
    // Try progressively looser network queries until one returns responses, so
    // a server-blocked artist token (e.g. "beatles") can't zero out an album
    // that peers actually have. See buildSearchQueries.
    let lastResponses: SlskdSearchResponse[] = []
    let complete = false
    // Classical runs its short queries one after another and pools what comes
    // back (the specific "Andsnes Grieg Lyric Pieces" often finds two shares;
    // "Grieg Lyric Pieces" finds the ones filed without the performer's name).
    // Everything else stops at the first query that answers.
    const classical = classicalParts(artist, album) !== null
    for (const text of buildSearchQueries(artist, album)) {
      if (signal?.aborted) break
      const r = await searchOnce(text, signal)
      lastResponses = classical ? mergeResponses(lastResponses, r.responses) : r.responses
      complete = r.complete
      if (!classical && lastResponses.length > 0) break
      if (classical && lastResponses.length >= CLASSICAL_ENOUGH_RESPONSES) break
    }
    {
      const mb = await mbPromise
      let expectedTitles = mb?.titles ?? []
      const peerHistory = getSlskdPeerHistory()
      let candidates = rankResponses(artist, album, lastResponses, expectedTitles, peerHistory)
      let release = mb?.hint ?? null
      // Sibling-release fallback: when the auto-picked release didn't fully
      // match the best slskd candidate, MB likely has another pressing in the
      // same release group whose tracklist actually corresponds to the files
      // the user is about to download. Try same-count siblings and swap if
      // one beats the current pick. Bounded by listSameCountSiblings (≤6).
      // Only runs when (a) we have an MB pick, (b) auto-picked (not user-pinned),
      // and (c) the top candidate is a partial match.
      if (
        mb &&
        !preferredReleaseMbid &&
        expectedTitles.length > 0 &&
        candidates.length > 0 &&
        candidates[0].matchedTracks < expectedTitles.length
      ) {
        const better = await maybeSwapToSibling(
          mb.hint.mbid,
          expectedTitles,
          candidates[0].files,
          candidates[0].matchedTracks
        )
        if (better) {
          expectedTitles = better.titles
          release = better.hint
          candidates = rankResponses(artist, album, lastResponses, expectedTitles, peerHistory)
        }
      }
      return {
        query: { artist, album },
        candidates,
        albums: groupCandidatesByAlbum(candidates),
        release,
        responseCount: lastResponses.length,
        complete,
        elapsedMs: Date.now() - start
      }
    }
  }
  const next = searchChain.then(run, run)
  // Breathe between searches so slskd can drain the previous one's peer
  // lookups before the next batch of responses lands (see responseLimit).
  searchChain = next
    .catch(() => undefined)
    .then(() => new Promise((r) => setTimeout(r, searchCooldownMs)))
  return next
}

// When slskd's connection to the Soulseek server backs up (usually after a
// big paste-list run), every enqueue comes back 500 "The wait timed out
// after 5000 milliseconds", or never answers at all. Only a
// `docker restart slskd` clears it.
export const SLSKD_STUCK = 'slskd is stuck — restart it (docker restart slskd)'
export function isSlskdStuck(msg: string): boolean {
  return /wait timed out|timed out after/i.test(msg)
}
// A healthy enqueue answers in well under a second.
const ENQUEUE_TIMEOUT_MS = 10_000

// Delay before re-trying a batch slskd refused. Injectable so the retry test
// doesn't sit through it.
let enqueueRetryDelayMs = 2500
export function _setEnqueueRetryDelayForTests(ms: number): void {
  enqueueRetryDelayMs = ms
}

export async function enqueueDownload(req_: SlskdEnqueueRequest): Promise<SlskdEnqueueResult> {
  const errors: { filename: string; error: string }[] = []
  let accepted = 0
  let alreadyInProgress = 0
  // slskd accepts one POST with a list; soulbeet batches in 3s to be gentle.
  const batchSize = 3
  const path = `/api/v0/transfers/downloads/${encodeURIComponent(req_.username)}`
  const post = (batch: SlskdEnqueueRequest['files']): Promise<unknown> =>
    req(
      path,
      {
        method: 'POST',
        body: JSON.stringify(batch.map((f) => ({ filename: f.filename, size: f.size })))
      },
      ENQUEUE_TIMEOUT_MS
    )
  for (let i = 0; i < req_.files.length; i += batchSize) {
    const batch = req_.files.slice(i, i + batchSize)
    try {
      await post(batch)
      accepted += batch.length
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err)
      if (/already in progress/i.test(msg)) {
        alreadyInProgress += batch.length
        continue
      }
      // slskd's server loop is jammed (see isSlskdStuck). Retrying and
      // walking the remaining batches just leaves the button on
      // "queueing…" for minutes — give up on the whole album now.
      if (isSlskdStuck(msg)) {
        for (const f of req_.files.slice(i)) errors.push({ filename: f.filename, error: SLSKD_STUCK })
        break
      }
      // The FIRST batch to a peer routinely fails: slskd has to open a
      // connection to them before it can enqueue anything, and if that
      // handshake hasn't finished the POST comes back "Failed to connect to
      // user …" — while the next batch, a couple of seconds later, sails
      // through. Seen on Mineral and The Promise Ring 2026-09-23: tracks 1–3
      // silently missing, 4–12 fine. One retry after a pause covers it.
      await new Promise((r) => setTimeout(r, enqueueRetryDelayMs))
      try {
        await post(batch)
        accepted += batch.length
        continue
      } catch (err2) {
        msg = err2 instanceof Error ? err2.message : String(err2)
        if (/already in progress/i.test(msg)) {
          alreadyInProgress += batch.length
          continue
        }
      }
      for (const f of batch) errors.push({ filename: f.filename, error: msg })
    }
    if (i + batchSize < req_.files.length) {
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  return { username: req_.username, accepted, alreadyInProgress, errors }
}

interface RawDownloadFile {
  id: string
  filename: string
  state?: string
  percentComplete?: number
  size?: number
  bytesTransferred?: number
  averageSpeed?: number
  startedAt?: string | null
  endedAt?: string | null
}
interface RawDownloadDir {
  directory: string
  files: RawDownloadFile[]
}
interface RawDownloadUser {
  username: string
  directories: RawDownloadDir[]
}

function classifyState(s: string): 'inProgress' | 'completed' | 'errored' | 'queued' | 'other' {
  const low = s.toLowerCase()
  if (low.includes('inprogress') || low.includes('initializing')) return 'inProgress'
  if (low.includes('succeeded')) return 'completed'
  if (
    low.includes('errored') ||
    low.includes('timedout') ||
    low.includes('cancelled') ||
    low.includes('rejected')
  ) {
    return 'errored'
  }
  if (low.includes('queued')) return 'queued'
  return 'other'
}

export async function removeDownload(
  username: string,
  id: string
): Promise<void> {
  await req(
    `/api/v0/transfers/downloads/${encodeURIComponent(username)}/${encodeURIComponent(id)}?remove=true`,
    { method: 'DELETE' }
  )
}

// Retry = drop the prior (likely errored) entry then re-POST the same file.
// slskd's own UI does the same dance; there's no dedicated retry endpoint.
export async function retryDownload(
  username: string,
  id: string,
  filename: string,
  size: number
): Promise<void> {
  // Best-effort remove; if the entry is already gone (e.g. user clicked twice)
  // slskd returns 404 and we ignore it.
  try {
    await removeDownload(username, id)
  } catch (err) {
    if (!/404/.test(err instanceof Error ? err.message : String(err))) throw err
  }
  // Small gap so slskd has time to finalize the delete before the new POST.
  await new Promise((r) => setTimeout(r, 250))
  await req(
    `/api/v0/transfers/downloads/${encodeURIComponent(username)}`,
    {
      method: 'POST',
      body: JSON.stringify([{ filename, size }])
    }
  )
}

export async function listDownloads(): Promise<SlskdDownloads> {
  const raw = await req<RawDownloadUser[]>('/api/v0/transfers/downloads')
  const users: SlskdDownloadUser[] = []
  const totals = { files: 0, inProgress: 0, completed: 0, errored: 0, queued: 0 }
  for (const u of raw) {
    let inProgress = 0
    let completed = 0
    let errored = 0
    let total = 0
    const directories = u.directories.map((d) => {
      const files: SlskdDownloadFile[] = d.files.map((f) => {
        total += 1
        totals.files += 1
        const state = f.state ?? 'Unknown'
        const cls = classifyState(state)
        if (cls === 'inProgress') {
          inProgress += 1
          totals.inProgress += 1
        } else if (cls === 'completed') {
          completed += 1
          totals.completed += 1
        } else if (cls === 'errored') {
          errored += 1
          totals.errored += 1
        } else if (cls === 'queued') {
          totals.queued += 1
        }
        return {
          id: f.id,
          filename: f.filename,
          state,
          percent: f.percentComplete ?? 0,
          size: f.size ?? 0,
          bytesTransferred: f.bytesTransferred ?? 0,
          averageSpeed: f.averageSpeed ?? 0,
          startedAt: f.startedAt ?? null,
          endedAt: f.endedAt ?? null
        }
      })
      return { directory: d.directory, files }
    })
    users.push({
      username: u.username,
      directories,
      totalFiles: total,
      inProgressFiles: inProgress,
      completedFiles: completed,
      erroredFiles: errored
    })
  }
  // Most-active users first: inProgress desc, then queued/errored, then completed-only last.
  users.sort((a, b) => {
    if (a.inProgressFiles !== b.inProgressFiles) return b.inProgressFiles - a.inProgressFiles
    if (a.erroredFiles !== b.erroredFiles) return b.erroredFiles - a.erroredFiles
    return b.totalFiles - a.totalFiles
  })
  return { users, totals }
}

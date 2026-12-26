import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PUBLIC_BUILD } from '../shared/build-flags.js'
import type { ExtraStudioCredits } from '../shared/studio.js'
import { getTaggerApiKey, getTaggerUrl } from './store.js'

// Producer / engineer / mixer names the tagger collected from Discogs and
// Wikipedia (GET /credits/extra, see service/app/studio_credits.py), keyed by
// Plex album key. They fill in the studio badges where MusicBrainz has no
// board credits. Read at most once an hour, with a copy on disk so the badges
// survive the tagger being out of reach. No tagger (the friends build) → none.

const TTL_MS = 60 * 60 * 1000
const RETRY_AFTER_FAILURE_MS = 60 * 1000

let memo: { at: number; albums: ExtraStudioCredits; live: boolean } | null = null
let inflight: Promise<ExtraStudioCredits> | null = null

function cachePath(): string {
  return join(app.getPath('userData'), 'extra-credits-cache.json')
}

function toAlbums(raw: unknown): ExtraStudioCredits {
  const albums = (raw as { albums?: unknown } | null)?.albums
  return albums && typeof albums === 'object' ? (albums as ExtraStudioCredits) : {}
}

function readDisk(): ExtraStudioCredits {
  try {
    return toAlbums(JSON.parse(readFileSync(cachePath(), 'utf8')))
  } catch {
    return {}
  }
}

async function fetchExtra(): Promise<{ albums: ExtraStudioCredits; live: boolean }> {
  const base = getTaggerUrl().replace(/\/$/, '')
  const key = getTaggerApiKey()
  if (PUBLIC_BUILD || !base || !key) return { albums: {}, live: true }
  try {
    const r = await fetch(`${base}/credits/extra`, {
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(20_000)
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const doc = (await r.json()) as unknown
    try {
      const tmp = `${cachePath()}.tmp`
      writeFileSync(tmp, JSON.stringify(doc))
      renameSync(tmp, cachePath())
    } catch {
      // A cache that can't be written only costs the offline fallback.
    }
    return { albums: toAlbums(doc), live: true }
  } catch (e) {
    console.warn('[extra-credits] tagger fetch failed, using disk cache:', (e as Error).message)
    return { albums: readDisk(), live: false }
  }
}

export async function getExtraStudioCredits(force = false): Promise<ExtraStudioCredits> {
  const ttl = memo?.live ? TTL_MS : RETRY_AFTER_FAILURE_MS
  if (!force && memo && Date.now() - memo.at < ttl) return memo.albums
  if (!inflight) {
    inflight = fetchExtra()
      .then(({ albums, live }) => {
        memo = { at: Date.now(), albums, live }
        return albums
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

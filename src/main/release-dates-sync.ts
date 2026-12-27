// Keeps this Mac's album release dates in step with every other app's.
//
// A release date comes from MusicBrainz, and each Mac only knew the albums it
// had looked up itself (original-years.ts). A Mac that had crawled the whole
// library and one that hadn't sorted "release date" differently: two December
// records at the top on one, filed under January on the other (2026-12-27).
//
// With a tagger set up: PUT the dates this Mac knows that the shared list
// doesn't; the tagger merges them and answers with the whole list
// (service/app/release_dates.py). Without one (the friends build, which can't
// reach a tagger): read the public copy the tagger's box uploads next to the
// critics' picks (scripts/publish-picks.mjs).
//
// The shared dates sit *under* this Mac's own, so they only show where it has
// none. A copy is kept on disk so the order holds when the tagger is out of
// reach. Failure is always soft.

import { app } from 'electron'
import { createHash } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PUBLIC_BUILD } from '../shared/build-flags.js'
import { cleanSharedDates, datesToShare, effectiveSharedDates } from '../shared/release-dates.js'
import { originalYears } from './original-years.js'
import { getTaggerApiKey, getTaggerUrl, getValue } from './store.js'

const PUBLIC_URL =
  'https://github.com/mendwright/cratedigger-public/releases/download/charts-data/release-dates.json'
// The tagger pass is one small request when nothing changed; the public copy
// is a file download, and the box only re-uploads it every half hour.
const TAGGER_EVERY_MS = 10 * 60 * 1000
const PUBLIC_EVERY_MS = 3 * 60 * 60 * 1000
// Uploads go in slices so a first run (a whole library) isn't one huge body.
const PUT_SLICE = 2000

/** The shared dates that just took effect on this Mac: ratingKey → date. The window patches its album lists with them. */
export type SharedDatesChange = { dates: Record<string, string> }

let notify: ((change: SharedDatesChange) => void) | null = null
let timer: NodeJS.Timeout | null = null
let running = false
let loadedTag: string | null = null
let shared = new Map<string, string>()
const sent = new Set<string>()

/** Names a Plex server without giving its id away in the public copy. */
export function serverTag(serverId: string): string {
  return createHash('sha256').update(serverId).digest('hex').slice(0, 16)
}

function cachePath(): string {
  return join(app.getPath('userData'), 'release-dates-shared.json')
}

async function readDisk(tag: string): Promise<Map<string, string>> {
  try {
    const doc = JSON.parse(await readFile(cachePath(), 'utf8')) as { tag?: unknown; dates?: unknown }
    return doc.tag === tag ? cleanSharedDates(doc.dates) : new Map()
  } catch {
    return new Map()
  }
}

async function writeDisk(tag: string, dates: Map<string, string>): Promise<void> {
  try {
    const tmp = `${cachePath()}.tmp`
    await writeFile(tmp, JSON.stringify({ tag, savedAt: Date.now(), dates: Object.fromEntries(dates) }))
    await rename(tmp, cachePath())
  } catch {
    // A copy that can't be written only costs the offline fallback.
  }
}

function useTagger(): boolean {
  return !PUBLIC_BUILD && getTaggerUrl().trim() !== '' && getTaggerApiKey() !== ''
}

async function fromTagger(tag: string): Promise<Map<string, string>> {
  const base = getTaggerUrl().replace(/\/$/, '')
  const headers = { 'X-API-Key': getTaggerApiKey(), 'content-type': 'application/json' }
  const call = async (init: RequestInit): Promise<Map<string, string>> => {
    const r = await fetch(`${base}/release-dates/${tag}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20_000)
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return cleanSharedDates(((await r.json()) as { dates?: unknown }).dates)
  }
  let list = await call({ method: 'GET' })
  const mine = Object.entries(datesToShare(await originalYears.entries(), list, sent))
  for (let i = 0; i < mine.length; i += PUT_SLICE) {
    const slice = mine.slice(i, i + PUT_SLICE)
    list = await call({ method: 'PUT', body: JSON.stringify({ dates: Object.fromEntries(slice) }) })
    for (const [key, value] of slice) sent.add(`${key}=${value}`)
  }
  return list
}

async function fromPublicCopy(tag: string): Promise<Map<string, string>> {
  const r = await fetch(PUBLIC_URL, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const doc = (await r.json()) as { servers?: Record<string, unknown> }
  return cleanSharedDates(doc.servers?.[tag])
}

/** One pass: fetch the shared dates for the signed-in server, lay them under
 *  this Mac's own, and tell the window which albums moved. */
export async function syncReleaseDatesNow(): Promise<void> {
  const serverId = getValue('preferredServerId')
  if (!serverId) {
    // Not signed in yet: look again soon rather than on the slow timer.
    setTimeout(() => void syncReleaseDatesNow(), 30_000).unref?.()
    return
  }
  if (running) return
  running = true
  try {
    const tag = serverTag(serverId)
    if (loadedTag !== tag) {
      // First pass, or the user switched servers: start from the disk copy so
      // the order is right before (and without) the network.
      const fromDisk = readDisk(tag)
      originalYears.waitForShared(fromDisk)
      shared = await fromDisk
      loadedTag = tag
      sent.clear()
      originalYears.setShared(shared)
    }
    const local = await originalYears.entries()
    const before = effectiveSharedDates(local, shared)
    let next: Map<string, string>
    try {
      next = useTagger() ? await fromTagger(tag) : await fromPublicCopy(tag)
    } catch (err) {
      console.warn('[release-dates] fetch failed, keeping the last copy:', (err as Error).message)
      return
    }
    // An empty answer (a server nobody has uploaded for, a bad read) must not
    // wipe a good copy.
    if (next.size === 0) return
    // The user may have switched servers while the request was out.
    if (loadedTag !== tag) return
    shared = next
    originalYears.setShared(shared)
    void writeDisk(tag, shared)
    const changed: Record<string, string> = {}
    for (const [key, value] of effectiveSharedDates(local, shared)) {
      if (before.get(key) !== value) changed[key] = value
    }
    if (Object.keys(changed).length > 0) notify?.({ dates: changed })
  } finally {
    running = false
  }
}

/** Start syncing: one pass now, then on a slow timer. */
export function startReleaseDatesSync(onChange: (change: SharedDatesChange) => void): void {
  notify = onChange
  void syncReleaseDatesNow()
  timer ??= setInterval(
    () => void syncReleaseDatesNow(),
    useTagger() ? TAGGER_EVERY_MS : PUBLIC_EVERY_MS
  )
  timer.unref?.()
}

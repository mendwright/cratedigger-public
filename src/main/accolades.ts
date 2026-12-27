import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setCritics, type Accolade, type CriticDef, type PicksCatalog } from '../shared/accolades.js'
import { PUBLIC_BUILD } from '../shared/build-flags.js'
import { FRIEND_SOURCES, type FriendSource } from '../shared/friend.js'
import { getTaggerApiKey, getTaggerUrl } from './store.js'

// Critics' picks come from the tagger (GET /accolades, see
// service/app/accolades.py). A friend's pick can be added from another Mac,
// a phone or by hand on the tagger, so the list is re-read every 10 minutes
// at most (the window asks again when it comes back to the front), with a
// copy on disk so covers keep their stickers when the tagger is unreachable
// (off the tailnet, box down). A fetch that fell back to the disk copy is
// retried after 30 seconds: one failed fetch at launch used to pin the old
// list until the next launch.
// No tagger configured (the friends build) → the public copy, see below.

const TTL_MS = 10 * 60 * 1000
const RETRY_AFTER_FAILURE_MS = 30 * 1000

/** What the tagger serves: the picks, who the critics are, and the shared
 *  studio list (null until someone saves one). `sources` is null when the
 *  copy we have predates the catalog, so the built-in critics apply. */
interface PicksDoc {
  entries: Accolade[]
  sources: CriticDef[] | null
  studioPeople: string[] | null
  updatedAt: string | null
}

let memo: { at: number; doc: PicksDoc; live: boolean } | null = null
let inflight: Promise<PicksDoc> | null = null

function cachePath(): string {
  return join(app.getPath('userData'), 'accolades-cache.json')
}

function toDoc(raw: unknown): PicksDoc {
  const d = (raw ?? {}) as {
    entries?: unknown
    sources?: unknown
    studioPeople?: unknown
    updatedAt?: unknown
  }
  return {
    entries: Array.isArray(d.entries) ? (d.entries as Accolade[]) : [],
    sources: Array.isArray(d.sources) ? (d.sources as CriticDef[]) : null,
    studioPeople: Array.isArray(d.studioPeople)
      ? d.studioPeople.filter((n): n is string => typeof n === 'string')
      : null,
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : null
  }
}

function readDisk(): PicksDoc {
  try {
    return toDoc(JSON.parse(readFileSync(cachePath(), 'utf8')))
  } catch {
    return toDoc(null)
  }
}

function writeDisk(doc: PicksDoc): void {
  try {
    const tmp = `${cachePath()}.tmp`
    writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), ...doc }))
    renameSync(tmp, cachePath())
  } catch {
    // A cache that can't be written only costs the offline fallback.
  }
}

// Friends can't reach a tagger (it is tailnet-only), so with none set up the
// picks come from a public copy the tagger's box uploads next to the charts
// snapshot (scripts/publish-picks.mjs). It holds the critics and their picks
// only: no friends' picks, no studio list.
const PUBLIC_PICKS_URL =
  'https://github.com/mendwright/cratedigger-public/releases/download/charts-data/picks.json'

async function fetchPicks(): Promise<{ doc: PicksDoc; live: boolean }> {
  const base = getTaggerUrl().replace(/\/$/, '')
  const key = getTaggerApiKey()
  const fromTagger = !PUBLIC_BUILD && !!base && !!key
  try {
    const r = fromTagger
      ? await fetch(`${base}/accolades`, {
          headers: { 'X-API-Key': key },
          signal: AbortSignal.timeout(15_000)
        })
      : await fetch(PUBLIC_PICKS_URL, { signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const doc = toDoc(await r.json())
    // The public copy never carries a studio list; keep it null so the
    // per-Mac list in Settings applies.
    if (!fromTagger) doc.studioPeople = null
    writeDisk(doc)
    return { doc, live: true }
  } catch (e) {
    console.warn('[accolades] picks fetch failed, using disk cache:', (e as Error).message)
    return { doc: readDisk(), live: false }
  }
}

async function loadDoc(force = false): Promise<PicksDoc> {
  const ttl = memo?.live ? TTL_MS : RETRY_AFTER_FAILURE_MS
  if (!force && memo && Date.now() - memo.at < ttl) return memo.doc
  if (!inflight) {
    inflight = fetchPicks()
      .then(({ doc, live }) => {
        memo = { at: Date.now(), doc, live }
        // Main sorts and filters by the same list the window draws from.
        setCritics(doc.sources)
        return doc
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export async function listAccolades(force = false): Promise<Accolade[]> {
  return (await loadDoc(force)).entries
}

/** Who the critics are and the shared studio list, from the same fetch as the
 *  picks. `sources: null` = use the built-in critics. */
export async function getPicksCatalog(): Promise<PicksCatalog> {
  const { sources, studioPeople, updatedAt } = await loadDoc()
  return { sources, studioPeople, updatedAt }
}

/** Save the studio list on the tagger so every Mac shares it. Throws when the
 *  tagger can't be reached. No tagger set up → nothing to share; returns false. */
export async function saveSharedStudioPeople(names: string[]): Promise<boolean> {
  const base = getTaggerUrl().replace(/\/$/, '')
  const key = getTaggerApiKey()
  if (!base || !key) return false
  const r = await fetch(`${base}/catalog/studio-people`, {
    method: 'POST',
    headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ names }),
    signal: AbortSignal.timeout(15_000)
  })
  if (!r.ok) throw new Error(`The tagger answered HTTP ${r.status}`)
  if (inflight) await inflight
  if (memo) memo = { ...memo, doc: { ...memo.doc, studioPeople: names } }
  return true
}

/** Put a friend's sticker on an album, or take it off. The tagger holds the
 *  list, so other Macs and the phones pick it up too. Throws when the tagger
 *  can't be reached: a pick that only lived here would quietly vanish. */
export async function setFriendPick(args: {
  source: FriendSource
  artist: string
  title: string
  on: boolean
}): Promise<Accolade[]> {
  if (!FRIEND_SOURCES.includes(args.source)) throw new Error('Unknown friend.')
  const base = getTaggerUrl().replace(/\/$/, '')
  const key = getTaggerApiKey()
  if (!base || !key) throw new Error('The tagger isn’t set up in Settings.')
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const entry: Accolade = {
    source: args.source,
    kind: 'friend-pick',
    artist: args.artist,
    title: args.title,
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  }
  const r = await fetch(`${base}/accolades${args.on ? '' : '/remove'}`, {
    method: 'POST',
    headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries: [entry] }),
    signal: AbortSignal.timeout(15_000)
  })
  if (!r.ok) throw new Error(`The tagger answered HTTP ${r.status}`)
  // A list fetch already in flight may predate the write; let it finish first.
  if (inflight) await inflight.catch(() => undefined)
  return listAccolades(true)
}

import Anthropic from '@anthropic-ai/sdk'
import type { Bio } from '../shared/plex.js'
import { JsonCache } from './mb-cache.js'
import { getAnthropicApiKey, getValue, setValue } from './store.js'

// Claude-written album write-ups, the last resort after Last.fm and Wikipedia
// come up empty (most small/indie records). Claude searches the web, writes a
// short factual piece from what it finds, and says NOTHING when it can't find
// enough to be sure — never a guess. Results (including "nothing found") are
// cached forever, so each record is paid for at most once.
//
// Cost guard: every call's usage is priced and added to writeupSpendUsd; past
// the cap the writer simply stops answering. Opus 5.5 is $4 / $20 per million
// tokens; web searches are $10 per 1,000. About 9 cents a record.
//
// Opus on purpose: Haiku stitched source sentences together, repeated itself
// and cut one off mid-title (compared side by side 2026-12-21).

export const WRITEUP_MODEL = 'claude-opus-5-5'
export const WRITEUP_SPEND_CAP_USD = 40
const INPUT_PER_TOKEN = 4 / 1_000_000
const OUTPUT_PER_TOKEN = 20 / 1_000_000
const PER_SEARCH = 0.01

const cache = new JsonCache<Bio>('album-writeups-v2')
const inFlight = new Map<string, Promise<Bio | null>>()

const SYSTEM = `You write the album notes in a serious record collector's music app: the short piece someone reads while the first track plays.

Search the web for the album. Then write one or two paragraphs, 70 to 150 words in all.

Lead with the most interesting true thing about this record: who these people are, how it came to be made, or what it actually sounds like. Name the instruments, samples, collaborators, places and songs your sources name. If a critic or the artist said something sharp, quote a few words and say who said it.

The page already shows the title, artist, year, cover and tracklist, so don't open with the release date or label; mention them only if there's a story in it. Say each thing once. Don't paste together sentences from the sources: understand them, then write it fresh in your own words. Skip press-release language and generic praise. If the sources are thin, write two good sentences and stop.

Plain prose only: no headings, lists, markdown, preamble or closing summary.

Only state facts your search results support, and never mention gaps in the sources or your searching. Use people's names rather than he or she unless a source makes it clear. Make sure the sources are about this exact album by this exact artist, not a same-named record or band. If you can't find enough to say anything worthwhile, reply with exactly NOTHING and nothing else.`

// Keyed by artist + title only (not the MBID): the same record is reached
// with and without a release-group id, and it must never be paid for twice.
export function writeupCacheKey(opts: { artist: string; title: string }): string {
  return `${opts.artist.trim().toLowerCase()}|${opts.title.trim().toLowerCase()}`
}

/** Plex joins collaborators with bare semicolons ("A;B"); search on "A & B". */
export function displayArtist(artist: string): string {
  return artist
    .split(';')
    .map((a) => a.trim())
    .filter(Boolean)
    .join(' & ')
}

export function priceUsage(usage: {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
  server_tool_use?: { web_search_requests?: number | null } | null
}): number {
  const input =
    usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0)
  const searches = usage.server_tool_use?.web_search_requests ?? 0
  return input * INPUT_PER_TOKEN + usage.output_tokens * OUTPUT_PER_TOKEN + searches * PER_SEARCH
}

/** The final answer text: text blocks after the last search result, joined.
 *  Earlier text ("Let me search…") is narration, not the write-up. */
export function extractWriteup(content: Anthropic.ContentBlock[]): { text: string; url: string | null } {
  let start = 0
  content.forEach((b, i) => {
    if (b.type === 'web_search_tool_result' || b.type === 'server_tool_use') start = i + 1
  })
  let text = ''
  let url: string | null = null
  for (const b of content.slice(start)) {
    if (b.type !== 'text') continue
    text += b.text
    for (const c of b.citations ?? []) {
      if (!url && c.type === 'web_search_result_location') url = c.url
    }
  }
  text = text
    .replace(/\*{1,2}([^*\n]+)\*{1,2}/g, '$1') // markdown emphasis
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (/^NOTHING\.?$/i.test(text)) text = ''
  return { text, url }
}

export function writeupSpend(): number {
  return getValue('writeupSpendUsd') ?? 0
}

export async function writeAlbumBio(opts: {
  releaseGroupMbid: string | null
  artist: string
  title: string
  year?: number | null
}): Promise<Bio | null> {
  const key = writeupCacheKey(opts)
  const hit = await cache.get(key)
  if (hit !== undefined) return hit

  const apiKey = getAnthropicApiKey()
  if (!apiKey) return null
  if (writeupSpend() >= WRITEUP_SPEND_CAP_USD) return null

  const running = inFlight.get(key)
  if (running) return running
  const job = (async (): Promise<Bio | null> => {
    const client = new Anthropic({ apiKey })
    const which = `"${opts.title}" by ${displayArtist(opts.artist)}${opts.year ? ` (${opts.year})` : ''}`
    let response: Anthropic.Message
    try {
      response = await client.messages.create({
        model: WRITEUP_MODEL,
        max_tokens: 6000,
        output_config: { effort: 'low' },
        system: SYSTEM,
        // The basic search tool on purpose: the newer one's code-execution
        // filtering read twice the tokens (tested 2026-12-20, on Haiku).
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        messages: [{ role: 'user', content: `Write up the album ${which}.` }]
      })
    } catch (err) {
      // Not cached: a network blip or a busy API shouldn't mark the record
      // as having nothing.
      console.warn('[album-writeup] request failed:', err instanceof Error ? err.message : err)
      return null
    }
    const cost = priceUsage(response.usage)
    setValue('writeupSpendUsd', Math.round((writeupSpend() + cost) * 10000) / 10000)

    // Only a finished piece is worth keeping forever.
    if (response.stop_reason !== 'end_turn') return null
    const { text, url } = extractWriteup(response.content)
    const bio: Bio | null = text ? { source: 'claude', text, url } : null
    await cache.set(key, bio)
    return bio
  })()
  inFlight.set(key, job)
  try {
    return await job
  } finally {
    inFlight.delete(key)
  }
}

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
// the cap the writer simply stops answering. Haiku 5.5 is $0.10 / $0.50 per
// million tokens; web searches are $10 per 1,000.

export const WRITEUP_MODEL = 'claude-haiku-5-5'
export const WRITEUP_SPEND_CAP_USD = 40
const INPUT_PER_TOKEN = 0.1 / 1_000_000
const OUTPUT_PER_TOKEN = 0.5 / 1_000_000
const PER_SEARCH = 0.01

const cache = new JsonCache<Bio>('album-writeups-v1')
const inFlight = new Map<string, Promise<Bio | null>>()

const SYSTEM = `You write short album write-ups for a record collector's music app.

Search the web for the album, then write 1 to 3 short paragraphs of plain prose: when and where it came out, on what label, who made it and with whom, how it sounds, and how it was received, as far as your sources say. Plain, warm, specific. No headings, no lists, no markdown, no preamble like "Here is", no closing summary.

Only state facts your search results support. Make sure the sources are about this exact album by this exact artist, not a same-named record or band. If you can't find enough reliable information to write at least a few solid sentences, reply with exactly NOTHING and nothing else.`

// Keyed by artist + title only (not the MBID): the same record is reached
// with and without a release-group id, and it must never be paid for twice.
export function writeupCacheKey(opts: { artist: string; title: string }): string {
  return `${opts.artist.trim().toLowerCase()}|${opts.title.trim().toLowerCase()}`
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
    const which = `"${opts.title}" by ${opts.artist}${opts.year ? ` (${opts.year})` : ''}`
    let response: Anthropic.Message
    try {
      response = await client.messages.create({
        model: WRITEUP_MODEL,
        max_tokens: 2000,
        output_config: { effort: 'low' },
        system: SYSTEM,
        // The basic search tool on purpose: the newer one's code-execution
        // filtering made Haiku end turns with no text at all (tested
        // 2026-12-20), and it read twice the tokens.
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }],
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

    if (response.stop_reason === 'refusal' || response.stop_reason === 'pause_turn') return null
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

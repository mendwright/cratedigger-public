import { describe, expect, it, vi } from 'vitest'

vi.mock('./store.js', () => ({ getAnthropicApiKey: vi.fn(() => ''), getValue: vi.fn(() => 0), setValue: vi.fn() }))
vi.mock('./mb-cache.js', () => ({
  JsonCache: class {
    async get(): Promise<undefined> {
      return undefined
    }
    async set(): Promise<void> {}
  }
}))

import { displayArtist, extractWriteup, priceUsage, writeupCacheKey } from './album-writeup.js'

describe('album write-ups', () => {
  it('prices tokens and searches', () => {
    const usd = priceUsage({
      input_tokens: 20_000,
      output_tokens: 500,
      server_tool_use: { web_search_requests: 2 }
    })
    expect(usd).toBeCloseTo(0.08 + 0.01 + 0.02, 6)
  })

  it('keeps only the text after the last search and the first cited url', () => {
    const content = [
      { type: 'text', text: 'Let me search for that.', citations: null },
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
      {
        type: 'text',
        text: 'Dear Darkness came out in 2007.',
        citations: [{ type: 'web_search_result_location', url: 'https://example.com/a', title: 'a', cited_text: '', encrypted_index: '' }]
      },
      { type: 'text', text: '\n\n\n\nIt was her *seventh* album.', citations: null }
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = extractWriteup(content as any)
    expect(out.text).toBe('Dear Darkness came out in 2007.\n\nIt was her seventh album.')
    expect(out.url).toBe('https://example.com/a')
  })

  it('turns Plex semicolon-joined artists into a readable credit', () => {
    expect(displayArtist('300SkullsAndCounting;Jenny Sparks')).toBe('300SkullsAndCounting & Jenny Sparks')
    expect(displayArtist('PJ Harvey')).toBe('PJ Harvey')
  })

  it('treats NOTHING as no write-up', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(extractWriteup([{ type: 'text', text: 'NOTHING', citations: null }] as any).text).toBe('')
  })

  it('keys by artist and title regardless of case', () => {
    expect(writeupCacheKey({ artist: 'PJ Harvey ', title: 'White Chalk' })).toBe(
      writeupCacheKey({ artist: 'pj harvey', title: 'white chalk' })
    )
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractArtistMbid, listMusicSections, listSharedMusicSections } from './library'

describe('extractArtistMbid', () => {
  const mbid = '893b6621-4877-4671-8a7c-b9971f723837'

  it('takes the untagged mbid:// GUID Plex writes on artist items', () => {
    // This is the shape on 1,700 of 1,880 library artists — the agent never
    // writes an `artist/` tag. Rejecting it emptied Release Radar entirely.
    expect(extractArtistMbid([{ id: 'plex://artist/5d07bbfd403c640290b95e0d' }, { id: `mbid://${mbid}` }])).toBe(mbid)
  })

  it('takes an explicitly tagged artist GUID', () => {
    expect(extractArtistMbid([{ id: `mbid://artist/${mbid}` }])).toBe(mbid)
  })

  it('ignores GUIDs explicitly tagged as a release or release-group', () => {
    expect(
      extractArtistMbid([{ id: `mbid://release/${mbid}` }, { id: `mbid://release-group/${mbid}` }])
    ).toBeNull()
    expect(extractArtistMbid([])).toBeNull()
  })
})

describe('music sections', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps a library hidden in Plex out of radio and lookups, but in the picker', async () => {
    const dir = (key: string, title: string, hidden: number, type = 'artist'): object => ({ key, title, type, hidden })
    const body = {
      MediaContainer: {
        Directory: [dir('1', 'Movies', 0, 'movie'), dir('3', 'Music', 0), dir('10', 'Someone else', 2), dir('9', 'Singles', 1)]
      }
    }
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body)))
    const ctx = { baseUrl: 'http://plex.test', accessToken: 't' } as unknown as Parameters<typeof listMusicSections>[0]
    expect((await listMusicSections(ctx)).map((s) => s.key)).toEqual(['3', '10', '9'])
    expect((await listSharedMusicSections(ctx)).map((s) => s.key)).toEqual(['3', '9'])
  })
})

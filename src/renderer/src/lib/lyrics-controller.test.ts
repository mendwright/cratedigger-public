import { describe, it, expect, vi } from 'vitest'
import type { AlbumDetail, LyricsResult } from '../../../shared/plex'
import { LyricsController, type LyricsDeps } from './lyrics-controller.svelte'

type PlexApi = Window['cratedigger']['plex']

const lyricsResult = { plainText: 'la la la' } as unknown as LyricsResult

function makePlex(getLyrics?: ReturnType<typeof vi.fn>) {
  return { getLyrics: getLyrics ?? vi.fn(async () => lyricsResult) }
}

function makeController(
  opts: {
    currentAlbum?: string
    nowPlaying?: () => string | null
    plex?: ReturnType<typeof makePlex>
  } = {}
) {
  const plex = opts.plex ?? makePlex()
  const deps: LyricsDeps = {
    currentAlbumRatingKey: () => opts.currentAlbum ?? 'album-1',
    nowPlayingTrackRatingKey: opts.nowPlaying,
    plex: plex as unknown as PlexApi
  }
  return { c: new LyricsController(deps), plex }
}

const toggleArgs = (rk: string) => ({
  trackRatingKey: rk,
  artist: 'Artist',
  title: 'Track',
  album: 'Album',
  durationMs: 1000
})

function detail(ratingKey: string, trackKeys: string[]): AlbumDetail {
  return {
    album: { ratingKey, artist: 'Artist', title: 'Album' },
    tracks: trackKeys.map((rk) => ({ ratingKey: rk, title: `T-${rk}`, duration: 1000 })),
    genres: [],
    guids: []
  } as unknown as AlbumDetail
}

describe('LyricsController — toggle', () => {
  it('opens a panel, fetches, and caches the result', async () => {
    const { c, plex } = makeController()
    await c.toggle(toggleArgs('t1'))
    expect(c.openByTrack.t1).toBe(true)
    expect(plex.getLyrics).toHaveBeenCalledOnce()
    expect(c.byTrack.t1).toEqual(lyricsResult)
  })

  it('a second toggle closes the panel but keeps the cache, no refetch', async () => {
    const { c, plex } = makeController()
    await c.toggle(toggleArgs('t1')) // open + fetch
    await c.toggle(toggleArgs('t1')) // close
    expect(c.openByTrack.t1).toBeUndefined()
    expect(c.byTrack.t1).toEqual(lyricsResult)
    expect(plex.getLyrics).toHaveBeenCalledOnce()
  })

  it('reopening a cached track does not refetch', async () => {
    const { c, plex } = makeController()
    await c.toggle(toggleArgs('t1')) // open + fetch
    await c.toggle(toggleArgs('t1')) // close
    await c.toggle(toggleArgs('t1')) // reopen
    expect(c.openByTrack.t1).toBe(true)
    expect(plex.getLyrics).toHaveBeenCalledOnce()
  })

  it('caches an error and leaves the panel open to show it', async () => {
    const plex = makePlex(vi.fn(async () => {
      throw new Error('lyrics service down')
    }))
    const { c } = makeController({ plex })
    await c.toggle(toggleArgs('t1'))
    expect(c.byTrack.t1).toBe('error')
    expect(c.openByTrack.t1).toBe(true)
  })
})

describe('LyricsController — retry after an error', () => {
  it('reopening a track that errored fetches again', async () => {
    const getLyrics = vi
      .fn()
      .mockRejectedValueOnce(new Error('lyrics services unreachable'))
      .mockResolvedValue(lyricsResult)
    const { c } = makeController({ plex: makePlex(getLyrics) })
    await c.toggle(toggleArgs('t1')) // open, fails
    expect(c.byTrack.t1).toBe('error')
    await c.toggle(toggleArgs('t1')) // close
    await c.toggle(toggleArgs('t1')) // reopen, retries
    expect(getLyrics).toHaveBeenCalledTimes(2)
    expect(c.byTrack.t1).toEqual(lyricsResult)
  })

  it('a later album prefetch retries errored tracks but not confirmed misses', async () => {
    const { c, plex } = makeController()
    c.byTrack = { a: 'error', b: null }
    await c.prefetchAlbum(detail('album-1', ['a', 'b']))
    expect(plex.getLyrics).toHaveBeenCalledTimes(1)
    expect(c.byTrack.a).toEqual(lyricsResult)
    expect(c.byTrack.b).toBeNull()
  })
})

describe('LyricsController — closeAll', () => {
  it('clears open panels but leaves the fetch cache intact', async () => {
    const { c } = makeController()
    await c.toggle(toggleArgs('t1'))
    await c.toggle(toggleArgs('t2'))
    c.closeAll()
    expect(c.openByTrack).toEqual({})
    expect(c.byTrack.t1).toEqual(lyricsResult)
    expect(c.byTrack.t2).toEqual(lyricsResult)
  })
})

describe('LyricsController — prefetchAlbum', () => {
  it('fetches every uncached track', async () => {
    const { c, plex } = makeController()
    await c.prefetchAlbum(detail('album-1', ['a', 'b', 'c']))
    expect(plex.getLyrics).toHaveBeenCalledTimes(3)
    expect(c.byTrack.a).toEqual(lyricsResult)
    expect(c.byTrack.c).toEqual(lyricsResult)
  })

  it('skips tracks already in the cache', async () => {
    const { c, plex } = makeController()
    c.byTrack = { a: lyricsResult }
    await c.prefetchAlbum(detail('album-1', ['a', 'b']))
    expect(plex.getLyrics).toHaveBeenCalledTimes(1) // only 'b'
  })

  it('stops pulling new tracks once the open album changes mid-flight', async () => {
    // The worker pool re-checks the open album before grabbing each track, so a
    // mid-flight navigation halts the queue. Let the first wave of workers
    // proceed (guard returns 'album-1'), then flip to 'other' so the remaining
    // tracks are never fetched.
    let calls = 0
    const currentAlbumRatingKey = vi.fn(() => (++calls <= 4 ? 'album-1' : 'other'))
    const plex = makePlex()
    const c = new LyricsController({
      currentAlbumRatingKey,
      plex: plex as unknown as PlexApi
    })
    const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    await c.prefetchAlbum(detail('album-1', keys))
    expect(plex.getLyrics.mock.calls.length).toBeLessThan(keys.length)
    expect(c.byTrack.h).toBeUndefined()
  })

  it('pulls the currently playing track to the front of the queue', async () => {
    const { c, plex } = makeController({ nowPlaying: () => 'g' })
    await c.prefetchAlbum(detail('album-1', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']))
    expect(plex.getLyrics.mock.calls[0][0].title).toBe('T-g')
    expect(plex.getLyrics).toHaveBeenCalledTimes(8) // everything still fetched
  })

  it('does not reorder when the playing track is already cached or off-album', async () => {
    const cached = makeController({ nowPlaying: () => 'c' })
    cached.c.byTrack = { c: lyricsResult }
    await cached.c.prefetchAlbum(detail('album-1', ['a', 'b', 'c']))
    expect(cached.plex.getLyrics.mock.calls[0][0].title).toBe('T-a')

    const offAlbum = makeController({ nowPlaying: () => 'not-here' })
    await offAlbum.c.prefetchAlbum(detail('album-1', ['a', 'b']))
    expect(offAlbum.plex.getLyrics.mock.calls[0][0].title).toBe('T-a')
    expect(offAlbum.plex.getLyrics).toHaveBeenCalledTimes(2)
  })

  it('keeps going after navigating away while the album is still playing', async () => {
    const plex = makePlex()
    const c = new LyricsController({
      currentAlbumRatingKey: () => 'some-other-album',
      nowPlayingAlbumRatingKey: () => 'album-1',
      plex: plex as unknown as PlexApi
    })
    await c.prefetchAlbum(detail('album-1', ['a', 'b', 'c', 'd', 'e', 'f']))
    expect(plex.getLyrics).toHaveBeenCalledTimes(6)
  })

  it('does not start a second pool for an album already prefetching', async () => {
    const { c, plex } = makeController()
    const d = detail('album-1', ['a', 'b', 'c', 'd', 'e', 'f'])
    await Promise.all([c.prefetchAlbum(d), c.prefetchAlbum(d)])
    expect(plex.getLyrics).toHaveBeenCalledTimes(6)
  })
})

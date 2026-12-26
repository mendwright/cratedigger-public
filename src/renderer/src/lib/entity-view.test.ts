import { describe, it, expect } from 'vitest'
import type { PlexAlbum } from '../../../shared/plex'
import type { LabelReleaseGroup, MbArtistReleaseGroup } from '../../../shared/plex'
import {
  roleRank,
  ROLE_RANK,
  groupAppearances,
  compareAlbums,
  filterDeepCuts,
  labelMissingFromLibrary,
  missingFromLibrary,
  studioMissingFromLibrary,
  TWO_YEARS_SECS,
  type AppearanceRow,
  type CreditedAlbumEntry
} from './entity-view'

function album(opts: {
  ratingKey: string
  title?: string
  year?: number | null
  viewCount?: number | null
  lastViewedAt?: number | null
}): PlexAlbum {
  return {
    ratingKey: opts.ratingKey,
    title: opts.title ?? opts.ratingKey,
    artist: 'Artist',
    year: opts.year ?? null,
    viewCount: opts.viewCount ?? null,
    lastViewedAt: opts.lastViewedAt ?? null,
    guids: []
  } as unknown as PlexAlbum
}

describe('roleRank', () => {
  it('ranks by substring match against ROLE_RANK order', () => {
    expect(roleRank('Lead Vocals')).toBe(0)
    expect(roleRank('guitar')).toBeLessThan(roleRank('producer'))
  })

  it('unknown roles sort after every known one', () => {
    expect(roleRank('kazoo')).toBe(ROLE_RANK.length)
  })
})

describe('groupAppearances', () => {
  const a1 = album({ ratingKey: 'a1', year: 1972 })
  const a2 = album({ ratingKey: 'a2', year: 1969 })

  it('returns [] for null input', () => {
    expect(groupAppearances(null)).toEqual([])
  })

  it('groups by role::instrument, labels by instrument when present', () => {
    const rows: AppearanceRow[] = [
      { album: a1, roles: [{ role: 'instrument', instrument: 'guitar' }] },
      { album: a2, roles: [{ role: 'instrument', instrument: 'guitar' }] },
      { album: a1, roles: [{ role: 'producer', instrument: null }] }
    ]
    const groups = groupAppearances(rows)
    expect(groups.map((g) => g.label)).toEqual(['guitar', 'producer'])
    // year-sorted within the group: 1969 before 1972
    expect(groups[0].albums.map((a) => a.ratingKey)).toEqual(['a2', 'a1'])
  })

  it('dedupes the same album appearing twice in one group', () => {
    const rows: AppearanceRow[] = [
      { album: a1, roles: [{ role: 'vocals', instrument: null }] },
      { album: a1, roles: [{ role: 'vocals', instrument: null }] }
    ]
    const groups = groupAppearances(rows)
    expect(groups).toHaveLength(1)
    expect(groups[0].albums).toHaveLength(1)
  })

  it('orders groups by role rank, then label', () => {
    const rows: AppearanceRow[] = [
      { album: a1, roles: [{ role: 'producer', instrument: null }] },
      { album: a1, roles: [{ role: 'instrument', instrument: 'bass' }] },
      { album: a1, roles: [{ role: 'instrument', instrument: 'kazoo' }] }
    ]
    const labels = groupAppearances(rows).map((g) => g.label)
    expect(labels).toEqual(['bass', 'producer', 'kazoo'])
  })
})

describe('compareAlbums', () => {
  it('most-played: viewCount desc, lastViewedAt desc, then year asc', () => {
    const heavy = album({ ratingKey: 'h', viewCount: 30 })
    const light = album({ ratingKey: 'l', viewCount: 2 })
    expect(compareAlbums(heavy, light, 'most-played')).toBeLessThan(0)

    const recent = album({ ratingKey: 'r', viewCount: 5, lastViewedAt: 2000 })
    const stale = album({ ratingKey: 's', viewCount: 5, lastViewedAt: 1000 })
    expect(compareAlbums(recent, stale, 'most-played')).toBeLessThan(0)
  })

  it('release: year asc with missing years last, title tiebreak', () => {
    const early = album({ ratingKey: 'e', year: 1969 })
    const late = album({ ratingKey: 'l', year: 1980 })
    const unknown = album({ ratingKey: 'u', year: null })
    expect(compareAlbums(early, late, 'release')).toBeLessThan(0)
    expect(compareAlbums(unknown, late, 'release')).toBeGreaterThan(0)
    const a = album({ ratingKey: 'a', title: 'Abbey', year: 1969 })
    const b = album({ ratingKey: 'b', title: 'Let It', year: 1969 })
    expect(compareAlbums(a, b, 'release')).toBeLessThan(0)
  })

  it('release mode ignores play counts entirely', () => {
    const playedLate = album({ ratingKey: 'p', year: 1980, viewCount: 100 })
    const unplayedEarly = album({ ratingKey: 'u', year: 1969, viewCount: 0 })
    expect(compareAlbums(unplayedEarly, playedLate, 'release')).toBeLessThan(0)
  })
})

describe('filterDeepCuts', () => {
  const NOW = 1_800_000_000

  function entry(opts: Parameters<typeof album>[0]): CreditedAlbumEntry {
    return { album: album(opts), roles: ['guitar'] }
  }

  it('keeps never-played albums', () => {
    const cuts = filterDeepCuts([entry({ ratingKey: 'never', viewCount: 0 })], NOW)
    expect(cuts.map((e) => e.album.ratingKey)).toEqual(['never'])
  })

  it('keeps albums last played over two years ago, drops recent ones', () => {
    const old = entry({ ratingKey: 'old', viewCount: 3, lastViewedAt: NOW - TWO_YEARS_SECS - 1 })
    const recent = entry({ ratingKey: 'recent', viewCount: 3, lastViewedAt: NOW - 1000 })
    const cuts = filterDeepCuts([old, recent], NOW)
    expect(cuts.map((e) => e.album.ratingKey)).toEqual(['old'])
  })

  it('drops played albums with no lastViewedAt (can\'t prove staleness)', () => {
    const cuts = filterDeepCuts([entry({ ratingKey: 'x', viewCount: 3, lastViewedAt: null })], NOW)
    expect(cuts).toEqual([])
  })

  it('year-sorts and caps at 6', () => {
    const entries = [1979, 1971, 1975, 1969, 1981, 1973, 1977].map((y) =>
      entry({ ratingKey: `y${y}`, year: y, viewCount: 0 })
    )
    const cuts = filterDeepCuts(entries, NOW)
    expect(cuts).toHaveLength(6)
    expect(cuts.map((e) => e.album.year)).toEqual([1969, 1971, 1973, 1975, 1977, 1979])
  })
})

function rg(opts: {
  mbid: string
  title: string
  date?: string | null
  primaryType?: string | null
  secondaryTypes?: string[]
}): MbArtistReleaseGroup {
  return {
    mbid: opts.mbid,
    title: opts.title,
    firstReleaseDate: opts.date ?? null,
    primaryType: opts.primaryType ?? 'Album',
    secondaryTypes: opts.secondaryTypes ?? [],
    disambiguation: null
  }
}

function libAlbum(opts: {
  ratingKey: string
  title: string
  artist?: string
  year?: number | null
  guids?: string[]
}): PlexAlbum {
  return {
    ratingKey: opts.ratingKey,
    title: opts.title,
    artist: opts.artist ?? 'Sluice',
    year: opts.year ?? null,
    guids: opts.guids ?? []
  } as unknown as PlexAlbum
}

describe('missingFromLibrary', () => {
  it('returns MB albums/EPs the library lacks, chronological', () => {
    const groups = [
      rg({ mbid: 'g1', title: 'Radial Gate', date: '2023-04-01' }),
      rg({ mbid: 'g2', title: 'Companion', date: '2026-01-01' }),
      rg({ mbid: 'g3', title: 'Fifteen', date: '2019-06-01' })
    ]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Companion', year: 2026 })]
    const out = missingFromLibrary(groups, ['Sluice'], lib)
    expect(out.map((m) => m.title)).toEqual(['Fifteen', 'Radial Gate'])
  })

  it('matches by MBID even when titles diverge', () => {
    const uuid = 'a1b2c3d4-e5f6-4789-8abc-def012345678'
    const groups = [rg({ mbid: uuid, title: 'Radial Gate (Deluxe Whatever)' })]
    const lib = [
      libAlbum({
        ratingKey: 'a1',
        title: 'Totally Renamed',
        guids: [`mbid://release-group/${uuid}`]
      })
    ]
    expect(missingFromLibrary(groups, ['Sluice'], lib)).toEqual([])
  })

  it('accepts any of the candidate artist names', () => {
    const groups = [rg({ mbid: 'g1', title: 'Winter Journal' })]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Winter Journal', artist: 'J. Morris' })]
    expect(missingFromLibrary(groups, ['Sluice'], lib)).toHaveLength(1)
    expect(missingFromLibrary(groups, ['Sluice', 'J. Morris'], lib)).toEqual([])
  })

  it('drops singles, live/compilation shapes, and duplicate titles', () => {
    const groups = [
      rg({ mbid: 'g1', title: 'Hit Song', primaryType: 'Single' }),
      rg({ mbid: 'g2', title: 'Live at the Cradle', secondaryTypes: ['Live'] }),
      rg({ mbid: 'g3', title: 'Best Of', secondaryTypes: ['Compilation'] }),
      rg({ mbid: 'g4', title: 'Real Album', date: '2020' }),
      rg({ mbid: 'g5', title: 'Real Album', date: '2020-02-01' }),
      rg({ mbid: 'g6', title: 'Little One', primaryType: 'EP', date: '2021' })
    ]
    const out = missingFromLibrary(groups, ['Sluice'], [])
    expect(out.map((m) => m.mbid)).toEqual(['g4', 'g6'])
    expect(out[1].primaryType).toBe('EP')
  })
})

function labelRg(opts: {
  rgMbid: string
  title: string
  artist: string
  date?: string | null
  primaryType?: string | null
  secondaryTypes?: string[]
}): LabelReleaseGroup {
  return {
    rgMbid: opts.rgMbid,
    title: opts.title,
    artist: opts.artist,
    firstReleaseDate: opts.date ?? null,
    primaryType: opts.primaryType ?? 'Album',
    secondaryTypes: opts.secondaryTypes ?? []
  }
}

describe('labelMissingFromLibrary', () => {
  it('diffs the label catalog per release-group artist, chronological', () => {
    const groups = [
      labelRg({ rgMbid: 'g1', title: 'Young Team', artist: 'Mogwai', date: '1997-10-21' }),
      labelRg({ rgMbid: 'g2', title: 'Philophobia', artist: 'Arab Strap', date: '1998-04-06' }),
      labelRg({ rgMbid: 'g3', title: 'Peloton', artist: 'The Delgados', date: '1998-06-01' })
    ]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Young Team', artist: 'Mogwai' })]
    const out = labelMissingFromLibrary(groups, lib)
    // Both 1998 → title tiebreak puts Peloton first.
    expect(out.map((m) => m.title)).toEqual(['Peloton', 'Philophobia'])
    expect(out[1].artist).toBe('Arab Strap')
  })

  it('a same-titled album by a different artist does not count as owned', () => {
    const groups = [labelRg({ rgMbid: 'g1', title: 'Dusk', artist: 'The Sea and Cake' })]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Dusk', artist: 'Badly Drawn Boy' })]
    expect(labelMissingFromLibrary(groups, lib)).toHaveLength(1)
  })

  it('drops singles and reissue shapes, and dedupes artist+title', () => {
    const groups = [
      labelRg({ rgMbid: 'g1', title: 'Hit', artist: 'Mogwai', primaryType: 'Single' }),
      labelRg({ rgMbid: 'g2', title: 'Best Of', artist: 'Mogwai', secondaryTypes: ['Compilation'] }),
      labelRg({ rgMbid: 'g3', title: 'Young Team', artist: 'Mogwai', date: '1997' }),
      labelRg({ rgMbid: 'g4', title: 'Young Team', artist: 'Mogwai', date: '1997-10-21' })
    ]
    expect(labelMissingFromLibrary(groups, []).map((m) => m.mbid)).toEqual(['g3'])
  })
})

describe('studioMissingFromLibrary', () => {
  const REL = '3f2a9c1e-6c0b-4b5e-9d55-0a1b2c3d4e5f'

  it('counts a record as owned when any edition of it is in the library', () => {
    const groups = [
      { ...labelRg({ rgMbid: 'g1', title: 'Liquid Swords', artist: 'Genius/GZA', date: '1995' }), releaseMbids: ['other', REL] },
      { ...labelRg({ rgMbid: 'g2', title: 'Ironman', artist: 'Ghostface Killah', date: '1996' }), releaseMbids: ['x'] }
    ]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Liquid Swords', artist: 'GZA/Genius', guids: [`mbid://${REL}`] })]
    expect(studioMissingFromLibrary(groups, lib).map((m) => m.title)).toEqual(['Ironman'])
  })

  it('still matches on artist and title, and reads oldest first', () => {
    const groups = [
      { ...labelRg({ rgMbid: 'g1', title: 'In Utero', artist: 'Nirvana', date: '1993' }), releaseMbids: [] },
      { ...labelRg({ rgMbid: 'g2', title: 'Surfer Rosa', artist: 'Pixies', date: '1988' }), releaseMbids: [] },
      { ...labelRg({ rgMbid: 'g3', title: 'Pod', artist: 'The Breeders', date: '1990' }), releaseMbids: [] }
    ]
    const lib = [libAlbum({ ratingKey: 'a1', title: 'Pod', artist: 'The Breeders' })]
    expect(studioMissingFromLibrary(groups, lib).map((m) => m.title)).toEqual(['Surfer Rosa', 'In Utero'])
  })
})

import { describe, expect, it } from 'vitest'
import {
  AccoladeIndex,
  DEFAULT_CRITICS,
  accoladeLabel,
  compareBestOf,
  criticSources,
  criticsSwitchedOn,
  latestBestOf,
  picksOnShelf,
  picksShelfName,
  picksShelves,
  setCritics,
  shelfPickDate,
  sortByPickDate,
  stickerText,
  type Accolade
} from './accolades'
import { FRIEND_NAMES } from './friend'

const pick = (over: Partial<Accolade>): Accolade => ({
  source: 'pitchfork',
  kind: 'best-new',
  artist: 'Gilla Band',
  title: 'Pugnello',
  date: '2026-09-25',
  ...over
})

describe('AccoladeIndex', () => {
  it('matches across case, punctuation, and edition parentheticals', () => {
    const idx = new AccoladeIndex([
      pick({ artist: 'Aphex Twin', title: 'Drukqs (25th Anniversary Edition)', kind: 'best-new-reissue' })
    ])
    expect(idx.lookup('aphex twin', 'Drukqs')).toHaveLength(1)
    expect(idx.lookup('Aphex Twin', 'drukqs [Deluxe]')).toHaveLength(1)
    expect(idx.lookup('Aphex Twin', 'Syro')).toHaveLength(0)
  })

  it('ranks Sacher over Stereogum over Pitchfork', () => {
    const idx = new AccoladeIndex([
      pick({}),
      pick({ source: 'stereogum', kind: 'aotw' }),
      pick({ source: 'sacher', kind: 'great' })
    ])
    expect(idx.lookup('Gilla Band', 'Pugnello').map((a) => a.source)).toEqual([
      'sacher',
      'stereogum',
      'pitchfork'
    ])
  })

  it('drops disabled sources', () => {
    const idx = new AccoladeIndex([pick({}), pick({ source: 'sacher', kind: 'great' })], ['sacher'])
    expect(idx.lookup('Gilla Band', 'Pugnello').map((a) => a.source)).toEqual(['sacher'])
  })

  it('ignores a leading "The" and a trailing EP', () => {
    const idx = new AccoladeIndex([pick({ artist: 'The Drin', title: 'Elephant EP' })])
    expect(idx.lookup('Drin', 'Elephant')).toHaveLength(1)
  })

  it('indexes both sides of a split', () => {
    const idx = new AccoladeIndex([pick({ artist: '300SkullsAndCounting / Jenny Sparks', title: 'THIS IS SPA TOWN!' })])
    expect(idx.lookup('Jenny Sparks', 'This Is Spa Town')).toHaveLength(1)
    expect(idx.lookup('300SkullsAndCounting', 'This Is Spa Town')).toHaveLength(1)
  })

  it('keeps punctuation-only artists matchable', () => {
    const idx = new AccoladeIndex([pick({ artist: '@', title: 'Autosmile' })])
    expect(idx.lookup('@', 'Autosmile')).toHaveLength(1)
    expect(idx.lookup('Other', 'Autosmile')).toHaveLength(0)
  })
})

describe('labels', () => {
  it('names each kind', () => {
    expect(stickerText(pick({}))).toBe('BNM')
    expect(accoladeLabel(pick({ score: 8.8 }))).toBe('Pitchfork Best New Music · 8.8')
    expect(stickerText(pick({ source: 'stereogum', kind: 'aotw' }))).toBe('AOTW')
    const ye = pick({ source: 'sacher', kind: 'year-end', date: '2017-12-31', rank: 4 })
    expect(stickerText(ye)).toBe('#4')
    expect(accoladeLabel(ye)).toBe('Sacher era BV best of 2017 · #4')
  })
})

describe('critics shelves', () => {
  const picks = [
    pick({ source: 'sacher', kind: 'great', date: '2026-10-30' }),
    pick({ source: 'pitchfork', kind: 'best-new', date: '2013-06-11' }),
    pick({ source: 'pitchfork', kind: 'best-new-reissue', date: '2023-02-01' })
  ]

  it('filters picks to a shelf', () => {
    expect(picksOnShelf(picks, 'all')).toHaveLength(3)
    expect(picksOnShelf(picks, 'pitchfork')).toHaveLength(2)
    expect(picksOnShelf(picks, 'stereogum')).toHaveLength(0)
  })

  it('dates a shelf by its newest pick, not the trust-ranked first one', () => {
    expect(shelfPickDate(picks, 'pitchfork')).toBe('2023-02-01')
    expect(shelfPickDate(picks, 'all')).toBe('2026-10-30')
    expect(shelfPickDate([pick({ date: '' })], 'all')).toBe('')
  })

  it('sorts newest first, undated last, stable on ties', () => {
    const rows = [
      { id: 'a', d: '2020-01-01' },
      { id: 'b', d: '' },
      { id: 'c', d: '2024-05-05' },
      { id: 'd', d: '2020-01-01' }
    ]
    expect(sortByPickDate(rows, (r) => r.d).map((r) => r.id)).toEqual(['c', 'a', 'd', 'b'])
  })

  it('names shelves', () => {
    expect(picksShelves().map(picksShelfName)).toEqual(['All picks', FRIEND_NAMES.friend, FRIEND_NAMES.friend2, 'Andrew Sacher', 'Mike Conklin', 'Stereogum', 'Pitchfork', 'Anthony Fantano'])
    expect(picksShelfName('best-2026')).toBe('Best of 2026')
  })
})

describe('friend picks', () => {
  const friend = pick({ source: 'friend', kind: 'friend-pick', artist: 'matt proxy', title: 'trojan horse' })

  it('outranks every critic on the cover', () => {
    const idx = new AccoladeIndex([
      pick({ source: 'sacher', kind: 'great', artist: 'matt proxy', title: 'trojan horse' }),
      friend
    ])
    expect(idx.lookup('Matt Proxy', 'Trojan Horse').map((a) => a.source)).toEqual(['friend', 'sacher'])
  })

  it('lets two friends pick the same record', () => {
    const second = pick({ ...friend, source: 'friend2' })
    const idx = new AccoladeIndex([second, friend])
    expect(idx.lookup('matt proxy', 'trojan horse').map(stickerText)).toEqual([
      FRIEND_NAMES.friend.toUpperCase(),
      FRIEND_NAMES.friend2.toUpperCase()
    ])
  })

  it('is labelled with the name and is not one of the switchable critics', () => {
    expect(stickerText(friend)).toBe(FRIEND_NAMES.friend.toUpperCase())
    expect(accoladeLabel(friend)).toBe(`${FRIEND_NAMES.friend} pick`)
    expect(criticSources()).toEqual(['sacher', 'conklin', 'stereogum', 'pitchfork', 'fantano'])
  })
})

describe('year-end lists', () => {
  const ye = (source: Accolade['source'], rank?: number, year = 2026): Accolade =>
    pick({ source, kind: 'year-end', date: `${year}-12-31`, rank })

  it('credits each list to its critic', () => {
    expect(accoladeLabel(ye('fantano', 1))).toBe('Anthony Fantano best of 2026 · #1')
    expect(accoladeLabel(ye('conklin'))).toBe('Mike Conklin best of 2026')
    expect(accoladeLabel(ye('sacher', 7))).toBe('Andrew Sacher best of 2026 · #7')
    expect(stickerText(ye('conklin'))).toBe('BEST OF')
  })

  it('puts only that year on the best-of shelf', () => {
    const picks = [ye('fantano', 3), ye('pitchfork', 9, 2025), pick({ date: '2026-09-25' })]
    expect(picksOnShelf(picks, 'best-2026')).toEqual([picks[0]])
    expect(latestBestOf(picks)).toBe('best-2026')
    expect(latestBestOf([pick({})])).toBeNull()
  })

  it('orders by how many critics agree, then by best place', () => {
    const three = [ye('sacher', 40), ye('pitchfork', 30), ye('fantano', 20)]
    const one = [ye('stereogum', 1)]
    const oneLower = [ye('stereogum', 2)]
    const unranked = [ye('conklin')]
    expect([unranked, oneLower, one, three].sort(compareBestOf)).toEqual([three, one, oneLower, unranked])
  })

  it('reads a $ in a name as an s', () => {
    const idx = new AccoladeIndex([pick({ artist: 'Slayyyter', title: 'Worst Girl in America' })])
    expect(idx.lookup('Slayyyter', 'WOR$T GIRL IN AMERICA')).toHaveLength(1)
  })

  it('starts critics added after the switches were saved as on', () => {
    const known: Accolade['source'][] = ['sacher', 'stereogum', 'pitchfork']
    expect(criticsSwitchedOn(['sacher'], known)).toEqual(['sacher', 'conklin', 'fantano'])
    expect(criticsSwitchedOn(['sacher'], criticSources())).toEqual(['sacher'])
  })
})

describe('critics from the tagger', () => {
  const emilie = { id: 'hanskamp', name: 'Emilie Hanskamp', short: 'EMILIE', paper: '#ff8800' }
  const song: Accolade = {
    source: 'hanskamp',
    kind: 'song',
    artist: 'PISS',
    title: 'you made me / skin on linen',
    date: '2026-12-26',
    note: 'i wanted to be a singer'
  }

  it('adds one with no code change, and drops one that was removed', () => {
    try {
      // Not listed yet: its picks are ignored.
      expect(new AccoladeIndex([song]).lookup('Piss', 'You Made Me / Skin on Linen')).toEqual([])
      setCritics([...DEFAULT_CRITICS.filter((c) => c.id !== 'fantano'), emilie])
      expect(criticSources()).toEqual(['sacher', 'conklin', 'stereogum', 'pitchfork', 'hanskamp'])
      expect(picksShelves().map(picksShelfName).at(-1)).toBe('Emilie Hanskamp')
      expect(new AccoladeIndex([song]).lookup('Piss', 'You Made Me / Skin on Linen')).toEqual([song])
      expect(stickerText(song)).toBe('EMILIE')
      expect(accoladeLabel(song)).toBe('Emilie Hanskamp song pick · “i wanted to be a singer”')
      expect(accoladeLabel({ ...song, kind: 'pick' })).toBe('Emilie Hanskamp pick')
      // A new critic starts switched on; the removed one is gone either way.
      expect(criticsSwitchedOn(['sacher', 'fantano'], ['sacher', 'conklin', 'stereogum', 'pitchfork', 'fantano'])).toEqual(['sacher', 'hanskamp'])
      // Friends can't be re-declared as critics, and trust order follows the list.
      setCritics([emilie, { id: 'friend', name: 'x', short: 'X' }, ...DEFAULT_CRITICS])
      expect(criticSources()[0]).toBe('hanskamp')
      expect(criticSources()).not.toContain('friend')
      const bnm: Accolade = { source: 'pitchfork', kind: 'best-new', artist: 'PISS', title: song.title, date: '2026-01-01' }
      expect(new AccoladeIndex([bnm, song]).lookup('PISS', song.title).map((a) => a.source)).toEqual(['hanskamp', 'pitchfork'])
    } finally {
      setCritics(null)
    }
    expect(criticSources()).toEqual(DEFAULT_CRITICS.map((c) => c.id))
  })
})

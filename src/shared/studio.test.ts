import { describe, expect, it } from 'vitest'
import {
  addExtraStudioCredits,
  cleanStudioPeople,
  foldStudioCredits,
  isBoardRelation,
  personNameKey,
  studioHow,
  studioLabel,
  type StudioCreditRow,
  type StudioPerson
} from './studio'

describe('studioHow', () => {
  it('ranks recorded over produced over mixed', () => {
    expect(studioHow([{ role: 'mix' }, { role: 'producer' }])).toBe('produced')
    expect(studioHow([{ role: 'producer' }, { role: 'recording' }])).toBe('recorded')
    expect(studioHow([{ role: 'engineer' }])).toBe('recorded')
    expect(studioHow([{ role: 'mix' }])).toBe('mixed')
  })

  it('ignores non-board credits', () => {
    expect(studioHow([{ role: 'member' }, { role: 'writer' }, { role: 'instrument' }])).toBeNull()
  })
})

describe('names', () => {
  it('folds case and accents', () => {
    expect(personNameKey('Rudy van Gelder')).toBe(personNameKey('Rudy Van Gelder'))
    expect(personNameKey('Björk')).toBe('bjork')
  })

  it('cleans a typed list', () => {
    expect(cleanStudioPeople([' Steve Albini ', '', 'steve albini', 'Conny Plank'])).toEqual([
      'Steve Albini',
      'Conny Plank'
    ])
  })

  it('labels', () => {
    expect(studioLabel('recorded', 'Steve Albini')).toBe('Recorded by Steve Albini')
  })
})

describe('addExtraStudioCredits', () => {
  const people: StudioPerson[] = [
    { name: 'Charlie Sexton', mbid: null, albums: {} },
    { name: 'Steve Albini', mbid: 'mb-albini', albums: { '10': 'mixed', '11': 'recorded' } }
  ]
  const extra = {
    '1': { produced: ['Tom Tucker', 'charlie sexton'] },
    '2': { produced: ['Charlie Sexton'], recorded: ['Jared Tuten'] },
    '10': { produced: ['Steve Albini'] },
    '11': { mixed: ['Steve Albini'] },
    '12': { recorded: ['Steve Albini'], produced: ['Steve Albini'] }
  }

  it('gives a person with no MusicBrainz board credits their albums', () => {
    const [sexton] = addExtraStudioCredits(people, extra)
    expect(sexton.albums).toEqual({ '1': 'produced', '2': 'produced' })
  })

  it('keeps the stronger job when both sources name the album', () => {
    const [, albini] = addExtraStudioCredits(people, extra)
    expect(albini.albums).toEqual({ '10': 'produced', '11': 'recorded', '12': 'recorded' })
    expect(albini.mbid).toBe('mb-albini')
  })

  it('leaves the input alone and ignores people nobody asked for', () => {
    addExtraStudioCredits(people, extra)
    expect(people[0].albums).toEqual({})
    expect(addExtraStudioCredits(people, {})).toEqual(people)
  })
})

describe('isBoardRelation', () => {
  it('takes producing, recording and mixing', () => {
    expect(isBoardRelation('producer')).toBe(true)
    expect(isBoardRelation('Engineer')).toBe(true)
    expect(isBoardRelation('mix', ['co'])).toBe(true)
  })

  it('leaves out playing on it and the hangers-on credits', () => {
    expect(isBoardRelation('instrument', ['guitar'])).toBe(false)
    expect(isBoardRelation('producer', ['executive'])).toBe(false)
    expect(isBoardRelation('engineer', ['assistant'])).toBe(false)
    expect(isBoardRelation('producer', ['additional'])).toBe(false)
  })
})

describe('foldStudioCredits', () => {
  const row = (over: Partial<StudioCreditRow>): StudioCreditRow => ({
    rgMbid: 'rg-1',
    title: 'Surfer Rosa',
    artist: 'Pixies',
    date: '1988-03-21',
    primaryType: 'Album',
    secondaryTypes: [],
    trackCount: 13,
    recordingMbid: null,
    releaseMbid: null,
    ...over
  })

  it('keeps a record credited on the release itself, once', () => {
    const out = foldStudioCredits([row({}), row({ date: '2007-01-01' })])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ rgMbid: 'rg-1', artist: 'Pixies', firstReleaseDate: '1988-03-21' })
  })

  it('keeps a record when half its tracks carry the credit', () => {
    const rows = ['a', 'b', 'c'].map((r) => row({ recordingMbid: r, trackCount: 6 }))
    expect(foldStudioCredits(rows)).toHaveLength(1)
  })

  it('measures against the shortest edition, not the deluxe one', () => {
    const rows = ['a', 'b', 'c', 'd'].map((r) => row({ recordingMbid: r, trackCount: 30 }))
    expect(foldStudioCredits(rows)).toHaveLength(0)
    expect(foldStudioCredits([...rows, row({ recordingMbid: 'a', trackCount: 8 })])).toHaveLength(1)
  })

  it('drops a one-track guest spot and counts each track once', () => {
    const rows = [row({ recordingMbid: 'a' }), row({ recordingMbid: 'a' }), row({ recordingMbid: 'a' })]
    expect(foldStudioCredits(rows)).toHaveLength(0)
  })

  it('keeps five credited tracks when the track count is unknown', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((r) => row({ recordingMbid: r, trackCount: null }))
    expect(foldStudioCredits(rows)).toHaveLength(1)
  })

  it('remembers the editions it saw, each once', () => {
    const [g] = foldStudioCredits([
      row({ releaseMbid: 'rel-us' }),
      row({ releaseMbid: 'rel-uk' }),
      row({ releaseMbid: 'rel-us' })
    ])
    expect(g.releaseMbids).toEqual(['rel-us', 'rel-uk'])
  })

  it('fills in what the first sighting lacked', () => {
    const [g] = foldStudioCredits([
      row({ artist: '', date: null, secondaryTypes: [] }),
      row({ artist: 'Pixies', date: '1988', secondaryTypes: ['Live'] })
    ])
    expect(g).toMatchObject({ artist: 'Pixies', firstReleaseDate: '1988', secondaryTypes: ['Live'] })
  })
})

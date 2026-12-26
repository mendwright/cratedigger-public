import { describe, expect, it } from 'vitest'
import {
  addExtraStudioCredits,
  cleanStudioPeople,
  personNameKey,
  studioHow,
  studioLabel,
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

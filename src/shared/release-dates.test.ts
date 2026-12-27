import { describe, expect, it } from 'vitest'
import { cleanSharedDates, datesToShare, effectiveSharedDates } from './release-dates'
import { applyOriginalYears, type OriginalDateEntry } from './original-year'

describe('cleanSharedDates', () => {
  it('keeps rating keys with MusicBrainz-shaped dates only', () => {
    const got = cleanSharedDates({
      '12': '1984',
      '13': '1984-06',
      '14': '1984-06-04',
      x: '1984',
      '15': 'June 1984',
      '16': 1984,
      '17': null
    })
    expect([...got]).toEqual([
      ['12', '1984'],
      ['13', '1984-06'],
      ['14', '1984-06-04']
    ])
  })

  it('reads junk as empty', () => {
    expect(cleanSharedDates(null).size).toBe(0)
    expect(cleanSharedDates(['12']).size).toBe(0)
    expect(cleanSharedDates('nope').size).toBe(0)
  })
})

describe('datesToShare', () => {
  const local = new Map<string, OriginalDateEntry>([
    ['1', '2026-12-16'],
    ['2', '2026-12-04'],
    ['3', null],
    ['4', 1984],
    ['5', '1969']
  ])

  it('sends what the shared list lacks or has differently, never nulls or bare numbers', () => {
    const shared = new Map([
      ['1', '2026-12-16'],
      ['2', '2026']
    ])
    expect(datesToShare(local, shared)).toEqual({ '2': '2026-12-04', '5': '1969' })
  })

  it('does not resend a pair already sent this run', () => {
    const sent = new Set(['2=2026-12-04'])
    expect(datesToShare(local, new Map([['1', '2026-12-16']]), sent)).toEqual({ '5': '1969' })
  })
})

describe('effectiveSharedDates', () => {
  it('fills in only where this Mac has no date of its own', () => {
    const local = new Map<string, OriginalDateEntry>([
      ['1', '2026-12-16'],
      ['2', null],
      ['3', 1984]
    ])
    const shared = new Map([
      ['1', '2026-01-01'],
      ['2', '2026-12-04'],
      ['3', '1984-06-04'],
      ['4', '1999-03-02']
    ])
    expect([...effectiveSharedDates(local, shared)]).toEqual([
      ['2', '2026-12-04'],
      ['3', '1984-06-04'],
      ['4', '1999-03-02']
    ])
  })

  it('a shared date under a local "no date" still dates the album', () => {
    const albums = [{ ratingKey: '2', year: 2026, releaseDate: '2026-01-01' }]
    applyOriginalYears(albums, new Map([['2', '2026-12-04']]))
    applyOriginalYears(albums, new Map<string, OriginalDateEntry>([['2', null]]))
    expect(albums[0].releaseDate).toBe('2026-12-04')
  })
})

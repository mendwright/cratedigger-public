import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlayQueueSnapshot } from '../../../shared/plex'
import { LocalPlayer } from './local-player'

class FakeAudio extends EventTarget {
  src = ''
  preload = ''
  volume = 1
  paused = true
  currentTime = 0
  duration = NaN
  error: { code: number } | null = null
  load(): void {
    this.error = null
    this.currentTime = 0
  }
  async play(): Promise<void> {
    this.paused = false
  }
  pause(): void {
    this.paused = true
  }
  removeAttribute(): void {
    this.src = ''
  }
  failAt(seconds: number, code: number): void {
    this.currentTime = seconds
    this.error = { code }
    this.dispatchEvent(new Event('error'))
  }
}

let audio: FakeAudio
let errors: string[]
let player: LocalPlayer

beforeEach(async () => {
  audio = new FakeAudio()
  vi.stubGlobal('Audio', function () {
    return audio
  })
  vi.stubGlobal('window', {
    cratedigger: {
      plex: {
        getTrackStreamUrl: async ({ ratingKey }: { ratingKey: string }) => ({
          url: `http://plex/${ratingKey}`,
          converted: false
        })
      }
    }
  })
  errors = []
  player = new LocalPlayer({ onTimelineChange: () => {}, onError: (m) => errors.push(m) })
  player.attachServer('s')
  await player.loadQueue({
    playQueueID: 1,
    selectedItemID: null,
    items: ['1', '2'].map((k) => ({ playQueueItemID: Number(k), ratingKey: k, title: `Song ${k}` }))
  } as unknown as PlayQueueSnapshot)
})
afterEach(() => vi.unstubAllGlobals())

describe('a song that breaks', () => {
  it('goes on to the next one when a file is cut short', async () => {
    audio.failAt(169, 3)
    await vi.waitFor(() => expect(audio.src).toBe('http://plex/2'))
    expect(player.buildTimeline()).toMatchObject({ ratingKey: '2', state: 'playing' })
    expect(errors).toEqual(['"Song 1" is damaged and stopped early. Playing the next song.'])
  })

  it.each([
    ['it never started', 0, 3],
    ['the network dropped', 60, 2]
  ])('stays put when %s', async (_why, seconds, code) => {
    audio.failAt(seconds, code)
    await Promise.resolve()
    expect(player.currentItem()?.ratingKey).toBe('1')
    expect(errors).toHaveLength(1)
  })

  it('stops at the end of the queue', async () => {
    await player.next()
    audio.failAt(169, 3)
    expect(player.currentItem()?.ratingKey).toBe('2')
    expect(errors).toHaveLength(1)
  })
})

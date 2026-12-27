import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isConnectionError, LibraryReconnect } from './library-reconnect.js'

describe('isConnectionError', () => {
  it('recognises the launch-before-network failure', () => {
    expect(
      isConnectionError("Error invoking remote method 'plex:get-server-context': Error: fetch failed")
    ).toBe(true)
    expect(isConnectionError('No reachable connection for hayes')).toBe(true)
    expect(isConnectionError('Plex resources fetch failed: 503')).toBe(true)
  })
  it('leaves errors that waiting cannot fix alone', () => {
    expect(isConnectionError('Not signed in')).toBe(false)
    expect(isConnectionError('Server abc not found on this account')).toBe(false)
  })
})

describe('LibraryReconnect', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('waits longer each time and never gives up', () => {
    const retry = vi.fn()
    const r = new LibraryReconnect(retry)
    for (const ms of [2_000, 4_000, 8_000, 15_000, 30_000, 30_000]) {
      retry.mockClear()
      r.schedule()
      vi.advanceTimersByTime(ms - 1)
      expect(retry).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(retry).toHaveBeenCalledTimes(1)
    }
  })

  it('goes at once when nudged, only if a retry is pending', () => {
    const retry = vi.fn()
    const r = new LibraryReconnect(retry)
    r.nudge()
    expect(retry).not.toHaveBeenCalled()
    r.schedule()
    r.nudge()
    vi.runAllTimers()
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('stop cancels the pending retry', () => {
    const retry = vi.fn()
    const r = new LibraryReconnect(retry)
    r.schedule()
    r.stop()
    vi.runAllTimers()
    expect(retry).not.toHaveBeenCalled()
  })
})

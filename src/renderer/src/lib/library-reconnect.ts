// Keeps trying to open the library when the network isn't there yet: the app
// launching at login before Wi-Fi/Tailscale is up, or a short plex.tv outage.
// Before this, one failed call at launch left the library on an error page
// until the app was quit and reopened (2026-12-22).

const DELAYS_MS = [2_000, 4_000, 8_000, 15_000, 30_000]

const CONNECTION_ERROR_RE =
  /fetch failed|network|ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|timed? ?out|aborted|No reachable connection|fetch failed: 5\d\d/i

/** True for errors that waiting can fix (as opposed to "not signed in"). */
export function isConnectionError(message: string): boolean {
  return CONNECTION_ERROR_RE.test(message)
}

export class LibraryReconnect {
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly retry: () => void) {}

  /** Try again after a growing wait, topping out at every 30s. */
  schedule(): void {
    this.clearTimer()
    const delay = DELAYS_MS[Math.min(this.attempt, DELAYS_MS.length - 1)]
    this.attempt++
    this.timer = setTimeout(() => this.fire(), delay)
  }

  /** The network just came back: don't sit out the rest of the wait. */
  nudge(): void {
    if (this.timer !== null) this.fire()
  }

  /** Connected, or the user moved on to another server or signed out. */
  stop(): void {
    this.clearTimer()
    this.attempt = 0
  }

  private fire(): void {
    this.clearTimer()
    this.retry()
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
}

import type { WantEntry } from '../../../shared/plex'

// The Mac-only "want" list: records not in the library, saved from a details
// page. Listen Later stays the phones' playable list; this is its shopping
// list cousin, shown as a section on the Later page.
export class WantListController {
  entries = $state<WantEntry[]>([])
  #loaded = false

  async load(): Promise<void> {
    try {
      this.entries = await window.cratedigger.plex.listWant()
      this.#loaded = true
    } catch {
      // Leave the list as it was; the next load retries.
    }
  }

  async ensureLoaded(): Promise<void> {
    if (!this.#loaded) await this.load()
  }

  has(rgMbid: string): boolean {
    return this.entries.some((e) => e.rgMbid === rgMbid)
  }

  async toggle(record: { rgMbid: string; title: string; artist: string; year: number | null }): Promise<void> {
    if (this.has(record.rgMbid)) {
      this.entries = await window.cratedigger.plex.removeWant({ rgMbid: record.rgMbid })
    } else {
      this.entries = await window.cratedigger.plex.addWant({
        entry: {
          rgMbid: record.rgMbid,
          title: record.title,
          artist: record.artist,
          year: record.year,
          addedAt: Date.now()
        }
      })
    }
  }
}

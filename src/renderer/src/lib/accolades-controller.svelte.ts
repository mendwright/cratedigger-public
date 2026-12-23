import {
  AccoladeIndex,
  ACCOLADE_SOURCE_NAMES,
  type Accolade,
  type AccoladeSource
} from '../../../shared/accolades'

type AccoladesApi = Window['cratedigger']['accolades']

export interface AccoladesDeps {
  /** Which critics the user has switched on (settings), in trust order. */
  enabledSources: () => readonly AccoladeSource[]
  flashToast: (kind: 'ok' | 'err', text: string) => void
  /** Defaults to the live bridge; tests pass a stub. */
  api?: AccoladesApi
}

/**
 * Critics' picks for cover stickers. Loads the tagger's list once (main caches
 * it, with a disk fallback) and answers "which picks does this album have?"
 * by artist + title. The index rebuilds itself when the source switches
 * change, so toggling a source in Settings updates every cover at once.
 */
export class AccoladesController {
  entries = $state.raw<readonly Accolade[]>([])
  #api: AccoladesApi
  #enabled: AccoladesDeps['enabledSources']
  #flashToast: AccoladesDeps['flashToast']
  #loading: Promise<void> | null = null

  // Lazy: first read happens after the constructor has stored #enabled.
  index = $derived.by(() => new AccoladeIndex(this.entries, this.enabledSources))

  constructor(deps: AccoladesDeps) {
    this.#api = deps.api ?? window.cratedigger.accolades
    this.#enabled = deps.enabledSources
    this.#flashToast = deps.flashToast
  }

  /** Sources whose stickers show: the friend's (always) + the critics switched on. */
  get enabledSources(): readonly AccoladeSource[] {
    return ['friend', ...this.#enabled()]
  }

  /** The album-menu entry that gives or takes back the friend's sticker. */
  friendPickMenuItem(artist: string, title: string): { label: string; onClick: () => void } {
    const name = ACCOLADE_SOURCE_NAMES.friend
    const existing = this.lookup(artist, title).find((a) => a.source === 'friend')
    return existing
      ? {
          label: `Remove ${name} pick`,
          // The stored spelling, which can differ from Plex's ("X (Deluxe)").
          onClick: () => void this.#setFriendPick(existing.artist, existing.title, false)
        }
      : {
          label: `${name} pick`,
          onClick: () => void this.#setFriendPick(artist, title, true)
        }
  }

  async #setFriendPick(artist: string, title: string, on: boolean): Promise<void> {
    const name = ACCOLADE_SOURCE_NAMES.friend
    try {
      this.entries = await this.#api.friendPick({ artist, title, on })
      this.#flashToast('ok', on ? `${name} pick: ${title}` : `No longer a ${name} pick: ${title}`)
    } catch {
      this.#flashToast('err', `Couldn’t save the ${name} pick. Is the tagger reachable?`)
    }
  }

  load(): Promise<void> {
    if (!this.#loading) {
      this.#loading = this.#api
        .list()
        .then((entries) => {
          this.entries = entries
        })
        .catch(() => {
          // No tagger / offline with no cache: no stickers, nothing to say.
        })
    }
    return this.#loading
  }

  lookup(artist: string | null | undefined, title: string | null | undefined): Accolade[] {
    if (!artist || !title) return []
    return this.index.lookup(artist, title)
  }
}

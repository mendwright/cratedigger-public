import {
  AccoladeIndex,
  DEFAULT_CRITICS,
  criticsSwitchedOn,
  setCritics,
  sourceName,
  type Accolade,
  type AccoladeSource,
  type CriticDef
} from '../../../shared/accolades'
import { PUBLIC_BUILD } from '../../../shared/build-flags'
import { FRIEND_SOURCES, type FriendSource } from '../../../shared/friend'

type AccoladesApi = Window['cratedigger']['accolades']

export interface AccoladesDeps {
  /** The critic switches as saved, and which critics existed at that save. */
  savedSources: () => readonly AccoladeSource[]
  knownSources: () => readonly AccoladeSource[]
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
  /** The critics, in trust order, as the tagger lists them. Adding or
   *  removing one there changes every shelf and sticker here, no release. */
  sources = $state.raw<readonly CriticDef[]>(DEFAULT_CRITICS)
  /** The studio list every Mac shares, null until someone has saved one. */
  sharedStudioPeople = $state.raw<readonly string[] | null>(null)
  #api: AccoladesApi
  #saved: AccoladesDeps['savedSources']
  #known: AccoladesDeps['knownSources']
  #onCatalog: () => void = () => {}
  #sig = ''
  #flashToast: AccoladesDeps['flashToast']
  #loading: Promise<void> | null = null

  // Lazy: first read happens after the constructor has stored #enabled.
  index = $derived.by(() => new AccoladeIndex(this.entries, this.enabledSources))

  constructor(deps: AccoladesDeps) {
    this.#api = deps.api ?? window.cratedigger.accolades
    this.#saved = deps.savedSources
    this.#known = deps.knownSources
    this.#flashToast = deps.flashToast
  }

  /** The critics switched on: the saved ones, plus any the tagger has added
   *  since the switches were last saved. */
  get enabledCritics(): AccoladeSource[] {
    // Reading `sources` ties this to the list; the shared helper reads the
    // same list from its module copy, set in #applyCatalog.
    void this.sources
    return criticsSwitchedOn(this.#saved(), this.#known())
  }

  /** Sources whose stickers show: friends' (always) + the critics switched on.
   *  The friends build has no friends' picks (they live on the tagger), so
   *  it gets no empty shelves for them. */
  get enabledSources(): readonly AccoladeSource[] {
    if (PUBLIC_BUILD) return this.enabledCritics
    return [...FRIEND_SOURCES, ...this.enabledCritics]
  }

  /** Called when the shared studio list changes, so badges can reload. */
  onCatalogChange(fn: () => void): void {
    this.#onCatalog = fn
  }

  /** The album-menu entries that give or take back each friend's sticker. */
  friendPickMenuItems(artist: string, title: string): { label: string; onClick: () => void }[] {
    return FRIEND_SOURCES.map((source) => this.#friendPickMenuItem(source, artist, title))
  }

  #friendPickMenuItem(
    source: FriendSource,
    artist: string,
    title: string
  ): { label: string; onClick: () => void } {
    const name = sourceName(source)
    const existing = this.lookup(artist, title).find((a) => a.source === source)
    return existing
      ? {
          label: `Remove ${name} pick`,
          // The stored spelling, which can differ from Plex's ("X (Deluxe)").
          onClick: () => void this.#setFriendPick(source, existing.artist, existing.title, false)
        }
      : {
          label: `${name} pick`,
          onClick: () => void this.#setFriendPick(source, artist, title, true)
        }
  }

  async #setFriendPick(
    source: FriendSource,
    artist: string,
    title: string,
    on: boolean
  ): Promise<void> {
    const name = sourceName(source)
    try {
      this.entries = await this.#api.friendPick({ source, artist, title, on })
      this.#flashToast('ok', on ? `${name} pick: ${title}` : `No longer a ${name} pick: ${title}`)
    } catch {
      this.#flashToast('err', `Couldn’t save the ${name} pick. Is the tagger reachable?`)
    }
  }

  load(): Promise<void> {
    if (!this.#loading) {
      this.#loading = this.#api
        .catalog()
        .then(async (catalog) => {
          const sig = JSON.stringify([catalog.updatedAt, catalog.sources])
          const studio = catalog.studioPeople?.join('\n') ?? null
          const studioChanged = studio !== (this.sharedStudioPeople?.join('\n') ?? null)
          if (studioChanged) this.sharedStudioPeople = catalog.studioPeople
          // Nothing new on the tagger: skip re-reading the (large) list, which
          // would rebuild the index and every cover's sticker for nothing.
          if (sig !== this.#sig || this.entries.length === 0) {
            const entries = await this.#api.list()
            // The critic list first: the index and the shelves rebuild from it
            // when `entries` lands.
            setCritics(catalog.sources)
            this.sources = catalog.sources ?? DEFAULT_CRITICS
            this.entries = entries
            this.#sig = sig
          }
          if (studioChanged) this.#onCatalog()
        })
        .catch(() => {
          // No tagger / offline with no cache: no stickers, nothing to say.
        })
        .finally(() => {
          this.#loading = null
        })
    }
    return this.#loading
  }

  /** Ask again (main answers from memory unless its copy is old): picks added
   *  on another device, or a launch that couldn't reach the tagger, catch up
   *  without a restart. Called when the window comes back to the front. */
  refresh(): Promise<void> {
    return this.load()
  }

  lookup(artist: string | null | undefined, title: string | null | undefined): Accolade[] {
    if (!artist || !title) return []
    return this.index.lookup(artist, title)
  }
}

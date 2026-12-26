<script lang="ts">
  import { plexState } from '../lib/plex-state.svelte'
  import AlbumCard from '../lib/AlbumCard.svelte'
  import MissingRecordDetail from '../lib/MissingRecordDetail.svelte'
  import MissingGrid from '../lib/MissingGrid.svelte'
  import { labelMissingFromLibrary, type LabelMissingRelease } from '../lib/entity-view'
  import { PUBLIC_BUILD } from '../../../shared/build-flags'
  import type { PlexAlbum } from '../../../shared/plex'

  interface Props {
    name: string
  }
  const { name }: Props = $props()

  const albums = $derived(plexState.filterLibraryByLabel(name))
  const allAlbums = $derived(plexState.allAlbums)
  const allAlbumsLoading = $derived(plexState.allAlbumsLoading)

  // The label's MB catalog diffed against the library — same idea as the
  // artist page's "not on your server" section, per-label. Loaded per name;
  // the guard drops a stale response if the user hops labels mid-fetch.
  let missing = $state<LabelMissingRelease[] | null>(null)
  let missingLoading = $state(false)
  let missingTruncated = $state(false)

  // How far back the catalog walk has reached (MB browses oldest-first), for
  // the "checking" line while pages are still arriving.
  let missingThrough = $state<number | null>(null)
  // MB turned the walk away (it 503s when busy). Bumping `attempt` re-runs
  // the effect for a fresh try.
  let missingFailed = $state(false)
  let attempt = $state(0)

  $effect(() => {
    const forName = name
    void attempt
    missingFailed = false
    missing = null
    missingTruncated = false
    missingLoading = true
    missingThrough = null
    let library: PlexAlbum[] | null = null
    // Fill in page by page as main walks the label's catalog.
    const stopListening = window.cratedigger.plex.onLabelDiscographyPage(({ name: pageName, discography }) => {
      if (pageName.toLowerCase() !== forName.toLowerCase() || name !== forName || !library) return
      missing = labelMissingFromLibrary(discography.groups, library)
      let latest: number | null = null
      for (const g of discography.groups) {
        const y = g.firstReleaseDate ? parseInt(g.firstReleaseDate.slice(0, 4), 10) : NaN
        if (Number.isFinite(y) && (latest === null || y > latest)) latest = y
      }
      missingThrough = latest
    })
    void (async () => {
      try {
        library = await plexState.ensureAllAlbumsLoaded()
        const disco = await window.cratedigger.plex.getLabelDiscography({ name: forName })
        if (name !== forName) return
        if (disco) {
          missing = labelMissingFromLibrary(disco.groups, library)
          missingTruncated = disco.truncated
        } else {
          missing = []
        }
      } catch {
        if (name === forName) {
          // Keep whatever pages already landed; only flag the failure.
          if (missing === null) missing = []
          missingFailed = true
        }
      } finally {
        if (name === forName) missingLoading = false
      }
    })()
    return stopListening
  })

  // The details page for one missing record. Swaps in for the label page;
  // the label page's scroll spot is kept so Back lands where you were.
  let detail = $state<LabelMissingRelease | null>(null)
  let sectionEl = $state<HTMLElement | null>(null)
  let savedScroll = 0

  function openDetail(m: LabelMissingRelease): void {
    savedScroll = sectionEl?.scrollTop ?? 0
    detail = m
    queueMicrotask(() => sectionEl?.scrollTo({ top: 0 }))
  }

  function closeDetail(): void {
    detail = null
    requestAnimationFrame(() => sectionEl?.scrollTo({ top: savedScroll }))
  }

  // While a details page is open, every kind of Back (swipe, mouse button,
  // Cmd+[) closes it and lands on the label page.
  $effect(() => {
    if (!detail) return
    const claim = (): boolean => {
      closeDetail()
      return true
    }
    plexState.backInterceptor = claim
    return () => {
      if (plexState.backInterceptor === claim) plexState.backInterceptor = null
    }
  })

  // Leaving for another label drops an open details page.
  $effect(() => {
    void name
    detail = null
  })

  function back(): void {
    void plexState.goBack()
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !detail) back()
  }
</script>

<svelte:window onkeydown={onKey} />

<section bind:this={sectionEl}>
  {#if detail}
    <MissingRecordDetail record={detail} onClose={closeDetail} />
  {:else}
  <button class="back" onclick={back} aria-label="Back" title="Back (Esc)">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="19" y1="12" x2="5" y2="12"></line>
      <polyline points="12 19 5 12 12 5"></polyline>
    </svg>
  </button>

  <header>
    <div class="eyebrow">label</div>
    <h1>{name}</h1>
    <div class="meta">
      {#if allAlbumsLoading && !allAlbums}
        loading library…
      {:else}
        {albums.length.toLocaleString()} album{albums.length === 1 ? '' : 's'} in your library
      {/if}
      {#if missingLoading}
        <span class="checking"> · checking the label's catalog for records you don't have{missingThrough ? `, up to ${missingThrough} so far` : ''}…</span>
      {:else if missing && missing.length > 0}
        · {missing.length.toLocaleString()} more on the label, below
      {/if}
    </div>
  </header>

  {#if albums.length > 0}
    <ul class="grid" data-grid="albums">
      {#each albums as a (a.ratingKey)}
        <li><AlbumCard album={a} /></li>
      {/each}
    </ul>
  {:else if !allAlbumsLoading}
    <p class="empty">nothing matched.</p>
  {/if}

  {#if missing && missing.length > 0}
    <h2 class="section"><span>from the label — not in your library</span><span class="count">{missing.length}</span></h2>
    <p class="hint">
      {PUBLIC_BUILD ? 'from the musicbrainz catalog — click to view' : 'from the musicbrainz catalog · click one to search soulseek'}{missingTruncated ? ' · big catalog, showing the first stretch' : ''}
    </p>
    <MissingGrid items={missing} onOpen={openDetail} />
  {/if}
  {#if missingFailed && !missingLoading}
    <p class="hint pulse-hint">
      musicbrainz is busy and turned us away{missing && missing.length > 0 ? ' partway through' : ''} ·
      <button class="retry" onclick={() => attempt++}>try again</button>
    </p>
  {/if}
  {#if missingLoading}
    <p class="hint pulse-hint checking">checking the label's catalog for records you don't have{missingThrough ? `, up to ${missingThrough} so far` : ''}…</p>
  {/if}
  {/if}
</section>

<style>
  section {
    height: 100%;
    box-sizing: border-box;
    padding: 1.2rem 2rem 2rem;
    overflow-y: auto;
    background:
      radial-gradient(ellipse at 0% 0%, color-mix(in srgb, var(--brick) 5%, transparent), transparent 55%),
      var(--paper);
    position: relative;
  }
  .back {
    position: absolute;
    top: 1.2rem;
    left: 1.4rem;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: 1px solid var(--ink-tint-12);
    background: var(--ink-tint-04);
    color: var(--walnut);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 140ms ease, border-color 140ms ease, background 140ms ease;
  }
  .back:hover {
    color: var(--espresso);
    border-color: var(--ink-tint-16);
    background: var(--ink-tint-08);
  }
  header {
    margin: 0.4rem 0 1.8rem 4.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .eyebrow {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: var(--faded);
    font-weight: 500;
  }
  h1 {
    font-size: 2rem;
    font-weight: 700;
    letter-spacing: -0.01em;
    margin: 0;
  }
  .meta {
    color: var(--faded);
    font-size: 0.82rem;
    letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums;
  }
  .grid {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 1.8rem 1rem;
  }
  .grid li { min-width: 0; }
  .empty {
    color: var(--faded);
    font-size: 0.85rem;
    margin-left: 4.2rem;
  }
  h2.section {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--walnut);
    font-weight: 600;
    margin: 2.6rem 0 0.3rem;
  }
  h2.section .count {
    color: var(--faded);
    font-weight: 500;
    font-size: 0.72rem;
  }
  .hint {
    color: var(--faded);
    font-size: 0.75rem;
    margin: 0 0 1.1rem;
  }
  .pulse-hint { margin-top: 2.6rem; }
  .retry {
    font: inherit;
    color: var(--accent, inherit);
    background: none;
    border: 0;
    padding: 0;
    text-decoration: underline;
    cursor: pointer;
  }
  .checking { animation: checking-pulse 1.6s ease-in-out infinite; }
  @keyframes checking-pulse { 50% { opacity: 0.45; } }
  @media (prefers-reduced-motion: reduce) { .checking { animation: none; } }
</style>

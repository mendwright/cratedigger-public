<script lang="ts">
  // The second half of a studio shelf: records the person was behind the
  // board for that aren't in the library. Their MusicBrainz credits, rolled
  // up into albums in main (studio-discography.ts), diffed against the
  // library here. The first load for a person is slow; after that it's cached.
  import { plexState } from './plex-state.svelte'
  import MissingGrid from './MissingGrid.svelte'
  import { studioMissingFromLibrary, type LabelMissingRelease } from './entity-view'
  import { PUBLIC_BUILD } from '../../../shared/build-flags'

  interface Props {
    /** The person's name as it reads on the studio rail. */
    name: string
    onOpen: (m: LabelMissingRelease) => void
  }
  const { name, onOpen }: Props = $props()

  // No MusicBrainz id (the person's credits here came from Discogs or
  // Wikipedia alone) means nothing to look up, so the section stays away.
  const mbid = $derived(plexState.studio.people.find((p) => p.name === name)?.mbid ?? null)

  let missing = $state<LabelMissingRelease[] | null>(null)
  let loading = $state(false)
  let failed = $state(false)
  let truncated = $state(false)
  let attempt = $state(0)
  // A long career is a long list; show it a stretch at a time.
  const STRETCH = 120
  let shown = $state(STRETCH)

  $effect(() => {
    const forMbid = mbid
    void attempt
    missing = null
    failed = false
    truncated = false
    shown = STRETCH
    if (!forMbid) {
      loading = false
      return
    }
    loading = true
    void (async () => {
      try {
        const [library, disco] = await Promise.all([
          plexState.ensureAllAlbumsLoaded(),
          window.cratedigger.studio.discography({ mbid: forMbid })
        ])
        if (mbid !== forMbid) return
        missing = studioMissingFromLibrary(disco.groups, library)
        truncated = disco.truncated
      } catch {
        if (mbid === forMbid) failed = true
      } finally {
        if (mbid === forMbid) loading = false
      }
    })()
  })
</script>

{#if missing && missing.length > 0}
  <h2 class="section"><span>{name} — not in your library</span><span class="count">{missing.length}</span></h2>
  <p class="hint">
    {PUBLIC_BUILD ? 'from the musicbrainz credits — click to view' : 'from the musicbrainz credits · click one for details'}{#if truncated} · part of the list ·
      <button class="retry" onclick={() => attempt++}>try for the rest</button>{/if}
  </p>
  <MissingGrid items={missing.slice(0, shown)} {onOpen} />
  {#if missing.length > shown}
    <button class="more" onclick={() => (shown += STRETCH)}>show {Math.min(STRETCH, missing.length - shown)} more</button>
  {/if}
{:else if missing && !failed}
  <p class="hint quiet">musicbrainz has nothing by {name} that you don’t already have.</p>
{/if}
{#if loading}
  <p class="hint quiet checking">checking musicbrainz for {name} records you don’t have…</p>
{/if}
{#if failed && !loading}
  <p class="hint quiet">
    musicbrainz is busy and turned us away ·
    <button class="retry" onclick={() => attempt++}>try again</button>
  </p>
{/if}

<style>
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
  .quiet { margin-top: 2.6rem; }
  .retry {
    font: inherit;
    color: var(--accent, inherit);
    background: none;
    border: 0;
    padding: 0;
    text-decoration: underline;
    cursor: pointer;
  }
  .more {
    display: block;
    margin: 1.6rem auto 0;
    font: inherit;
    font-size: 0.78rem;
    color: var(--walnut);
    background: var(--ink-tint-04);
    border: 1px solid var(--ink-tint-12);
    border-radius: var(--radius-pill);
    padding: 0.4rem 1rem;
    cursor: pointer;
  }
  .more:hover { color: var(--espresso); background: var(--ink-tint-08); }
  .checking { animation: checking-pulse 1.6s ease-in-out infinite; }
  @keyframes checking-pulse { 50% { opacity: 0.45; } }
  @media (prefers-reduced-motion: reduce) { .checking { animation: none; } }
</style>

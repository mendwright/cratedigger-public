<script lang="ts">
  // A grid of records that aren't in the library: greyed cover, "details" on
  // hover, a Soulseek shortcut in the corner. Shared by the label page and
  // the studio shelf, which both diff a MusicBrainz list against the library.
  import { plexState } from './plex-state.svelte'
  import { PUBLIC_BUILD } from '../../../shared/build-flags'
  import type { LabelMissingRelease } from './entity-view'

  interface Props {
    items: LabelMissingRelease[]
    onOpen: (m: LabelMissingRelease) => void
  }
  const { items, onOpen }: Props = $props()

  let coverFailed = $state<Record<string, true>>({})

  function grab(m: LabelMissingRelease): void {
    if (PUBLIC_BUILD) {
      window.open(`https://musicbrainz.org/release-group/${m.mbid}`, '_blank')
      return
    }
    void plexState.openSlskd()
    void plexState.slskd.runSearch(m.artist, m.title)
  }
</script>

<ul class="grid">
  {#each items as m (m.mbid)}
    <li class="missing-item">
      <button class="card" onclick={() => onOpen(m)} title={`${m.artist} — ${m.title} · details`}>
        <div class="cover missing-cover">
          {#if coverFailed[m.mbid]}
            <div class="cover-fallback">{m.title.slice(0, 1)}</div>
          {:else}
            <img
              src={`https://coverartarchive.org/release-group/${m.mbid}/front-250`}
              alt={m.title}
              loading="lazy"
              onerror={() => (coverFailed = { ...coverFailed, [m.mbid]: true })}
            />
          {/if}
          <span class="missing-action">details</span>
        </div>
        <div class="title">{m.title}</div>
        <div class="artist">{m.artist}</div>
        <div class="year">{m.year ?? 'date unknown'}{m.primaryType === 'EP' ? ' · EP' : ''}{plexState.want.has(m.mbid) ? ' · wanted' : ''}</div>
      </button>
      <button
        class="slsk-btn"
        onclick={() => grab(m)}
        title={PUBLIC_BUILD ? 'View on MusicBrainz' : `Search Soulseek for ${m.artist} — ${m.title}`}
        aria-label={PUBLIC_BUILD ? 'View on MusicBrainz' : 'Search Soulseek'}
      >{PUBLIC_BUILD ? 'mb ↗' : 'slsk'}</button>
    </li>
  {/each}
</ul>

<style>
  .grid {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--missing-cover, 180px), 1fr));
    gap: 1.8rem 1rem;
  }
  .grid li { min-width: 0; }
  .card {
    display: block;
    width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    text-align: left;
    cursor: pointer;
    color: inherit;
    font: inherit;
  }
  .cover {
    aspect-ratio: 1;
    border-radius: 6px;
    overflow: hidden;
    background: var(--ink-tint-04);
    margin-bottom: 0.5rem;
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .cover-fallback {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 2.4rem;
    font-weight: 700;
    color: var(--faded);
  }
  .missing-cover { position: relative; }
  .missing-cover img { filter: saturate(0.55) brightness(0.85); transition: filter 200ms ease; }
  .card:hover .missing-cover img { filter: none; }
  .missing-action {
    position: absolute;
    left: 50%;
    bottom: 0.6rem;
    transform: translateX(-50%);
    background: rgba(20, 12, 6, 0.78);
    /* Fixed, not tokenised: this sits on album art, which no theme colours. */
    color: #fff;
    font-size: 0.66rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    padding: 0.25rem 0.6rem;
    border-radius: var(--radius-pill);
    white-space: nowrap;
    opacity: 0;
    transition: opacity 140ms ease;
  }
  .card:hover .missing-action,
  .card:focus-visible .missing-action { opacity: 1; }
  .missing-item { position: relative; }
  /* Sits on the cover's top-right corner, outside the details button (a
     button can't hold a button). Fixed colours: it's on album art. */
  .slsk-btn {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    font: inherit;
    font-size: 0.64rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #fff;
    background: rgba(20, 12, 6, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: var(--radius-pill);
    padding: 0.22rem 0.55rem;
    cursor: pointer;
    opacity: 0;
    transition: opacity 140ms ease, background 140ms ease;
  }
  .missing-item:hover .slsk-btn,
  .slsk-btn:focus-visible { opacity: 1; }
  .slsk-btn:hover { background: var(--brick); border-color: var(--brick); }
  .title {
    font-size: 0.85rem;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artist {
    font-size: 0.78rem;
    color: var(--walnut);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .year {
    font-size: 0.72rem;
    color: var(--faded);
    font-variant-numeric: tabular-nums;
  }
</style>

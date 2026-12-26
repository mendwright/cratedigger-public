<script lang="ts">
  // Details page for a record NOT in the library (label page → "not in your
  // library" → details). Reads like an album page — cover, tracklist, the
  // write-up — then offers the grab: Soulseek, or the want list for later.
  import { plexState } from './plex-state.svelte'
  import { stripLastfmFooter } from '../../../shared/bio-text'
  import { PUBLIC_BUILD } from '../../../shared/build-flags'
  import type { Bio, ReleaseGroupSummary } from '../../../shared/plex'

  interface Props {
    record: { mbid: string; title: string; artist: string; year: number | null; primaryType: string }
    onClose: () => void
  }
  const { record, onClose }: Props = $props()

  let summary = $state<ReleaseGroupSummary | null>(null)
  let summaryFailed = $state(false)
  let bio = $state<Bio | null>(null)
  let bioLoading = $state(true)
  let coverFailed = $state(false)
  // Bumped by "try again" to re-run both lookups.
  let attempt = $state(0)

  $effect(() => {
    void attempt
    const rg = record.mbid
    summary = null
    summaryFailed = false
    bio = null
    bioLoading = true
    coverFailed = false
    void plexState.want.ensureLoaded()
    void (async () => {
      try {
        const s = await window.cratedigger.plex.getReleaseGroupSummary({ rgMbid: rg })
        if (record.mbid === rg) summary = s
      } catch {
        if (record.mbid === rg) summaryFailed = true
      }
    })()
    void (async () => {
      try {
        const b = await window.cratedigger.plex.getAlbumBio({
          releaseMbid: null,
          releaseGroupMbid: rg,
          artist: record.artist,
          title: record.title,
          year: record.year,
          allowWriteup: true
        })
        if (record.mbid === rg) bio = b
      } catch {
        // No write-up is fine; the section just doesn't show.
      } finally {
        if (record.mbid === rg) bioLoading = false
      }
    })()
  })

  const bioParagraphs = $derived(
    bio ? stripLastfmFooter(bio.text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean) : []
  )
  const wanted = $derived(plexState.want.has(record.mbid))
  const discCount = $derived(summary ? new Set(summary.tracks.map((t) => t.disc)).size : 0)
  const totalMs = $derived(summary ? summary.tracks.reduce((n, t) => n + (t.lengthMs ?? 0), 0) : 0)

  function fmtLength(ms: number | null): string {
    if (!ms) return ''
    const s = Math.round(ms / 1000)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  function searchSoulseek(): void {
    if (PUBLIC_BUILD) {
      window.open(`https://musicbrainz.org/release-group/${record.mbid}`, '_blank')
      return
    }
    void plexState.openSlskd()
    void plexState.slskd.runSearch(record.artist, record.title)
  }

  function openArtist(): void {
    void plexState.openArtistByName(summary?.artist || record.artist)
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopImmediatePropagation()
      onClose()
    }
  }
</script>

<svelte:window onkeydowncapture={onKey} />

<div class="detail">
  <button class="back" onclick={onClose} aria-label="Back to the label" title="Back (Esc)">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="19" y1="12" x2="5" y2="12"></line>
      <polyline points="12 19 5 12 12 5"></polyline>
    </svg>
  </button>

  <div class="top">
    <div class="cover">
      {#if coverFailed}
        <div class="cover-fallback">{record.title.slice(0, 1)}</div>
      {:else}
        <img
          src={`https://coverartarchive.org/release-group/${record.mbid}/front-500`}
          alt={record.title}
          onerror={() => (coverFailed = true)}
        />
      {/if}
    </div>

    <div class="info">
      <div class="eyebrow">not in your library{record.primaryType === 'EP' ? ' · EP' : ''}</div>
      <h1>{record.title}</h1>
      <button class="artist" onclick={openArtist} title="Open the artist page">{summary?.artist || record.artist}</button>
      <div class="meta">
        {#if record.year}{record.year}{/if}
        {#if summary && summary.labels.length > 0} · {summary.labels.join(', ')}{/if}
        {#if summary && summary.tracks.length > 0}
          · {summary.tracks.length} tracks{#if totalMs} · {Math.round(totalMs / 60000)} min{/if}
        {/if}
      </div>

      <div class="actions">
        <button class="primary" onclick={searchSoulseek}>
          {PUBLIC_BUILD ? 'View on MusicBrainz ↗' : 'Search Soulseek'}
        </button>
        <button class="secondary" class:on={wanted} onclick={() => void plexState.want.toggle({ rgMbid: record.mbid, title: record.title, artist: record.artist, year: record.year })}>
          {wanted ? '✓ On your want list' : 'Want it later'}
        </button>
      </div>
    </div>
  </div>

  <div class="body">
    <div class="tracks">
      <h2>Tracks</h2>
      {#if summary && summary.tracks.length > 0}
        <ol>
          {#each summary.tracks as t, i (i)}
            {#if discCount > 1 && (i === 0 || summary.tracks[i - 1].disc !== t.disc)}
              <li class="disc">Disc {t.disc}</li>
            {/if}
            <li>
              <span class="pos">{t.position}</span>
              <span class="ttl">{t.title}</span>
              <span class="len">{fmtLength(t.lengthMs)}</span>
            </li>
          {/each}
        </ol>
      {:else if summaryFailed}
        <p class="hint">
          MusicBrainz is busy and turned us away ·
          <button class="retry" onclick={() => attempt++}>try again</button>
        </p>
      {:else if summary}
        <p class="hint">MusicBrainz has no tracklist for this one.</p>
      {:else}
        <p class="hint checking">loading tracklist…</p>
      {/if}
    </div>

    <div class="about">
      <h2>About</h2>
      {#if bioParagraphs.length > 0}
        {#each bioParagraphs as p, i (i)}<p>{p}</p>{/each}
        {#if bio?.source === 'claude'}
          <p class="source">written by Claude from web sources{' '}{#if bio.url} · <a href={bio.url} target="_blank" rel="noreferrer">source ↗</a>{/if}</p>
        {:else if bio?.url}<a class="source" href={bio.url} target="_blank" rel="noreferrer">from {bio.source === 'lastfm' ? 'Last.fm' : 'Wikipedia'} ↗</a>{/if}
      {:else if bioLoading}
        <p class="hint checking">looking for a write-up…</p>
      {:else if summaryFailed}
        <p class="hint">Couldn't check while MusicBrainz is busy.</p>
      {:else}
        <p class="hint">No write-up found for this record.</p>
      {/if}
    </div>
  </div>
</div>

<style>
  .detail { position: relative; }
  .back {
    position: absolute;
    top: 0;
    left: -0.6rem;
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
  }
  .back:hover { color: var(--espresso); background: var(--ink-tint-08); }
  .top {
    display: flex;
    gap: 2rem;
    margin: 0 0 2.4rem 3.6rem;
    align-items: flex-end;
  }
  .cover {
    flex: 0 0 280px;
    aspect-ratio: 1;
    border-radius: 6px;
    overflow: hidden;
    background: var(--ink-tint-04);
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.35);
  }
  .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cover-fallback {
    width: 100%; height: 100%;
    display: flex; align-items: center; justify-content: center;
    font-size: 4rem; font-weight: 700; color: var(--faded);
  }
  .info { display: flex; flex-direction: column; gap: 0.4rem; min-width: 0; }
  .eyebrow {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: var(--faded);
    font-weight: 500;
  }
  h1 { font-size: 2.2rem; font-weight: 700; letter-spacing: -0.01em; margin: 0; line-height: 1.1; }
  .artist {
    align-self: flex-start;
    font: inherit;
    font-size: 1.15rem;
    color: var(--walnut);
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
  }
  .artist:hover { color: var(--espresso); text-decoration: underline; }
  .meta { color: var(--faded); font-size: 0.85rem; font-variant-numeric: tabular-nums; }
  .actions { display: flex; gap: 0.6rem; margin-top: 0.8rem; flex-wrap: wrap; }
  .actions button {
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    padding: 0.55rem 1.1rem;
    border-radius: 999px;
    cursor: pointer;
  }
  .primary { background: var(--brick); color: var(--paper); border: 1px solid var(--brick); }
  .primary:hover { filter: brightness(1.08); }
  .secondary { background: var(--ink-tint-04); color: var(--walnut); border: 1px solid var(--ink-tint-16); }
  .secondary:hover { background: var(--ink-tint-08); }
  .secondary.on { color: var(--espresso); border-color: var(--walnut); }
  .body {
    display: grid;
    grid-template-columns: minmax(260px, 1fr) minmax(300px, 1.4fr);
    gap: 2.4rem;
    margin-left: 3.6rem;
  }
  @media (max-width: 900px) {
    .body { grid-template-columns: 1fr; }
    .top { flex-direction: column; align-items: flex-start; }
    .cover { flex-basis: auto; width: 240px; }
  }
  h2 {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--walnut);
    font-weight: 600;
    margin: 0 0 0.8rem;
  }
  ol { list-style: none; margin: 0; padding: 0; }
  ol li {
    display: grid;
    grid-template-columns: 2.2rem 1fr auto;
    gap: 0.5rem;
    padding: 0.38rem 0;
    border-bottom: 1px solid var(--ink-tint-08);
    font-size: 0.88rem;
  }
  ol li.disc {
    display: block;
    border: 0;
    padding-top: 0.9rem;
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--faded);
  }
  .pos, .len { color: var(--faded); font-variant-numeric: tabular-nums; }
  .ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .about p { margin: 0 0 0.9rem; line-height: 1.55; font-size: 0.92rem; max-width: 62ch; }
  .source { font-size: 0.75rem; color: var(--faded); }
  .hint { color: var(--faded); font-size: 0.8rem; margin: 0; }
  .retry {
    font: inherit;
    color: var(--walnut);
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

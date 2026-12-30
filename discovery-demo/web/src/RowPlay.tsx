import { useContext, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { useQueueControl } from './queue-transport';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { Track } from './api';
import type { CardCache } from './engine/queue-controls';
import { CardCacheContext, useListSnapshot } from './card-cache-context';
import { readySources } from './engine/ready-source';
import { listPlayState, songRing } from './engine/play-state';
import './play-state.css';
import './row-play.css';
import './song-row.css';
import './tag-spacing.css';

type RowSource = Pick<Track, 'provider'> & { url?: string | null };
const importedTrack = (t: RowSource) => String(t.provider) === 'imported' || String(t.url ?? '').startsWith('imported:');

/** A sync can carry the metadata of an Android file without its bytes. */
export function isLocalTrack(t: RowSource): boolean {
  return importedTrack(t) && !(typeof window !== 'undefined' && window.AirwaveNative?.docker);
}

/**
 * ROW-PLAY-001: every song list's Play button. Ready (the full file is on this device: downloaded, or a
 * local song) is a light blue filled button; the words in the title say why, so colour is never alone.
 */
export function RowPlayButton({ track, cache, onPlay, size = 16 }: { track: Track; cache: CardCache | null | undefined; onPlay: () => void; size?: number }) {
  const control = useQueueControl(track.key, onPlay);
  const local = isLocalTrack(track);
  const ready = local || (cache?.state === 'ready' && cache.prepared !== false);
  // PLAY-LIVE-001: a song still to download wears a blue ring filled to its real download progress.
  const ring = songRing(cache, local);
  const title = local ? 'Play — local file' : cache?.fromServer
    ? cache.prepared ? 'Play — preloaded from jPlay' : 'Play — stream from jPlay'
    : ready ? 'Play — ready locally' : ring && ring.progress > 0 ? `Play — downloading, ${ring.progress}%` : ring?.moving ? 'Play — downloading' : 'Play';
  return <PlayDisc ready={ready} local={local} ring={ring} playing={control.playing} onPlay={control.press} label={`${control.playing ? 'Pause' : 'Play'} ${track.title}`} title={control.playing ? 'Pause' : title} size={size} />;
}

export function androidExport() {
  const native = window.AirwaveNative;
  return !native?.docker && !native?.desktopHub && !!native?.hubAvailable?.();
}

/**
 * ROW-DL-STATE-001 (owner, 2026-11-22): "If a song is already downloaded remove the download icon, while a song is
 * downloading give it the same outline progress bar animation the play button has". One Download icon for every song
 * list: gone once the listener has saved the song for good, and ringed to the real percent while that download runs.
 */
export function RowDownloadButton({ track, cache, kept = false, onDownload, onMp3 }: { track: Track; cache: CardCache | null | undefined; /** Known to be in the Music folder already. */ kept?: boolean; onDownload: (t: Track) => void; onMp3?: (t:Track)=>void | Promise<void> }) {
  // ROW-DL-KEPT-001 (owner, 2026-11-22): "the download button should only be removed when the download button is
  // explictly pressed and the user permanaently saved and downloaded the song, not just that the song is currently
  // downloaded to the device since the device might delete the song in the queue to conserve space eventually".
  // So a cached song keeps its Download icon; only a kept copy (or a file of the listener's own) removes it, and the
  // ring is the listener's own download, not the queue caching the song to play it.
  const [exporting,setExporting] = useState(false);
  if (importedTrack(track)) return null;
  const browser = window.AirwaveNative?.docker;
  const offerKeep = browser || (!(onMp3 && androidExport()) && !(kept || cache?.kept));
  const saving = cache?.saving ?? null;
  const busy = saving !== null;
  const p = saving ? Math.max(0, Math.min(100, Math.round(saving.progress))) : 0;
  const mp3 = `Download ${track.title} as MP3`;
  return <>
    {onMp3 && <button className="iconbtn rowdl" type="button" aria-label={mp3} title={mp3}
      disabled={exporting} aria-busy={exporting || undefined} onClick={async () => {
        setExporting(true);
        try { await onMp3(track); } finally { setExporting(false); }
      }}><Glyph name="download" size={14} /></button>}
    {offerKeep && <button className="iconbtn rowdl" type="button" onClick={() => onDownload(track)} disabled={browser && busy}
      aria-label={onMp3 ? `Keep ${track.title} offline` : browser ? mp3 : `Download ${track.title}`}
      title={busy ? (p > 0 ? `Downloading, ${p}%` : 'Downloading') : onMp3 ? 'Keep offline' : browser ? 'Download MP3' : 'Download'} aria-busy={busy || undefined}
      data-progress={busy || undefined} data-moving={(saving !== null && (saving.indeterminate || p === 0)) || undefined}
      style={busy ? ({ '--dl': String(p) } as CSSProperties) : undefined}>
      <Glyph name={onMp3 ? 'offline' : 'download'} size={14} />
    </button>}
  </>;
}

/**
 * PLAY-DISC-001 (owner, 2026-11-19): one Play button for every list (Discover, Saved, Radio). A 40px
 * circle in a 44px target; light blue when the song plays at once (ready, local, a live station).
 * The triangle sits 1px right of the box centre, because a triangle's visual centre is left of its
 * box's. `playing` shows Pause in the same disc.
 */
export function PlayDisc({ ready, local, playing, onPlay, label, title, size = 16, className, ring }: { ready?: boolean; local?: boolean; playing?: boolean; onPlay: () => void; label: string; title?: string; size?: number; className?: string; ring?: { progress: number; moving: boolean } | null }) {
  const showRing = !!ring && !ready && !playing;
  return (
    <button
      className={`iconbtn playbtn${className ? ` ${className}` : ''}`}
      type="button"
      data-ready={ready || undefined}
      data-local={local || undefined}
      data-playing={playing || undefined}
      data-progress={showRing || undefined}
      data-moving={(showRing && ring!.moving) || undefined}
      style={showRing ? ({ '--dl': String(ring!.progress) } as CSSProperties) : undefined}
      aria-pressed={playing === undefined ? undefined : playing}
      onClick={onPlay}
      aria-label={label}
      title={title ?? label}
    >
      <Glyph name={playing ? 'pause' : 'play'} size={size} className={playing ? undefined : 'playbtn__tri'} />
    </button>
  );
}

/**
 * ALBUM-PLAY-STATE-001 (owner, 2026-11-21): "The play album button should start in black and white and only become
 * blue once all songs on the album are downloaded, have an outline around the play album button as well". One Play
 * button for a whole list (an album, a saved album, an artist's songs): neutral with a blue ring filled to the share
 * of its songs on this device, solid blue once every one is.
 */
/** Share the queue meter's readiness rules, but only redraw navigation on whole-song changes. */
export function usePreloadedCount(tracks: readonly Track[], cacheOf: (key: string) => CardCache | null) {
  const local = new Set(tracks.filter(isLocalTrack).map(t => t.key));
  const keys = tracks.map(t => t.key);
  return Number(useListSnapshot(() => readySources.withSnapshot(() => String(listPlayState(keys, cacheOf, k => local.has(k)).done))));
}

export function useListProgress(tracks: readonly Track[], cacheOf: ((key: string) => CardCache | null) | null) {
  const local = new Set(tracks.filter(isLocalTrack).map((t) => t.key));
  const keys = tracks.map(t => t.key);
  return JSON.parse(useListSnapshot(() => readySources.withSnapshot(() => JSON.stringify(listPlayState(keys, cacheOf, k => local.has(k)))))) as ReturnType<typeof listPlayState>;
}

export function ListPlayButton({ tracks, className, label, title, disabled, onClick, children, cacheOf: given, list }: { list?:string|null; tracks: readonly Track[]; className: string; label: string; title?: string; disabled?: boolean; onClick: () => void; children: ReactNode; cacheOf?: ((key: string) => CardCache | null) | undefined }) {
  const fromApp = useContext(CardCacheContext);
  const s = useListProgress(tracks, given ?? fromApp);
  const control = useQueueControl(undefined, onClick, list);
  const action = control.playing ? label.replace(/^Play\b/, 'Pause') : label;
  const words = s.ready ? 'every song downloaded' : `${s.done} of ${s.total} song${s.total === 1 ? '' : 's'} downloaded`;
  return (
    <button className={`${className} listplay`} type="button" disabled={disabled} onClick={control.press} aria-label={action} aria-pressed={control.playing}
      aria-description={words + ' · ' + s.progress + '%'} data-percent={s.progress}
      title={`${control.playing ? action : title ?? label} — ${words}`} data-ready={s.ready || undefined} data-progress={!s.ready || undefined} data-moving={s.moving || undefined}
      style={s.ready ? undefined : ({ '--dl': String(s.progress) } as CSSProperties)}>
      {control.playing ? <Glyph name="pause" size={14} /> : children}
    </button>
  );
}

/** The native click works for mouse and touch. SwipeLi cancels swipes in capture.
 * Keep the actual Play button accessible and leave every other control independent. */
export function playOnRowClick(play: () => void) {
  return (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.detail > 1 || !(e.target instanceof Element)) return;
    if (!e.currentTarget.contains(e.target) || e.target.closest(
      'button,a,input,select,textarea,label,summary,[contenteditable="true"],[role="button"],[role="link"],[role="menu"],[role="dialog"],.rec__savemenu,.track__savemenu',
    )) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && selection.anchorNode && e.currentTarget.contains(selection.anchorNode)) return;
    play();
  };
}

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState, PlaylistSummary, RecItem, SavedItem, TasteSummary, Track } from './api';
import { Art } from './Art';
import { RadioRefreshGlyph } from './RadioGlyphs';
import { artistOf } from './util';
import { favArtistsStore } from './fav-artists-store';
import { artistReleases, discoveryPool, latestPicks, moodPicks, playlistPool } from './engine/quick-picks';
import './quick-picks.css';

type Player = { playingKey: string | null; onPick: (t: Track) => void; enqueue?: boolean };
type Props = Player & {
  lists: PlaylistSummary[]; saved: SavedItem[] | null; mood: MoodManualState | null;
  discoveries?: RecItem[]; taste?: TasteSummary | null;
  follow: boolean; heard: ReadonlySet<string>; blocked: ReadonlySet<string>;
};

function Grid({ title, detail, empty, rows, busy, refresh, playingKey, onPick, enqueue, releases, newSongs }: Player & {
  newSongs?: ReadonlySet<string>;
  title: string; detail: string; empty: string; rows: Track[]; busy: boolean; refresh: () => void; releases?: boolean;
}) {
  return <section className="pick-grid" aria-label={title} aria-busy={busy}>
    <header>
      <div><h2>{title}</h2><p aria-live="polite">{detail}</p></div>
      <button className="iconbtn pick-grid__refresh" type="button" aria-label={'Refresh ' + title}
        title={'Refresh ' + title} onClick={refresh} disabled={busy}><RadioRefreshGlyph size={19} /></button>
    </header>
    {rows.length ? <div className="pick-grid__songs">
      {rows.map(t => {
        const artist = artistOf(t), playing = t.key === playingKey;
        return <button type="button" key={t.key} className="pick-song" aria-current={playing || undefined}
          aria-label={enqueue ? `Queue ${t.title} by ${artist} next` : `Play ${t.title} by ${artist} first in Now playing`}
          title={t.title + ' · ' + artist} onClick={() => onPick(t)}>
          <span className="pick-song__cover">
            <Art src={t.artwork} size={120} />
            {newSongs?.has(t.key) && <span className="pick-song__year">New</span>}
            {releases && t.release?.date && <span className="pick-song__year">{t.release.date.slice(0, 4)}</span>}
            <span className="pick-song__play"><Glyph name="play" size={14} /></span>
          </span>
          <strong>{t.title}</strong><span className="pick-song__artist">{artist}</span>
        </button>;
      })}
    </div> : <p className="pick-grid__empty" role="status">{busy ? 'Finding songs…' : empty}</p>}
  </section>;
}

function SavedPicks({ lists, saved, mood, follow, blocked, heard, discoveries, taste, ...player }: Props) {
  const pool = useMemo(() => playlistPool(lists, saved).filter(t => !blocked.has(t.key)), [lists, saved, blocked]);
  const fresh = useMemo(() => discoveryPool(discoveries ?? [], saved, heard, blocked),
    [discoveries, saved, heard, blocked]);
  const freshKeys = useMemo(() => new Set(fresh.map(t => t.key)), [fresh]);
  const [rows, setRows] = useState<Track[]>([]);
  const [round, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const last = useRef({ round: 0, rows: [] as Track[] });
  const signature = follow ? JSON.stringify([mood?.mode, mood?.blank, mood?.genres.map(g => g.key), mood?.leading, mood?.confidence]) : '';
  useEffect(() => {
    let live = true;
    setBusy(!!pool.length || !!fresh.length);
    setFailed(false);
    const previous = last.current.round !== round ? last.current.rows : [];
    const score = () => void moodPicks(pool, previous, follow, round, fresh).then(next => {
      if (live) { last.current = { round, rows: next }; setRows(next); }
    }, () => { if (live) { setFailed(true); setRows(pool.slice(0, 9)); } })
      .finally(() => { if (live) setBusy(false); });
    // Coalesce discovery progress and genre enrichment before scoring the library.
    const timer = window.setTimeout(score, fresh.length && previous.length === 0 ? 180 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [pool, fresh, round, follow, signature, taste]);
  const moodLabel = follow && !failed && (mood?.genres?.map(g => g.label).join(' · ') || mood?.leading?.join(' · '));
  const source = rows.some(t => freshKeys.has(t.key)) ? (pool.length ? 'Playlists & discoveries' : 'Discoveries') : 'Your playlists';
  return <Grid {...player} title="Quick picks" rows={rows} newSongs={freshKeys} busy={busy} refresh={() => refresh(n => n + 1)}
    detail={moodLabel ? source + ' · ' + moodLabel : source}
    empty="Save a playlist or listen to music to get quick picks." />;
}

function ArtistPicks({ heard, blocked, ...player }: Player & Pick<Props, 'heard' | 'blocked'>) {
  const stars = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.get);
  const [round, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState<Track[]>([]);
  const shown = useRef<Track[]>([]);
  // Capture listening history for each request. Playing a tile must not reshuffle the grid.
  const filters = useRef({ heard, blocked });
  filters.current = { heard, blocked };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const previous = shown.current;
    const omit = new Set([...filters.current.heard, ...filters.current.blocked]);
    setFailed(false);
    setBusy(!!stars.length);
    const update = (songs: Track[]) => {
      if (signal.aborted) return;
      const picks = latestPicks(songs, previous, omit, stars.length);
      if (picks.length) setRows(picks);
    };
    void artistReleases(stars, round, signal, update).then(songs => {
      if (signal.aborted) return;
      shown.current = latestPicks(songs, previous, omit, stars.length);
      setRows(shown.current);
    }, () => { if (!signal.aborted) setFailed(true); }).finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [stars, round]);
  return <Grid {...player} title="New from starred artists" releases rows={rows.filter(t => !blocked.has(t.key))}
    busy={busy} refresh={() => {
      if (!stars.length) void favArtistsStore.reload();
      else refresh(n => n + 1);
    }}
    detail={failed ? 'Couldn’t check releases. Try refreshing.' : 'Latest releases you haven’t played'}
    empty={stars.length ? 'No unheard releases found. Try refreshing.' : 'Star an artist to see their new music here.'} />;
}

export function QuickPicks({ heard, ...props }: Props) {
  return <div className="discover-picks">
    <SavedPicks {...props} heard={heard} />
    <ArtistPicks heard={heard} blocked={props.blocked} playingKey={props.playingKey} onPick={props.onPick} enqueue={props.enqueue} />
  </div>;
}

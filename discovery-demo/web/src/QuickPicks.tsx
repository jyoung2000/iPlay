import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState, PlaylistSummary, SavedItem, Track } from './api';
import { Art } from './Art';
import { RadioRefreshGlyph } from './RadioGlyphs';
import { artistOf } from './util';
import { favArtistsStore } from './fav-artists-store';
import { artistReleases, latestPicks, moodPicks, playlistPool } from './engine/quick-picks';
import './quick-picks.css';

type Player = { playingKey: string | null; onPick: (t: Track) => void };
type Props = Player & {
  lists: PlaylistSummary[]; saved: SavedItem[] | null; mood: MoodManualState | null;
  follow: boolean; heard: ReadonlySet<string>; blocked: ReadonlySet<string>;
};

function Grid({ title, detail, empty, rows, busy, refresh, playingKey, onPick, releases }: Player & {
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
          aria-label={'Play ' + t.title + ' by ' + artist + ' first in Now playing'}
          title={t.title + ' · ' + artist} onClick={() => onPick(t)}>
          <span className="pick-song__cover">
            <Art src={t.artwork} size={120} />
            {releases && t.release?.date && <span className="pick-song__year">{t.release.date.slice(0, 4)}</span>}
            <span className="pick-song__play"><Glyph name="play" size={14} /></span>
          </span>
          <strong>{t.title}</strong><span className="pick-song__artist">{artist}</span>
        </button>;
      })}
    </div> : <p className="pick-grid__empty" role="status">{busy ? 'Finding songs…' : empty}</p>}
  </section>;
}

function SavedPicks({ lists, saved, mood, follow, blocked, ...player }: Omit<Props, 'heard'>) {
  const pool = useMemo(() => playlistPool(lists, saved).filter(t => !blocked.has(t.key)), [lists, saved, blocked]);
  const [rows, setRows] = useState<Track[]>([]);
  const [round, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const last = useRef({ round: 0, rows: [] as Track[] });
  const signature = follow ? JSON.stringify([mood?.mode, mood?.blank, mood?.genres.map(g => g.key), mood?.leading]) : '';
  useEffect(() => {
    let live = true;
    setBusy(!!pool.length);
    setFailed(false);
    const previous = last.current.round !== round ? last.current.rows : [];
    void moodPicks(pool, previous, follow, round).then(next => {
      if (live) { last.current = { round, rows: next }; setRows(next); }
    }, () => { if (live) { setFailed(true); setRows(pool.slice(0, 9)); } })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [pool, round, follow, signature]);
  const moodLabel = follow && !failed && (mood?.genres?.map(g => g.label).join(' · ') || mood?.leading?.join(' · '));
  return <Grid {...player} title="Quick picks" rows={rows} busy={busy} refresh={() => refresh(n => n + 1)}
    detail={moodLabel ? 'Your playlists · ' + moodLabel : 'From your saved playlists'}
    empty="Add songs to a saved playlist to get quick picks." />;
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
      const picks = latestPicks(songs, previous, omit);
      if (picks.length) setRows(picks);
    };
    void artistReleases(stars, round, signal, update).then(songs => {
      if (signal.aborted) return;
      shown.current = latestPicks(songs, previous, omit);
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
    <SavedPicks {...props} />
    <ArtistPicks heard={heard} blocked={props.blocked} playingKey={props.playingKey} onPick={props.onPick} />
  </div>;
}

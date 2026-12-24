import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState, PlaylistSummary, RecItem, SavedItem, TasteSummary, Track } from './api';
import { Art } from './Art';
import { RadioRefreshGlyph } from './RadioGlyphs';
import { artistOf } from './util';
import { favArtistsStore } from './fav-artists-store';
import { outsideGrid, releaseArtists, artistGrid, type ArtistGrid, artistReleases, discoveryPool, moodPicks, selectPicks, fillPicks, pickLibrary, searchChoices } from './engine/quick-picks';
import './quick-picks.css';

type Player = { playingKey: string | null; onPick: (t: Track) => void; enqueue?: boolean };
type Props = Player & {
  onQuickRows?: (rows:Track[])=>void;
  onArtistRows?: (rows:Track[])=>void;
  lists: PlaylistSummary[]; saved: SavedItem[] | null; mood: MoodManualState | null;
  manual?:Track[]; discoveries?: RecItem[]; taste?: TasteSummary | null;
  follow: boolean; heard: ReadonlySet<string>; blocked: ReadonlySet<string>;
};

function Grid({ title, detail, empty, rows, busy, refresh, playingKey, onPick, enqueue, releases, newSongs, suggestions }: Player & {
  newSongs?: ReadonlySet<string>; suggestions?: ReadonlySet<string>;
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
            {suggestions?.has(t.key) && <span className="pick-song__year">Pick</span>}
            {releases && !suggestions?.has(t.key) && t.release?.date && <span className="pick-song__year">{t.release.date.slice(0, 4)}</span>}
            <span className="pick-song__play"><Glyph name="play" size={14} /></span>
          </span>
          <strong>{t.title}</strong><span className="pick-song__artist">{artist}</span>
        </button>;
      })}
    </div> : <p className="pick-grid__empty" role="status">{busy ? 'Finding songs…' : empty}</p>}
  </section>;
}

// Report the tiles that actually made it onto the screen. Ignore transient
// scoring results and repeated renders with the same track keys.
function useGridPreload(rows: Track[], publish?: (rows:Track[])=>void) {
  const signature=JSON.stringify(rows.map(t=>t.key));
  const latest=useRef(rows);
  latest.current=rows;
  useEffect(()=>{
    if(!publish)return;
    const timer=window.setTimeout(()=>publish(latest.current),220);
    return ()=>window.clearTimeout(timer);
  },[signature,publish]);
  useEffect(()=>()=>publish?.([]),[publish]);
}

function SavedPicks({ other, current, reveal, onQuickRows, lists, saved, mood, follow, blocked, heard, discoveries, manual=[], ...player }: Props & {other:Track[];current:{current:Track[]};reveal:boolean}) {
  const pool = useMemo(() => pickLibrary(lists,saved,manual,blocked), [lists,saved,manual,blocked]);
  const fresh = useMemo(() => discoveryPool(discoveries ?? [], saved, heard, blocked),
    [discoveries, saved, heard, blocked]);
  const reserve=useMemo(()=>(discoveries??[]).map(row=>row.track).filter(t=>!blocked.has(t.key)),[discoveries,blocked]);
  const freshKeys = useMemo(() => new Set(fresh.map(t => t.key)), [fresh]);
  const [rows, setRows] = useState<Track[]>([]);
  const [round, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const last = useRef({ round: 0, rows: [] as Track[] });
  // QUICK-PICKS-MANUAL-REFRESH-001: after the first paint only the Refresh button rebuilds this
  // grid, so background queue growth never keeps requesting and downloading new pick songs.
  const liveInputs = useRef({ pool, fresh, reserve, manual, blocked });
  liveInputs.current = { pool, fresh, reserve, manual, blocked };
  const ready = rows.length > 0 || pool.length > 0 || fresh.length > 0 || reserve.length > 0 || manual.length > 0;
  useEffect(() => {
    if (round === 0 && !ready) return;
    const { pool, fresh, reserve, manual, blocked } = liveInputs.current;
    let live = true;
    setBusy(!!pool.length || !!fresh.length);
    setFailed(false);
    const previous = last.current.round !== round ? current.current : [];
    const complete=(picks:Track[])=>fillPicks(picks,[],reserve,previous,round,manual);
    const instant=complete(fillPicks(selectPicks(pool,previous,()=>0),pool,fresh,previous,round,manual));
    setRows(current=>current.length===9 && round===last.current.round && current.every(t=>!blocked.has(t.key)) ? current : instant);
    const score = () => void moodPicks(pool, previous, follow, round, fresh,manual).then(next => {
      if (live) { const full=complete(next);last.current = { round, rows: full }; setRows(full); }
    }, () => { if (live) { setFailed(true); setRows(instant); } })
      .finally(() => { if (live) setBusy(false); });
    // Start scoring alongside the artist lookup. Ignore results from older requests.
    score();
    return () => { live = false; };
  }, [ready, round]);
  // Give real artist releases first choice. Fill holes from the remaining
  // library and discoveries before publishing either rows or preloads.
  const displayed=useRef(-1);
  const visible=useMemo(()=>{
    if(!reveal)return [];
    const available=outsideGrid(other);
    if(displayed.current===round && current.current.length===9 &&
        current.current.every(t=>available(t)&&!blocked.has(t.key)))return current.current;
    const kept = displayed.current === round ? current.current.filter(t=>!blocked.has(t.key)&&available(t)) : [];
    const picks = [...kept,...rows.filter(outsideGrid(kept)).filter(t=>!blocked.has(t.key)&&available(t))].slice(0,9);
    if(picks.length===9)return picks;
    return fillPicks(picks,pool.filter(available),reserve.filter(available),
      current.current,round,manual);
  },[rows,other,blocked,pool,reserve,current,round,manual,reveal]);
  useEffect(()=>{current.current=visible;displayed.current=last.current.round},[current,visible,round]);
  useGridPreload(visible,onQuickRows);
  const moodLabel = follow && !failed && (mood?.genres?.map(g => g.label).join(' · ') || mood?.leading?.join(' · '));
  const source = manual.length?'Your choices & discoveries':visible.some(t => freshKeys.has(t.key)) ? (pool.length ? 'Playlists & discoveries' : 'Discoveries') : 'Your playlists';
  return <Grid {...player} title="Quick picks" rows={visible} newSongs={freshKeys} busy={busy || (!reveal && ready)} refresh={() => refresh(n => n + 1)}
    detail={moodLabel ? source + ' · ' + moodLabel : source}
    empty="Save a playlist or listen to music to get quick picks." />;
}

function useArtistPicks({ onArtistRows, heard, blocked, manual=[], lists, saved, discoveries=[], playingKey, onPick, enqueue }: Props, quick:{current:Track[]}) {
  const stars = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.get);
  const status = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.status);
  const retried = useRef(false);
  const [round, refresh] = useState(0);
  const published = useRef<{round:number; grid:ArtistGrid}>({round:0,grid:{rows:[],suggestions:new Set()}});
  const [catalog,setCatalog] = useState<{request:string; songs:Track[]; failed:boolean}>();
  const library = useMemo(() => pickLibrary(lists,saved,manual,blocked), [lists,saved,manual,blocked]);
  const {artists, source} = useMemo(() =>
    releaseArtists(stars, stars.length ? [] : library, discoveries, heard, blocked),
    [stars, library, discoveries, heard, blocked]);
  const inputs = useRef({heard,blocked,artists,manual,discoveries,library,source});
  inputs.current = {heard,blocked,artists,manual,discoveries,library,source};
  // Do not consume the first round on an empty queue. If there is a full
  // local pair, neither grid needs to wait for a slow provider to answer.
  const haveInput=!!(library.length || discoveries.length || artists.length);
  const [graceElapsed,setGraceElapsed]=useState(false);
  useEffect(()=>{
    if(!haveInput || graceElapsed)return;
    const timer=window.setTimeout(()=>setGraceElapsed(true),250);
    return ()=>window.clearTimeout(timer);
  },[haveInput,graceElapsed]);
  // A late favorite list can fill missing tiles, but growing a queue must not
  // restart a catalog request on every song, or shuffle an already full grid.
  const request = JSON.stringify([round, source, stars.map(a=>[a.name,a.pageId,a.deezerId])]);
  const result = catalog?.request === request ? catalog : undefined;
  const selection = useMemo(()=>{
    const last = published.current;
    const refreshing = round !== last.round;
    const held = refreshing ? undefined : last.grid;
    const previous = refreshing ? last.grid.rows : [];
    const candidate = artistGrid(inputs.current, quick.current, round, result?.songs ?? [], held, previous);
    const complete = candidate.rows.length===9;
    const immediate = complete && (source==='favorites' ? !candidate.suggestions.size : status!=='loading' || source==='library');
    // Give both grids the same short grace period. Keep the last set while a
    // manual refresh is in progress, then commit one combined batch.
    const done = !!result || (!artists.length && status!=='loading');
    const show = done || (!refreshing && (graceElapsed || immediate));
    const grid = show ? candidate : last.grid;
    return {grid, show, needsCatalog: !done && artists.length>0 && status!=='loading' && (!show || !complete)};
  },[round, result, quick, graceElapsed, artists, source, status, heard, blocked, discoveries, library, manual]);
  useEffect(()=>{
    if(selection.show) published.current = {round,grid:selection.grid};
  },[selection,round]);
  useEffect(() => {
    if (status === 'ready') retried.current = false;
    if (status !== 'error') return;
    const retry = () => void favArtistsStore.reload();
    const timer = retried.current ? undefined : window.setTimeout(() => {
      retried.current = true;
      retry();
    }, 5000);
    window.addEventListener('online', retry);
    return () => { window.clearTimeout(timer); window.removeEventListener('online', retry); };
  }, [status]);
  const busy = selection.needsCatalog;
  useEffect(() => {
    if (!busy) return;
    const {artists,manual} = inputs.current;
    const controller = new AbortController();
    const {signal} = controller;
    let batch:Track[]=[];
    const finish = (failed=false) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      controller.abort();
      setCatalog({request, songs:batch, failed});
    };
    const timer = window.setTimeout(()=>finish(true),25000);
    const collect = (songs:Track[])=>{
      if(signal.aborted) return;
      batch = songs;
      if (songs.length < 9) return;
      const grid = artistGrid(inputs.current,quick.current,round,songs);
      if (grid.rows.length===9 && !grid.suggestions.size &&
        new Set(grid.rows.map(artistOf)).size>=Math.min(9,artists.length)) finish();
    };
    void artistReleases(artists,round,signal,collect,manual)
      .then(songs=>{batch=songs;finish()},()=>finish(true));
    return ()=>{window.clearTimeout(timer);controller.abort()};
  }, [busy,request,round,quick]);
  const {rows,suggestions} = selection.grid;
  const visible = useMemo(()=>rows.filter(t=>!blocked.has(t.key)),[rows,blocked]);
  useGridPreload(visible,onArtistRows);
  const detail = suggestions.size ? 'New to you · Includes unheard picks'
    : status === 'error' ? 'Couldn’t load favorites. Tap refresh to retry.'
    : result?.failed && !rows.length ? 'Couldn’t check releases. Try refreshing.'
    : source === 'favorites' ? 'Latest releases you haven’t played'
    : source === 'library' ? 'Based on your saved songs, searches and listening'
    : artists.length ? 'Artists in your queue until you choose favorites' : 'Latest releases you haven’t played';
  return {visible,reveal:graceElapsed||visible.length>0,grid:<Grid playingKey={playingKey} onPick={onPick} enqueue={enqueue} title="New from favorite artists"
    releases rows={visible} suggestions={suggestions} busy={busy || (!visible.length && status === 'loading')}
    refresh={() => { if (status === 'error' || !stars.length) void favArtistsStore.reload(); refresh(n => n + 1); }}
    detail={visible.length && visible.length < 9 ? visible.length+' of 9 · '+detail : detail}
    empty={artists.length ? 'No unheard releases found. Try refreshing.' : 'Favorite an artist or save a song to get started.'} />};
}

export function QuickPicks({ heard, ...props }: Props) {
  const choices=useSyncExternalStore(searchChoices.subscribe,searchChoices.get);
  const manual=useMemo(()=>[...choices,...(props.manual??[])].filter(t=>!props.blocked.has(t.key)),[choices,props.manual,props.blocked]);
  const quick=useRef<Track[]>([]);
  const {visible,grid,reveal}=useArtistPicks({...props,manual,heard},quick);
  return <div className="discover-picks">
    <SavedPicks {...props} other={visible} current={quick} reveal={reveal} manual={manual} heard={heard} />
    {grid}
  </div>;
}

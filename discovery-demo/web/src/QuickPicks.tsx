import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState, PlaylistSummary, RecItem, SavedItem, TasteSummary, Track } from './api';
import { Art } from './Art';
import { RadioRefreshGlyph } from './RadioGlyphs';
import { artistOf } from './util';
import { favArtistsStore } from './fav-artists-store';
import { outsideGrid, releaseArtists, knownReleases, artistReleases, discoveryPool, latestPicks, moodPicks, selectPicks, fillPicks, pickLibrary, searchChoices } from './engine/quick-picks';
import { listeningId } from './engine/session';
import './quick-picks.css';

type Player = { playingKey: string | null; onPick: (t: Track) => void; enqueue?: boolean };
type Props = Player & {
  onQuickRows?: (rows:Track[])=>void;
  onArtistRows?: (rows:Track[])=>void;
  lists: PlaylistSummary[]; saved: SavedItem[] | null; mood: MoodManualState | null;
  manual?:Track[]; discoveries?: RecItem[]; taste?: TasteSummary | null;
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
    const picks=rows.filter(t=>!blocked.has(t.key)&&available(t));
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
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [suggested,setSuggested]=useState(false);
  const [rows, setRows] = useState<Track[]>([]);
  const shown = useRef<Track[]>([]);
  const session = listeningId();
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
  const initial=useMemo(()=>{
    if(round || rows.length===9 || !discoveries.length)return [];
    const available=outsideGrid([...library,...quick.current,...rows]);
    const reserve=discoveries.map(r=>r.track).filter(t=>available(t)&&!heard.has(t.key)&&!blocked.has(t.key)&&!t.radio_station);
    if(!reserve.length)return [];
    const known=latestPicks(knownReleases(artists,discoveries).filter(available),[],new Set([...heard,...blocked]),artists.length,session,manual);
    // If we can't infer any local favorites yet, let the initial favorites
    // read finish before committing to unrelated queue songs.
    if(!graceElapsed && !rows.length) {
      if(status==='loading' && (source==='queue' || !known.length))return [];
      if(source==='favorites' && known.length<9)return [];
    }
    const local=[...rows,...fillPicks(known,[],reserve,[],0,manual)].slice(0,9);
    // Reserve enough distinct recordings for the other side of the pair.
    const remaining=fillPicks([],[...quick.current,...library],reserve.filter(outsideGrid(local)),[],0,manual);
    if(local.length===9 && remaining.length===9)return local;
    if(!graceElapsed)return [];
    const size=Math.min(local.length,Math.floor((local.length+remaining.length)/2));
    return size>rows.length?local.slice(0,size):[];
  },[round,rows,discoveries,library,heard,blocked,artists,session,manual,graceElapsed,source,status,quick]);
  const localReady=initial.length>0;
  useEffect(()=>{
    if(!localReady)return;
    shown.current=initial;
    setRows(initial);
    setSuggested(true);
  },[localReady,initial]);
  const ready=artists.length>0 && (round>0 || (status!=='loading' && rows.length<9 && initial.length<9));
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
  useEffect(() => {
    if(!ready) { setBusy(false); return; }
    const {artists,heard,blocked,manual,discoveries,library,source} = inputs.current;
    const omit = new Set([...heard, ...blocked]);
    const previous = shown.current;
    // On a refresh the other grid stays exactly as displayed. On cold start, the
    // artist grid gives Quick picks' saved, searched and seed picks first choice so a
    // saved playlist song is never pulled out of Quick picks; both still split the
    // remaining queue songs instead of showing the same nine in both grids.
    const available=outsideGrid(round ? quick.current : library);
    const known = knownReleases(artists, discoveries).filter(available);
    const controller = new AbortController();
    const {signal} = controller;
    const choose=(songs:Track[])=>{
      // Prefer the artist catalogue over the same recent queue songs that
      // mood scoring can put in Quick picks. Use known releases to fill gaps.
      const candidates=songs.filter(available);
      const select=(pool:Track[])=>latestPicks(pool,previous,omit,artists.length,session+round,manual);
      const releases=select(candidates);
      return releases.length===9?releases:select([...candidates,...known]);
    };
    let batch=choose([]);
    // FAVORITE-ARTISTS-FULL-9-001: a sparse release catalogue (or a slow provider
    // timeout) must still fill all nine tiles in one painted batch from unheard
    // discoveries, labelled New to you, rather than settling on two tiles.
    const reserve=discoveries.map(x=>x.track).filter(t=>!omit.has(t.key)&&!t.radio_station&&available(t));
    const show=(picks:Track[], allowReserve=source!=='favorites')=>{
      // While favorites are still being checked, never dilute the grid with queue picks; once the
      // release check finishes (even with a sparse catalogue) fill every missing tile at once.
      const filled=allowReserve&&reserve.length?fillPicks(picks,[],reserve,previous,round,manual):picks;
      // Split a short cold-start catalogue so it cannot consume both grids.
      const size=source==='queue'&&!round ? Math.ceil(new Set(reserve.map(t=>t.key)).size/2) : 9;
      if(!round && shown.current.length===9)return;
      const next=round ? filled.slice(0,size) : [
        ...shown.current,...filled.filter(outsideGrid([...quick.current,...shown.current])),
      ].slice(0,Math.max(size,shown.current.length));
      setSuggested(next.length>picks.length);
      shown.current=next;
      setRows(next);
    };
    setFailed(false);
    // Keep the last full grid during refresh. Do not repaint and reorder it for
    // every response from a different artist, or cap the finished grid at three.
    if(!previous.length && batch.length===9)show(batch,false);
    const partial=window.setTimeout(()=>{if(!signal.aborted&&!shown.current.length&&artists.length===1&&batch.length)show(batch,false)},750);
    if(source==='queue'&&!round&&batch.length===9){window.clearTimeout(partial);setBusy(false);return}
    setBusy(true);
    const finish=(error=false)=>{
      if(signal.aborted)return;
      controller.abort();
      window.clearTimeout(timer);window.clearTimeout(partial);
      if(batch.length||!round)show(batch,true);
      setFailed(error&&!batch.length);
      setBusy(false);
    };
    const timer=window.setTimeout(()=>finish(true),25000);
    const collect=(songs:Track[])=>{
      if(signal.aborted)return;
      batch=choose(songs);
      if(batch.length===9&&new Set(batch.map(artistOf)).size>=Math.min(9,artists.length))finish();
    };
    void artistReleases(artists,round,signal,collect,manual)
      .then(songs=>{collect(songs);finish()},()=>finish(true));
    return ()=>{window.clearTimeout(timer);window.clearTimeout(partial);controller.abort()};
  }, [ready, round]);
  const haveQuick=library.length>0 || discoveries.length>0 || quick.current.length>0;
  const visible=useMemo(()=>(haveQuick || graceElapsed ? (localReady?initial:rows) : [])
    .filter(t=>!blocked.has(t.key)),[rows,initial,localReady,blocked,haveQuick,graceElapsed]);
  useGridPreload(visible,onArtistRows);
  const detail = status === 'error' ? 'Couldn’t load favorites. Tap refresh to retry.'
    : failed && !rows.length ? 'Couldn’t check releases. Try refreshing.'
    : suggested || localReady ? 'New to you · Includes unheard queue picks'
    : source === 'favorites' ? 'Latest releases you haven’t played'
    : source === 'library' ? 'Based on your saved songs, searches and listening'
    : artists.length ? 'Artists in your queue until you choose favorites' : 'Latest releases you haven’t played';
  return {visible,reveal:graceElapsed||visible.length>0,grid:<Grid playingKey={playingKey} onPick={onPick} enqueue={enqueue} title="New from favorite artists"
    releases rows={visible} busy={busy || (!visible.length && status === 'loading')}
    refresh={() => { if (status === 'error' || !stars.length) void favArtistsStore.reload(); refresh(n => n + 1); }}
    detail={detail}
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

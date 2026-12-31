import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState, PlaylistSummary, RecItem, SavedItem, TasteSummary, Track } from './api';
import { Art } from './Art';
import { ARTIST_TITLE, PickGridFrame, QUICK_TITLE } from './QuickPicksSkeleton';
import { artistOf } from './util';
import { favArtistsStore } from './fav-artists-store';
import { recommendationGuard } from './engine/recommendation-guard';
import { guest, guestPicks, readyGrids, rememberGuestPicks } from './engine/guest-start';
import { warmer } from './engine/warm-shell';
import { queueAudio } from './engine/queue-audio';
import { localLibrary } from './engine/local-audio';
import { outsideGrid, releaseArtists, artistGrid, type ArtistGrid, artistReleases, discoveryPool, moodPicks, selectPicks, fillPicks, pickLibrary, searchChoices, gridAlternatives, pairReady, pickYear } from './engine/quick-picks';

type Player = { playingKey: string | null; onPick: (t: Track) => void; enqueue?: boolean };
type Props = Player & {
  pending?: boolean;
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
  return <PickGridFrame title={title} detail={detail} busy={busy} count={rows.length} refresh={refresh} empty={empty}>
      {rows.map(t => {
        const artist = artistOf(t), playing = t.key === playingKey;
        const year = releases && pickYear(t);
        return <button type="button" key={t.key} className="pick-song" aria-current={playing || undefined}
          aria-label={enqueue ? `Queue ${t.title} by ${artist} next` : `Play ${t.title} by ${artist} first in Now playing`}
          title={t.title + ' · ' + artist}
          onPointerDown={()=>warmer().warm(t)} onFocus={()=>warmer().warm(t)}
          onPointerEnter={event=>{if(event.pointerType==='mouse')warmer().warm(t)}}
          onClick={() => onPick(t)}>
          <span className="pick-song__cover">
            <Art src={t.artwork} size={120} />
            {newSongs?.has(t.key) && <span className="pick-song__year">New</span>}
            {year && <span className="pick-song__year">{year}</span>}
            <span className="pick-song__play"><Glyph name="play" size={14} /></span>
          </span>
          <strong>{t.title}</strong><span className="pick-song__artist">{artist}</span>
        </button>;
      })}
  </PickGridFrame>;
}

// Report the tiles that actually made it onto the screen. Ignore transient
// scoring results and repeated renders with the same track keys.
function useGridPreload(rows: Track[], publish?: (rows:Track[])=>void) {
  const signature=JSON.stringify(rows.map(t=>t.key));
  const latest=useRef(rows);
  latest.current=rows;
  useEffect(()=>{
    if(!publish)return;
    if(latest.current.length===9){publish(latest.current);return}
    const timer=window.setTimeout(()=>publish(latest.current),220);
    return ()=>window.clearTimeout(timer);
  },[signature,publish]);
  // Admin publishes the last grids actually displayed, even after leaving
  // Discover. An unlinked device keeps its usual preload lifetime.
  useEffect(()=>()=>{if (!window.AirwaveNative?.linked) publish?.([])},[publish]);
}

function SavedPicks({ library:pool, allowed, other, current, reveal, extras, onQuickRows, lists, saved, mood, follow, blocked, heard, discoveries, manual=[], pending, ...player }: Props & {library:Track[];allowed: (t:Track)=>boolean;other:Track[];current:{current:Track[]};reveal:boolean;extras:Track[]}) {
  const fresh = useMemo(() => discoveryPool(discoveries ?? [], saved, heard, blocked),
    [discoveries, saved, heard, blocked]);
  const reserve=useMemo(()=>(discoveries??[]).map(row=>row.track).filter(t=>!blocked.has(t.key)),[discoveries,blocked]);
  const freshKeys = useMemo(() => new Set([...fresh,...extras].map(t => t.key)), [fresh, extras]);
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
    const free=outsideGrid(other);
    const available=(t:Track)=>free(t)&&allowed(t);
    if(displayed.current===round && current.current.length===9 &&
        current.current.every(t=>available(t)&&!blocked.has(t.key)))return current.current;
    const kept = displayed.current === round ? current.current.filter(t=>!blocked.has(t.key)&&available(t)) : [];
    const picks = [...kept,...rows.filter(outsideGrid(kept)).filter(t=>!blocked.has(t.key)&&available(t))].slice(0,9);
    if(picks.length===9)return picks;
    return fillPicks(picks,pool.filter(available),[...reserve,...extras].filter(available),
      current.current,round,manual);
  },[rows,other,blocked,pool,reserve,current,round,manual,reveal,extras,allowed]);
  useEffect(()=>{current.current=visible;displayed.current=last.current.round},[current,visible,round]);
  useGridPreload(visible,onQuickRows);
  const moodLabel = follow && !failed && (mood?.genres?.map(g => g.label).join(' · ') || mood?.leading?.join(' · '));
  const source = manual.length?'Your choices & discoveries':visible.some(t => freshKeys.has(t.key)) ? (pool.length ? 'Playlists & discoveries' : 'Discoveries') : 'Your playlists';
  return <Grid {...player} title={QUICK_TITLE} rows={visible} newSongs={freshKeys} busy={busy || !reveal || (!!pending && visible.length < 9)}
    refresh={() => refresh(n => n + 1)}
    detail={moodLabel ? source + ' · ' + moodLabel : source}
    empty="Save a playlist or listen to music to get quick picks." />;
}

function useArtistPicks({ onArtistRows, heard, blocked, manual=[], discoveries=[], playingKey, onPick, enqueue, pending,
  library, stars, allowed }: Props & {library:Track[]; stars:ReturnType<typeof favArtistsStore.get>; allowed:(t:Track)=>boolean},
  quick:{current:Track[]}) {
  const status = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.status);
  const retried = useRef(false);
  const [round, refresh] = useState(0);
  const published = useRef<{round:number; grid:ArtistGrid}>({round:0,grid:{rows:[],suggestions:new Set()}});
  const [catalog,setCatalog] = useState<{request:string; songs:Track[]; alternatives:Track[]; failed:boolean}>();
  const {artists, source} = useMemo(() =>
    releaseArtists(stars, stars.length ? [] : library, discoveries, heard, blocked),
    [stars, library, discoveries, heard, blocked]);
  const inputs = useRef({heard,blocked,artists,manual,discoveries,library,source});
  inputs.current = {heard,blocked,artists,manual,discoveries,library,source};
  // Do not consume the first round on an empty queue. If there is a full
  // local pair, neither grid needs to wait for a slow provider to answer.
  const haveInput=!!(library.length || discoveries.length || artists.length);
  const [graceElapsed,setGraceElapsed]=useState(false);
  // A short guest queue needs a handful of catalog tracks to fill both
  // grids. Give the concurrent artist reads time to supply them before
  // falling back to a split queue if the provider stalls.
  const awaitSupplement=source==='queue' && discoveries.length>=9 && discoveries.length<18;
  useEffect(()=>{
    if(!haveInput || graceElapsed)return;
    const timer=window.setTimeout(()=>setGraceElapsed(true),awaitSupplement?3500:status==='loading'?250:700);
    return ()=>window.clearTimeout(timer);
  },[haveInput,graceElapsed,status,awaitSupplement]);
  // A late favorite list can fill missing tiles, but growing a queue must not
  // restart a catalog request on every song, or shuffle an already full grid.
  const request = JSON.stringify([round, source, stars.map(a=>[a.name,a.pageId,a.deezerId])]);
  const result = catalog?.request === request ? catalog : undefined;
  const selection = useMemo(()=>{
    const last = published.current;
    const refreshing = round !== last.round;
    const held = refreshing ? undefined : last.grid;
    const previous = refreshing ? last.grid.rows : [];
    const extras = gridAlternatives(inputs.current,result?.alternatives??[]);
    const candidate = artistGrid(inputs.current, quick.current, round, result?.songs ?? [], held, previous,extras);
    const complete = pairReady(inputs.current,quick.current,candidate,extras);
    const immediate = complete && (source==='favorites' ? !candidate.suggestions.size : status!=='loading' || source==='library');
    // Give both grids the same short grace period. Keep the last set while a
    // manual refresh is in progress, then commit one combined batch.
    const done = !!result || (!artists.length && status!=='loading');
    const show = done || (!refreshing && (graceElapsed || immediate));
    const grid = show ? candidate : {...last.grid, rows:last.grid.rows.filter(allowed)};
    return {grid, show, extras, needsCatalog: !done && artists.length>0 && status!=='loading' && (!show || !complete)};
  },[round, result, quick, graceElapsed, artists, source, status, heard, blocked, discoveries, library, manual, allowed]);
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
    let batch:Track[]=[], alternatives:Track[]=[];
    const finish = (failed=false) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      controller.abort();
      setCatalog({request, songs:batch, alternatives, failed});
    };
    const timer = window.setTimeout(()=>finish(true),25000);
    const collect = (songs:Track[], reserves:Track[])=>{
      if(signal.aborted) return;
      batch = songs;
      alternatives = reserves;
      const input=inputs.current;
      const extras=gridAlternatives(input,reserves);
      const grid=artistGrid(input,quick.current,round,songs,round===published.current.round?published.current.grid:undefined,[],extras);
      if (!pairReady(input,quick.current,grid,extras)) return;
      // Keep waiting for the real release batch on a manual refresh or when
      // we have explicit favorites. A guest can use the page tracks at once.
      if ((!round && input.source==='queue') || (!grid.suggestions.size &&
        new Set(grid.rows.map(artistOf)).size>=Math.min(9,artists.length))) finish();
    };
    void artistReleases(artists,round,signal,collect,manual)
      .then(songs=>{batch=songs;finish()},()=>finish(true));
    return ()=>{window.clearTimeout(timer);controller.abort()};
  }, [busy,request,round,quick]);
  const {rows,suggestions} = selection.grid;
  const visible = useMemo(()=>rows.filter(t=>!blocked.has(t.key)).map(t=>{
    if (pickYear(t)) return t;
    const year=pickYear(t,discoveries.find(row=>row.track.key===t.key)?.characteristics?.release_year);
    return year ? {...t,release:{date:year,precision:'year' as const,kind:'track',source:t.provider}} : t;
  }),[rows,blocked,discoveries]);
  useGridPreload(visible,onArtistRows);
  const detail = suggestions.size ? 'New to you · Includes unheard picks'
    : status === 'error' ? 'Couldn’t load favorites. Tap refresh to retry.'
    : result?.failed && !rows.length ? 'Couldn’t check releases. Try refreshing.'
    : source === 'favorites' ? 'Latest releases you haven’t played'
    : source === 'library' ? 'Based on your saved songs, searches and listening'
    : artists.length ? 'Artists in your queue until you choose favorites' : 'Latest releases you haven’t played';
  return {visible,extras:selection.extras,reveal:selection.show||visible.length>0,grid:<Grid playingKey={playingKey} onPick={onPick} enqueue={enqueue} title={ARTIST_TITLE}
    releases rows={visible} busy={busy || (visible.length < 9 && (!selection.show || status === 'loading' || !!pending))}
    refresh={() => { if (status === 'error' || !stars.length) void favArtistsStore.reload(); refresh(n => n + 1); }}
    detail={visible.length && visible.length < 9 ? visible.length+' of 9 · '+detail : detail}
    empty={artists.length ? 'No unheard releases found. Try refreshing.' : 'Favorite an artist or save a song to get started.'} />};
}

// Guests use only session-verified files, including any of their own
// discoveries that finished since startup. Never fill an empty tile with
// an unverified catalog recommendation or request one on Refresh.
function GuestPicks({ discoveries, blocked, onQuickRows, onArtistRows, playingKey, onPick, enqueue, pending }: Props) {
  const [selected,setSelected]=useState(()=>guestPicks()??{quick:[],artists:[]});
  const [revision,update]=useState(0);
  useEffect(()=>{
    const refresh=()=>update(n=>n+1);
    const off=queueAudio.subscribe(refresh);
    const unsubscribe=localLibrary.subscribe(refresh);
    refresh();
    return ()=>{off();unsubscribe();};
  },[]);
  const queue=useMemo(()=>(discoveries??[]).map(r=>r.track),[discoveries]);
  const playable=(t:Track)=>{
    if (blocked.has(t.key)) return false;
    const url=queueAudio.readyUrl(t);
    return !!url && localLibrary.verified(url);
  };
  // A full pair only needs the eighteen visible file checks. Probe the
  // remaining queue lazily when a tile goes missing or Refresh is tapped.
  const pair=useMemo(()=>readyGrids({...selected,queue},playable),[selected,queue,blocked,revision]);
  // Published guest rows still need verification in the active session.
  const checking=useMemo(()=>{
    if(pair.quick.length===9 && pair.artists.length===9)return [];
    return [...selected.quick,...selected.artists,...queue.slice(0,18)].flatMap(t=>{
      if (blocked.has(t.key)) return [];
      const url=queueAudio.sourceHint(t);
      if (!url) return [];
      const state=localLibrary.status(url);
      return state==='unknown'||state==='running'||(state==='ready'&&!localLibrary.verified(url)) ? [url] : [];
    });
  },[selected,queue,pair,blocked,revision]);
  const [timedOut,timeout]=useState(false);
  const hasChecks=checking.length>0;
  useEffect(()=>{
    if(!hasChecks){timeout(false);return;}
    const limit=window.setTimeout(()=>timeout(true),8000);
    return ()=>window.clearTimeout(limit);
  },[hasChecks]);
  useEffect(()=>{if(checking.length && !timedOut)localLibrary.observe(checking)},[checking,timedOut]);
  const loading=!!pending || (hasChecks && !timedOut);
  useGridPreload(pair.quick,onQuickRows);
  useGridPreload(pair.artists,onArtistRows);
  const rotate=(side:keyof typeof pair)=>{
    const other=side==='quick'?'artists':'quick';
    const previous=pair[side];
    const fresh=outsideGrid([...previous,...pair[other]]);
    const rows:Track[]=[];
    for (const t of queue) {
      if (rows.length===9) break;
      if (fresh(t) && playable(t) && outsideGrid(rows)(t)) rows.push(t);
    }
    rows.push(...[...previous.slice(1),...previous.slice(0,1)].slice(0,9-rows.length));
    const next={...pair,[side]:rows};
    rememberGuestPicks(next);
    setSelected(next);
  };
  const common={playingKey,onPick,enqueue,empty:'Songs will appear here as they finish loading.'};
  const detail=(rows:Track[])=>rows.length ? 'Guest picks · Ready to play' : 'Guest picks';
  return <div className="discover-picks">
    <Grid {...common} title={QUICK_TITLE} rows={pair.quick} busy={loading && pair.quick.length < 9} detail={detail(pair.quick)} refresh={()=>rotate('quick')} />
    <Grid {...common} title={ARTIST_TITLE} releases rows={pair.artists} busy={loading && pair.artists.length < 9} detail={detail(pair.artists)} refresh={()=>rotate('artists')} />
  </div>;
}

export function QuickPicks(props:Props) {
  return guest() ? <GuestPicks {...props} /> : <PersonalPicks {...props} />;
}

function PersonalPicks({ heard, ...props }: Props) {
  const choices=useSyncExternalStore(searchChoices.subscribe,searchChoices.get);
  const manual=useMemo(()=>[...choices,...(props.manual??[])].filter(t=>!props.blocked.has(t.key)),[choices,props.manual,props.blocked]);
  const stars=useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.get);
  const allowed=useMemo(()=>recommendationGuard(manual,stars),[manual,stars]);
  const library=useMemo(()=>pickLibrary(props.lists,props.saved,manual,props.blocked).filter(allowed),
    [props.lists,props.saved,manual,props.blocked,allowed]);
  const discoveries=useMemo(()=>props.discoveries?.filter(row=>allowed(row.track)),[props.discoveries,allowed]);
  const quick=useRef<Track[]>([]);
  const {visible,extras,grid,reveal}=useArtistPicks({...props,discoveries,manual,heard,library,stars,allowed},quick);
  return <div className="discover-picks">
    <SavedPicks {...props} library={library} allowed={allowed} discoveries={discoveries} other={visible} extras={extras} current={quick} reveal={reveal} manual={manual} heard={heard} />
    {grid}
  </div>;
}

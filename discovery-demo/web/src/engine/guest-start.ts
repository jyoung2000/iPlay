import type { RecResult, Track } from '../api';
import { hubRequest } from './downloads';
import { receiveSources, requestSources, shareable } from './hub-sources';
import { outsideGrid, pickYear } from './quick-picks';
import { playbackRows } from './queue-context';
import { localLibrary } from './local-audio';
import { readyMemo } from './ready-memo';
import { readySources } from './ready-source';
import { clearStoppedAt } from './session';
import type { Store } from './store';

export type GuestSelection = {queue:Track[]; quick:Track[]; artists:Track[]};
type Starter = GuestSelection & {sources:[string,string][]};
const visited = 'guest_start_seen';
const guest = () => typeof window !== 'undefined' && window.AirwaveNative?.docker &&
  !window.AirwaveNative.linked && window.AirwaveNative.hubMode === 'guest';

// Send song labels and public identifiers only. Docker checks the admin's
// own files again, including songs that finished while the tab was hidden.
export function guestOffer(selection:GuestSelection, hint:(track:Track)=>string|null) {
  const sources = new Map<string,string>();
  const songs = (tracks:Track[],limit:number) => tracks
    .filter(t => String(t.provider)!=='imported' && !t.radio_station).slice(0,limit).map(t=>{
      const source = hint(t);
      if (shareable(source)) sources.set(t.key,source);
      const {key,title,provider,id,platform_id,artist,artists,album,duration,explicit} = t;
      const artwork = t.artwork?.split(/[?#]/)[0];
      return {key,title,provider,id,platform_id,artist,artists,album,duration,explicit,artwork,
        release:{date:t.release?.date || pickYear(t)}, url:shareable(t.url)?t.url:undefined};
    });
  return { enabled:true, queue:songs(selection.queue,1000), quick:songs(selection.quick,9),
    artists:songs(selection.artists,9), sources:[...sources] };
}

type Grids = Pick<GuestSelection,'quick'|'artists'>;
let grids:Grids | undefined;
let guestStore:Store | undefined;
export function guestPicks() { return guest() ? grids : undefined; }
export function refreshGuestPicks(side:keyof Grids) {
  if (!grids) return;
  grids[side]=[];
  const kept=guestStore?.peek<Partial<Record<keyof Grids,string[]>>>('guest_start_grids');
  if (kept) void guestStore?.put('guest_start_grids',{...kept,[side]:null});
}

// When a tile was evicted since publication, fill only from other confirmed
// files. Divide a small pool fairly and never use a song on both grids.
function readyGrids({queue,quick,artists}:GuestSelection):Grids {
  const pair = {quick:quick.slice(0,9), artists:artists.filter(outsideGrid(quick)).slice(0,9)};
  for (const song of queue) {
    if (pair.quick.length===9 && pair.artists.length===9) break;
    if (!outsideGrid([...pair.quick,...pair.artists])(song)) continue;
    (pair.quick.length<=pair.artists.length ? pair.quick : pair.artists).push(song);
  }
  return pair;
}

export async function installGuestStart(store:Store, offer?:Starter) {
  if (!guest()) return;
  grids=undefined;
  guestStore=store;
  const first = !store.peek(visited);
  const fresh = first && !store.peek('last_result') && !store.seeds().length && !store.feedback().length &&
    !store.peek('queue_playlist') && !store.peek('playlists') && !store.peek('hub_cursor_v1');
  const sources = new Map((offer?.sources ?? []).filter(([key,url])=>key && shareable(url)));
  const previous=store.peek<RecResult>('last_result');
  // Older tabs recorded a visit even when Safari suspended the initial
  // request. Recover a never-loaded automatic queue once, preserving its
  // rows. Don't replace a starter the guest has already received or edited.
  const cold = !store.peek('guest_start_grids') && previous?.phase==='final' && !previous.sample && previous.items.length>0 &&
    !previous.items.some(r=>r.added || r.pickedFirst || r.queuedAfter) && !readyMemo.size() &&
    !store.seeds().length && !store.feedback().length && !store.peek('queue_playlist') &&
    !store.peek('playlists') && !store.peek('hub_cursor_v1');
  if ((fresh || cold) && offer && sources.size) {
    const confirmed = (t:Track)=>sources.has(t.key);
    const queue = offer.queue.filter(confirmed);
    const quick = offer.quick.filter(confirmed);
    const artists = offer.artists.filter(confirmed);
    const items = playbackRows(queue.length ? queue : [...quick,...artists.filter(outsideGrid(quick))]);
    if (items.length) {
      if (cold && previous) {
        const included=new Set(items.map(row=>row.track.key));
        for (const row of previous.items) if (!included.has(row.track.key)) items.push({...row, rank:items.length+1});
      }
      const result:RecResult = {phase:'final',items,count:items.length,asked:items.length,
        sources:{},audio:{},timings:{},transfer:{},saved_at:Date.now()/1000};
      grids=readyGrids({queue,quick,artists});
      await store.putBatch([['last_result',result],[visited,true],
        ['guest_start_grids',{quick:grids.quick.map(t=>t.key),artists:grids.artists.map(t=>t.key)}]]);
      // This is already a fresh queue. Don't immediately auto-clear it on
      // mount using the previous, stalled session's hour-old idle marker.
      clearStoppedAt(localStorage);
    }
  }
  // A returning guest may have cleared or edited the queue. Renew access
  // to matching files without importing another queue or replacing the grids.
  if (first && !grids) await store.put(visited,true);
  if (!sources.size || !guest()) return;
  const keys=new Set((store.peek<RecResult>('last_result')?.items??[]).map(row=>row.track.key));
  if (!grids && offer && keys.size) {
    const kept=store.peek<Record<keyof Grids,string[] | null>>('guest_start_grids');
    if (kept) {
      const ready=new Map([...offer.queue,...offer.quick,...offer.artists].filter(t=>sources.has(t.key)).map(t=>[t.key,t]));
      const restore=(side:keyof Grids)=>(kept[side]??[]).map(k=>ready.get(k)).filter((t): t is Track=>!!t);
      grids=readyGrids({quick:restore('quick'),artists:restore('artists'),queue:offer.queue.filter(t=>keys.has(t.key)&&ready.has(t.key))});
      if (!kept.quick) grids.quick=[];
      if (!kept.artists) grids.artists=[];
    }
  }
  for (const t of [...(grids?.quick??[]),...(grids?.artists??[])]) keys.add(t.key);
  const pairs=[...sources].filter(([key])=>keys.has(key));
  localLibrary.acceptGuestFiles(pairs.map(([,url])=>url));
  // The hub map covers the first 1,000 rows. The source hints also cover
  // grid songs returned outside the queue. Neither grants server access.
  requestSources('@guest');
  receiveSources('@guest',{cachedSources:pairs});
  readySources.rememberMany(pairs.map(([key,url])=>({key,url})));
}

export async function startGuest() {
  if (!guest()) return;
  let timer:number | undefined;
  try {
    const [engine,offer] = await Promise.all([
      import('./runtime').then(({startLocal})=>startLocal()),
      Promise.race([hubRequest<Starter>('guest-start').catch(()=>undefined),
        new Promise<undefined>(resolve=>{timer=window.setTimeout(resolve,6000)})]),
    ]);
    // A timeout means the initial visit is still pending, unlike a valid
    // empty offer from an admin who hasn't enabled guest sharing.
    if (offer) await installGuestStart(engine.store,offer);
  } finally { window.clearTimeout(timer); }
}

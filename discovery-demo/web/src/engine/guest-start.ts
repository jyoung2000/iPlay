import type { RecItem, RecResult, Track } from '../api';
import { hubRequest } from './downloads';
import { buildFeedback2 } from './engine';
import { recommendationGuard } from './recommendation-guard';
import { receiveSources, requestSources, shareable } from './hub-sources';
import { outsideGrid, pickYear } from './quick-picks';
import { playbackRows } from './queue-context';
import { localLibrary } from './local-audio';
import { readySources } from './ready-source';
import { clearStoppedAt } from './session';
import type { Store } from './store';

export type GuestSelection = {queue:Track[]; quick:Track[]; artists:Track[]};
type Starter = GuestSelection & {sources:[string,string][]};
const visited = 'guest_start_seen';
export const guest = () => typeof window !== 'undefined' && window.AirwaveNative?.docker &&
  !window.AirwaveNative.linked && window.AirwaveNative.hubMode === 'guest';

// An unavailable private database should not block an authorized guest
// offer. Never write temporary data back over a browser's existing library.
export let temporaryGuest = false;
export async function temporaryGuestStore(error:unknown) {
  if (!guest()) throw error;
  const {Store, MemoryBackend} = await import('./store');
  temporaryGuest = true;
  return Store.open(new MemoryBackend());
}

// Send song labels and public identifiers only. Docker checks the admin's
// own files again, including songs that finished while the tab was hidden.
export function guestOffer(selection:GuestSelection, hint:(track:Track)=>string|null) {
  const sources = new Map<string,string>();
  const allowed = recommendationGuard([]);
  const songs = (tracks:Track[],limit:number) => tracks
    .filter(t => String(t.provider)!=='imported' && !t.radio_station && allowed(t)).slice(0,limit).map(t=>{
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
// Confirmations belong to this page's cookie and expire on a new offer.
// A persisted URL or a song with just a preview cannot suppress initial discovery.
let confirmedQueue=new Map<string,string>();
let starterRows=new Set<string>();
let requested=false;
const explicit=(row:RecItem)=>!!(row.added || row.pickedFirst || row.queuedAfter || row.found);
function usingStarter() {
  return guest() && !!confirmedQueue.size && guestStore?.peek(visited)==='installed' &&
    !guestStore.peek('queue_playlist') && !guestStore.peek('hub_cursor_v1') &&
    !guestStore.peek<RecResult>('last_result')?.sample;
}

export function guestDiscoveryRequested() {
  if (guest()) requested=true;
}

export function guestQueueReady(heard?:ReadonlySet<string>,current?:string|null) {
  if (requested || !usingStarter()) return false;
  return !!guestStore?.peek<RecResult>('last_result')?.items.some(({track})=>{
    if (track.key===current || heard?.has(track.key)) return false;
    const url=confirmedQueue.get(track.key);
    return url && localLibrary.verified(url);
  });
}

// A returning guest can have hundreds of automatically appended catalog
// rows. Keep the stored result intact, including any requested order, but
// don't send cold rows to the player or preloader on each visit. Restrict
// only the initial snapshot, so explicit discoveries still appear normally.
export function guestQueueItems(rows:RecItem[]) {
  if (!usingStarter()) return rows;
  const anchors=new Set(rows.map(r=>r.queuedAfter).filter(Boolean));
  const visible=rows.filter(row=>{
    const key=row.track.key;
    if (!starterRows.has(key) || explicit(row) || anchors.has(key)) return true;
    const url=confirmedQueue.get(key);
    return !!url && localLibrary.verified(url);
  });
  return visible.length===rows.length ? rows : visible.map((r,i)=>({...r,rank:i+1}));
}
export function rememberGuestPicks(next:Grids) {
  if (!guest()) return;
  grids=next;
  if (guestStore?.peek('guest_start_grids')) void guestStore.put('guest_start_grids',{
    quick:next.quick.map(t=>t.key),artists:next.artists.map(t=>t.key),
  });
}

// When a tile was evicted since publication, fill only from other confirmed
// files. Divide a small pool fairly and never use a song on both grids.
export function readyGrids({queue,quick,artists}:GuestSelection, eligible:(t:Track)=>boolean=()=>true):Grids {
  const pair:Grids={quick:[],artists:[]};
  for(const side of ['quick','artists'] as const) {
    for(const t of side==='quick'?quick:artists) {
      if (pair[side].length===9) break;
      if (eligible(t) && outsideGrid([...pair.quick,...pair.artists])(t)) pair[side].push(t);
    }
  }
  for (const song of queue) {
    if (pair.quick.length===9 && pair.artists.length===9) break;
    if (!eligible(song) || !outsideGrid([...pair.quick,...pair.artists])(song)) continue;
    (pair.quick.length<=pair.artists.length ? pair.quick : pair.artists).push(song);
  }
  // A publisher may have shared just one shelf, or one shelf may
  // survive an eviction. Split it without inventing a catalog result.
  const large=pair.quick.length>pair.artists.length ? pair.quick : pair.artists;
  const small=large===pair.quick ? pair.artists : pair.quick;
  if (!small.length && large.length>1) small.push(...large.splice(Math.ceil(large.length/2)));
  return pair;
}

export async function installGuestStart(store:Store, offer?:Starter) {
  if (!guest()) return;
  grids=undefined;
  confirmedQueue=new Map();
  starterRows=new Set();
  requested=false;
  guestStore=store;
  const seen = store.peek<boolean | 'kept' | 'cleared' | 'installed'>(visited);
  const sources = new Map((offer?.sources ?? []).filter(([key,url])=>key && shareable(url)));
  const previous=store.peek<RecResult>('last_result');
  // Older browsers recorded a visit even for an empty offer. A stored URL
  // is only a hint, possibly belonging to an expired cookie. Look at actual
  // queue rows, session-confirmed files and guest choices instead.
  const keptGrids=store.peek<Record<keyof Grids,string[]|null>>('guest_start_grids');
  const automatic = previous?.phase==='final' && previous.items.some(r=>!explicit(r));
  // After the operator publishes a completely different offer, its
  // predecessor can otherwise block the new one forever. A missing row
  // from a known offer is a removal, not permission to restore that row.
  const prior=store.peek<string[]>('guest_start_offer') ?? [...(keptGrids?.quick??[]),...(keptGrids?.artists??[])];
  const replaced=seen==='installed' && automatic && !store.seeds().length && !!sources.size &&
    !previous.items.some(r=>sources.has(r.track.key)) && !prior.some(key=>sources.has(key));
  const eligible = (typeof seen!=='string'||replaced) && !store.peek('queue_playlist') && !store.peek('hub_cursor_v1') && !previous?.sample;
  const fresh = !previous?.items?.length && !keptGrids && !store.seeds().length;
  if (eligible && (fresh || automatic) && offer && sources.size) {
    const events=store.feedback();
    const feedback=buildFeedback2(events,Date.now()/1000);
    const allowed = recommendationGuard(store.seeds());
    const confirmed = (t:Track)=>allowed(t) && sources.has(t.key) && !feedback.hidden.has(t.key) && !feedback.excluded.has(t.key);
    const queue = offer.queue.filter(confirmed);
    const quick = offer.quick.filter(confirmed);
    const artists = offer.artists.filter(confirmed);
    const offered = queue.length ? queue : [...quick,...artists.filter(outsideGrid(quick))];
    if (offered.length) {
      // Give older guest sessions the same ready pool once, even when
      // discovery already found a few files. Keep their rows and tap order.
      const current=previous?.items??[];
      const personal=!!keptGrids || events.length>0 || store.seeds().length>0 || !!store.peek<unknown[]>('playlists')?.length ||
        current.some(explicit);
      const preserveOrder=personal || current.some(r=>sources.has(r.track.key) || localLibrary.verified(readySources.get(r.track.key) ?? ''));
      const additions=playbackRows(offered.filter(outsideGrid(current.map(r=>r.track))));
      const items=(preserveOrder ? [...current,...additions] : [...additions,...current]).map((r,i)=>({...r,rank:i+1}));
      const result:RecResult = {sources:{},audio:{},timings:{},transfer:{},...previous,
        phase:'final',items,count:items.length,asked:items.length,saved_at:Date.now()/1000};
      const batch:[string,unknown][]=[['last_result',result],[visited,'installed']];
      if (!keptGrids && !personal) {
        grids=readyGrids({queue,quick,artists});
        batch.push(['guest_start_grids',{quick:grids.quick.map(t=>t.key),artists:grids.artists.map(t=>t.key)}]);
      }
      await store.putBatch(batch);
      // This is already a fresh queue. Don't immediately auto-clear it on
      // mount using the previous, stalled session's hour-old idle marker.
      try { clearStoppedAt(localStorage); } catch { /* Access itself can throw in private tabs. */ }
    }
  }
  // A returning guest may have cleared or edited the queue. Renew access
  // to matching files without importing another queue or replacing the grids.
  if (eligible && previous?.items?.length && !automatic && !keptGrids) {
    await store.put(visited,'kept');
  }
  if (!sources.size || !guest()) return;
  const keys=new Set((store.peek<RecResult>('last_result')?.items??[]).map(row=>row.track.key));
  confirmedQueue=new Map([...sources].filter(([key])=>keys.has(key)));
  if (usingStarter() && !store.seeds().length) {
    starterRows=new Set(keys);
    const published=[...sources.keys()];
    if (!store.peek('guest_start_offer') || replaced) await store.put('guest_start_offer',published);
  }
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

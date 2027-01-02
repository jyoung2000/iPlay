import { hubRequest } from './downloads';
import { receiveSources, requestSources, type SourceUpdate } from './hub-sources';
import { listeningId } from './session';
import { editOrder, readOrder } from './linked-order';
import { playbackHistory, sharedWindow, windowKeys } from './shared-preload';
import { SyncRetry } from './sync-retry';
import { startedOnRecord, unionHeard } from './shuffle-order';
import type { Track } from '../api';
import type { NativeSong } from './media-native';

export function carQueueSnapshot(library:string, tracks:Track[], song:(t:Track)=>NativeSong,
    feedback:ReadonlySet<string>, cleared:boolean, discover=false) {
  const order=readOrder(library);
  const shuffle=order.shuffle ?? (order.keys.length>0);
  let heard=discover || shuffle ? unionHeard(feedback,startedOnRecord()) : new Set<string>();
  // Only 500 rows fit in the car bridge. Choose that slice after projecting
  // the committed cursor. A local history filter can otherwise trim away the
  // server's actual next song even before anyone has pressed Play.
  const plan = discover && !cleared && !order.pending ? sharedWindow(library) : null;
  if (plan && plan.orderVersion === order.version && plan.target) {
    const ahead = windowKeys(plan).slice(0,500);
    const byKey = new Map(tracks.map(track => [track.key,track]));
    if (ahead.every(k => byKey.has(k))) {
      const selected = new Set(ahead);
      // The server already deduplicated this window against listening history.
      // Old device-only starts would cause PlayQueue to skip even its second
      // row. Preserve history outside the projection and the live native round.
      heard = playbackHistory(heard, ahead);
      const rest = tracks.filter(track => !selected.has(track.key));
      const spare = 500 - ahead.length;
      const remaining = spare ? [...rest.filter(t => !heard.has(t.key)), ...rest.filter(t => heard.has(t.key))] : [];
      tracks = [...ahead.map(k => byKey.get(k)!), ...remaining.slice(0,spare)];
    }
  }
  // A full bridge window must leave space for fresh rows appended behind old plays.
  // Drop only as much history as necessary, retaining the order of the remaining rows.
  let excess = tracks.length - 500;
  const window = excess > 0 ? tracks.filter(t => {
    if (excess <= 0 || !heard.has(t.key)) return true;
    excess--;
    return false;
  }) : tracks;
  const linkedQueue=window.slice(0,500).map(t=>{
    const row=song(t);
    return heard.has(t.key) ? {...row,heard:true} : row;
  });
  return {linkedQueue,linkedLibrary:library,linkedDiscover:discover,
    ...(order.version || order.pending ? {linkedShuffle:shuffle} : {}),
    ...(cleared?{linkedQueueCleared:true}:{})};
}

type Info = {connected:boolean;library:string;preload:boolean;automatic?:boolean;session?:string};
type Session = {automatic:boolean;session:string}&SourceUpdate;
function automatic(library:string) {
  try { return localStorage.getItem('jplay.auto-sync.'+library)!=='off'; } catch { return false; }
}

/** The hidden page owns the existing LocalApi. It may sync only while the phone
 * page isn't answering. Never start another store or duplicate an active sync. */
export class ServiceSync {
  private foreground=false;
  private busy=false;
  private library='';
  private queued=false;
  private shuffle?:string[];
  private orderVersion=0;
  private queueRev=0;
  private deliveredWindow='';
  private pendingClear='';
  private readonly retry=new SyncRetry();
  constructor(private sync:()=>Promise<{changed:boolean;conflicts:string[];queueCleared?:boolean;queueChanged?:boolean;queueRev?:number;queuePending?:boolean}>, private refresh:(cleared:boolean,keys:string[],library:string)=>Promise<void>) {}
  observe(state:{pageLive?:boolean;handoff?:{session?:string};linkedShuffleKeys?:string[];queueRev?:number;queueResetRev?:number;queueOrderVersion?:number;syncRefresh?:boolean}) {
    const tookOwnership=this.foreground&&state.pageLive===false;
    this.foreground=state.pageLive!==false;
    if(this.foreground){this.retry.reset();this.pendingClear=''}
    // A foreground sync already wrote the shared LocalApi store. The next
    // server reply can be empty even when the car still has an older list.
    if(tookOwnership)this.library='';
    const id=state.handoff?.session;
    if (id && /^[A-Za-z0-9_-]{1,96}$/.test(id)) {
      try { localStorage.setItem('jplay.listening-id',id); } catch { /* storage is optional */ }
    }
    const newerQueue=Math.max(state.queueRev??0,state.queueResetRev??0)>(this.library?this.queueRev:0);
    const newerOrder=(state.queueOrderVersion??0)>(this.library?this.orderVersion:0);
    if(!this.foreground && (state.syncRefresh||newerQueue||newerOrder||state.linkedShuffleKeys)){
      if(Array.isArray(state.linkedShuffleKeys))this.shuffle=state.linkedShuffleKeys;
      void this.tick(true);
      return false;
    }
    return tookOwnership;
  }
  /** Both calls here are native preference reads only. The saved source hints
   * reach the background queue before its first automatic download pass. */
  async bootstrap(){
    const info=await hubRequest<Info>('info');
    if (!info.connected || !info.library) return;
    const current=await hubRequest<Session>('session-control',{
      bootstrap:true,library:info.library,automatic:automatic(info.library),session:listeningId()
    });
    if (!info.preload || info.automatic===false || current.automatic===false || !automatic(info.library)) {
      requestSources('');
      return;
    }
    requestSources(info.library);
    receiveSources(info.library,current);
    // Paired APKs predating playback handoff lack a session and server-side queue
    // policy. Register their opt-in without waiting for the first catalog sync.
    if(!info.session) void hubRequest('queue-work',{library:info.library,automatic:true,preload:true}).catch(()=>{});
  }
  async tick(urgent=false) {
    if(this.foreground)return;
    if(this.busy){if(urgent)this.queued=true;return}
    this.retry.cancel();
    this.busy=true;
    try {
      const info=await hubRequest<Info>('info');
      if (!info.connected || !info.library || info.automatic===false || !automatic(info.library)) {
        this.shuffle=undefined;
        this.pendingClear='';
        return;
      }
      if(this.pendingClear!==info.library)this.pendingClear='';
      if(this.shuffle){
        editOrder(info.library,this.shuffle,false);
        this.shuffle=undefined;
      }
      if(this.foreground)return;
      const result=await this.sync();
      if(this.foreground)return;
      if(result.queueCleared)this.pendingClear=info.library;
      if(result.queuePending){this.retry.schedule(null,()=>void this.tick());return}
      const order=readOrder(info.library);
      // A handoff can move the playhead without editing the queue. Redeliver
      // changed positions while ignoring server-only readiness updates.
      const plan = sharedWindow(info.library);
      const cursor = plan ? JSON.stringify([plan.current, plan.keys.slice(0,500)]) : '';
      // The cursor belongs to the store. Track what the native player actually
      // received separately, including edits already acknowledged by the phone.
      const unchanged=!result.changed && !result.queueChanged && this.library===info.library &&
        this.orderVersion===order.version && this.queueRev===(result.queueRev??0) && this.deliveredWindow===cursor;
      const blocked=result.conflicts.includes('queue') || (result.conflicts.length && result.queueRev===undefined && !result.queueChanged);
      if(!this.pendingClear && (blocked || unchanged)){this.retry.reset();return}
      const current=await hubRequest<Info>('info');
      if (this.foreground || !current.connected || current.library!==info.library || current.automatic===false || !automatic(info.library)) return;
      const latest=readOrder(info.library);
      await this.refresh(!!this.pendingClear,latest.keys,info.library);
      this.pendingClear='';
      this.library=info.library;
      this.deliveredWindow=cursor;
      this.orderVersion=latest.version;
      this.queueRev=result.queueRev??0;
      this.retry.reset();
    } catch(error) {
      // Re-deliver even on a no-op reply if the preceding refresh failed.
      this.library='';
      if(!this.foreground)this.retry.schedule(error,()=>void this.tick());
    }
    finally {
      this.busy=false;
      if(this.queued){this.queued=false;void this.tick()}
    }
  }
}

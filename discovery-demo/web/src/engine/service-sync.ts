import { hubRequest } from './downloads';
import { receiveSources, requestSources, type SourceUpdate } from './hub-sources';
import { listeningId } from './session';
import { editOrder, readOrder } from './linked-order';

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
  constructor(private sync:()=>Promise<{changed:boolean;conflicts:string[];queueCleared?:boolean;queueChanged?:boolean;queueRev?:number}>, private refresh:(cleared:boolean,keys:string[],library:string)=>Promise<void>) {}
  observe(state:{pageLive?:boolean;handoff?:{session?:string};linkedShuffleKeys?:string[];queueRev?:number;queueResetRev?:number;queueOrderVersion?:number}) {
    const tookOwnership=this.foreground&&state.pageLive===false;
    this.foreground=state.pageLive!==false;
    // A foreground sync already wrote the shared LocalApi store. The next
    // server reply can be empty even when the car still has an older list.
    if(tookOwnership)this.library='';
    const id=state.handoff?.session;
    if (id && /^[A-Za-z0-9_-]{1,96}$/.test(id)) {
      try { localStorage.setItem('jplay.listening-id',id); } catch { /* storage is optional */ }
    }
    if(!this.foreground && (state.queueRev||state.queueResetRev||state.queueOrderVersion||state.linkedShuffleKeys)){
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
    this.busy=true;
    try {
      const shuffle=this.shuffle;
      this.shuffle=undefined;
      const info=await hubRequest<Info>('info');
      if (this.foreground || !info.connected || !info.library || info.automatic===false || !automatic(info.library)) return;
      if(shuffle)editOrder(info.library,shuffle,false);
      const result=await this.sync();
      const order=readOrder(info.library);
      // Shared shuffle has its own version, independent of queue contents.
      const unchanged=!result.changed && this.library===info.library && this.orderVersion===order.version;
      const blocked=result.conflicts.includes('queue') || (result.conflicts.length && result.queueRev===undefined && !result.queueChanged);
      if (this.foreground || (!result.queueCleared && (blocked || unchanged))) return;
      const current=await hubRequest<Info>('info');
      if (this.foreground || !current.connected || current.library!==info.library || current.automatic===false) return;
      await this.refresh(!!result.queueCleared,order.keys,info.library);
      this.library=info.library;
      this.orderVersion=order.version;
    } catch { /* Retry with the next interval. Playback and the local queue remain available. */ }
    finally {
      this.busy=false;
      if(this.queued){this.queued=false;void this.tick()}
    }
  }
}

import type { RepeatMode } from '../util';

export interface PlayOrder {
  session:string; shuffle:boolean; repeat:RepeatMode;
  order:string[]; heard:string[]; list?:string;
}
export type Progress = {key:string; playing:boolean; positionMs:number; durationMs:number};
export type Handoff = PlayOrder & Progress & {updatedAt:number;track?:import('../api').Track};
type Request = {library:string;client:string;compact:boolean;since:number;action:'claim'|'update'|'poll'|'clear';recoverClaim?:true;point?:Progress&PlayOrder};
export type HandoffReply = {ok:boolean; own:boolean; accepted:boolean; revision:number; serverTime:number; point:Handoff|null};

/** A playback point contains a bounded set of heard keys, never a navigation
 * history. An older or smaller window cannot reopen songs in this session. */
export function handoffHeard(point: Pick<Handoff,'heard'|'key'|'list'|'session'>,
    session:string, context:string|null, local:ReadonlySet<string>) {
  const sameQueue=!point.list && !context && session===point.session;
  return new Set([...(sameQueue ? local : []),...point.heard,point.key]);
}

// Only a local Play can move ownership. Heartbeats cannot reclaim a session
// after a disconnect. An outstanding poll must not overwrite a newer Play.
export class HandoffClient {
  private current?: Progress;
  private next?: Request['action'];
  private running=false;
  private closed=false;
  private intent=0;
  private lastRevision=-1;
  private notified=0;
  private lastWrite=0;
  private active=false;
  private lostClaim=false;
  constructor(private library:string, private client:string, private order:()=>PlayOrder,
    private send:(req:Request)=>Promise<HandoffReply>,
    private receive:(p:Handoff|null, takeover:boolean)=>void){}
  dispose(){ this.closed=true }
  observe(value:Progress, seek=false){
    if (this.closed) return;
    const before=this.current;
    this.current=value;
    if(value.playing && (!before?.playing || !this.active)){
      this.intent++;
      this.active=true;
      this.lostClaim=false;
      this.next='claim';
    } else if (this.active && (seek || value.key!==before?.key || value.playing!==before?.playing ||
        (value.playing && Date.now()-this.lastWrite>=7000))) {
      if(this.next!=='claim')this.next='update';
    } else return;
    void this.flush();
  }
  poll(){
    if(this.running||this.closed)return;
    this.next??=this.active&&this.current?.playing?'update':'poll';
    return this.flush();
  }
  // A change notification contains no playback payload. Read the authoritative
  // point on the normal channel without publishing an out-of-date playhead.
  remoteChanged(revision:number){
    if(this.closed||revision<=this.lastRevision)return;
    if(this.running){this.notified=Math.max(this.notified,revision);return}
    this.next??='poll';
    void this.flush();
  }
  clear(){
    if(!this.active)return;
    this.intent++;this.next='clear';this.current=undefined;this.active=false;this.lostClaim=false;
    void this.flush();
  }
  async flush(){
    if(this.running||this.closed||!this.next)return;
    const recover=this.lostClaim&&this.current?.playing;
    const action=recover?'update':this.next, intent=this.intent;
    this.running=true;this.next=undefined;this.lastWrite=Date.now();
    try{
      const res=await this.send({library:this.library,client:this.client,action,compact:true,since:this.lastRevision,
        ...(recover?{recoverClaim:true}:{}),
        ...(this.current && (action==='claim'||action==='update')?{point:{...this.order(),...this.current}}:{})});
      if(this.closed||intent!==this.intent||!res?.ok||!Number.isSafeInteger(res.revision))return;
      this.lostClaim=false;
      if(!res.own && action!=='clear' && (res.revision>this.lastRevision||this.active)){
        const wasActive=this.active;
        this.active=false;this.current=undefined;this.next=undefined;
        const point=res.point;
        if(point && typeof point.key==='string' && !point.key.startsWith('imported:') &&
            /^[\w-]{1,96}$/.test(point.session) && Number.isSafeInteger(point.positionMs) &&
            point.positionMs>=0 && point.positionMs<=86400000 && Array.isArray(point.order)&&
            Array.isArray(point.heard) && Number.isSafeInteger(point.updatedAt)){
          const drift=point.playing ? Math.min(10000,Math.max(0,res.serverTime-point.updatedAt)) : 0;
          this.receive({...point,positionMs:Math.min(point.positionMs+drift,point.durationMs||86400000)},wasActive);
        } else if(wasActive||res.revision>0) this.receive(null,wasActive);
      }
      this.lastRevision=res.revision;
    } catch {
      // Keep playing locally. Never resend an unconditional claim after a
      // disconnect, even if the first request never reached the server.
      if(action==='claim'&&intent===this.intent)this.lostClaim=true;
    } finally {
      this.running=false;
      if(this.notified>this.lastRevision&&this.notified>0)this.next??='poll';
      this.notified=0;
      if(this.next&&!this.closed)void this.flush();
    }
  }
}

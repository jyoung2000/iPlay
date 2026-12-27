import { downloadsAvailable, hubRequest } from './downloads';
import { publicTracks, type PublicYouTubeSearch, type PublicYouTubeVideo } from './public-youtube';
import { BudgetExceeded, Cancelled, type CancelToken, type Meter } from './net';
import type { Track } from './track';

type Status='ok'|'empty'|'disabled'|'quota'|'cooldown'|'denied'|'unavailable';
interface Response {items:PublicYouTubeVideo[]; status?:Status; retryAt?:number; cached?:boolean; local?:boolean}
export interface CatalogMatches {items:{id:string;title:string;artist:string}[];cached:boolean;status:Status;detail:string}
const messages:Record<Status,string>={
  ok:'Public metadata answered. Playback not tested.',empty:'Catalog answered with no matching videos.',
  disabled:'Link a server with public YouTube search enabled.',quota:'Shared catalog quota reached. Other sources remain available.',
  cooldown:'Catalog paused. Wait before retrying.',denied:'Catalog access denied. Check the server sign-in.',
  unavailable:'Could not reach the public catalog.',
};
export function refused(error:unknown){
  return !(error instanceof Cancelled||error instanceof BudgetExceeded)&&/\bHTTP (?:403|429|50[0234])\b|timed? ?out|failed to fetch|network error/i.test(String(error));
}
// Per engine session, memory only. Never cache or forward session credentials or private links.
export class CatalogRecovery {
  private readonly pending=new Map<string,Promise<Response>>();
  private readonly recent=new Map<string,{until:number;value:Response}>();
  private last?:{at:number;status:Status;cached:boolean;retryAt?:number};
  private paused=0;
  private backgroundAt=0;
  constructor(private readonly worker?:PublicYouTubeSearch){}
  observation(){
    const last=this.last;
    if(!last||Date.now()-last.at>600000||(last.retryAt && Date.now()>=last.retryAt))return {state:'not_tested',detail:'No recent catalog request. Routine checks use no search quota.',checked:0,latency_ms:null};
    const {status,cached,at}=last;
    return {state:cached?'degraded':status==='ok'||status==='empty'?'working':status==='disabled'?'not_tested':'unavailable',
      detail:cached?'Cached public metadata only. Live access not verified.':messages[status],checked:Math.floor(at/1000),latency_ms:null};
  }
  private async request(query:string,background:boolean):Promise<Response>{
    if(this.worker)return {items:await this.worker(query,10,true)};
    if(!downloadsAvailable())return {items:[],status:'disabled'};
    // The native bridge uses a linked catalog first, then the public jPlay service.
    return hubRequest<Response>('youtube-public',{query,limit:10,background});
  }
  private async fetch(query:string,background:boolean,meter?:Meter):Promise<Response>{
    const key=query.normalize('NFC').toLowerCase();const now=Date.now();
    const hit=this.recent.get(key);
    if(hit&&hit.until>now)return {...hit.value,cached:true};
    const underway=this.pending.get(key);if(underway)return underway;
    // A busy client is not a provider failure. Keep the last real observation
    // and leave the reserved slots available to foreground work.
    if(now<this.paused)return {items:[],status:'cooldown',local:true,retryAt:this.paused};
    if(this.pending.size>=6||(background&&(now<this.backgroundAt||this.pending.size>=2)))return {items:[],status:'cooldown',local:true};
    if(meter&&meter.remaining()<32000)throw new BudgetExceeded('Not enough metadata allowance');
    if(background)this.backgroundAt=now+15000;
    const task=this.request(query,background).then(reply=>{
      meter?.add('metadata',new TextEncoder().encode(JSON.stringify(reply)).length);
      const items=Array.isArray(reply.items)?reply.items.slice(0,10):[];
      const status=reply.status&&Object.hasOwn(messages,reply.status)?reply.status:items.length?'ok':'empty';
      const value:Response={items,status,cached:!!reply.cached};
      if(Number.isFinite(reply.retryAt)){
        const until=Math.min(Date.now()+86400000,reply.retryAt!);
        // A background reservation leaves the foreground slots available.
        if(background && status==='cooldown'){
          this.backgroundAt=Math.max(this.backgroundAt,until);
          value.local=true;
        }
        else if(status==='quota'||status==='cooldown'||status==='denied'||status==='unavailable'){
          this.paused=Math.max(this.paused,until);
          value.retryAt=until;
        }
      }
      if(status==='ok'||status==='empty'){
        if(this.recent.size>=32)this.recent.delete(this.recent.keys().next().value!);
        this.recent.set(key,{value,until:Date.now()+(items.length?300000:30000)});
      }
      return value;
    }).finally(()=>this.pending.delete(key));
    this.pending.set(key,task);return task;
  }
  async lookup(raw:string,background:boolean,meter?:Meter,token?:CancelToken):Promise<CatalogMatches>{
    token?.check();const q=raw.trim().replace(/\s+/g,' ');
    if(q.length<2||q.length>200||/https?:\/\/|[\x00-\x1f]/i.test(raw))return {items:[],cached:false,status:'empty',detail:'Enter an artist or title.'};
    let response:Response;
    try{response=await this.fetch(q,background,meter);}
    catch(e){if(e instanceof BudgetExceeded||e instanceof Cancelled)throw e;response={items:[],status:'unavailable'};}
    token?.check();
    const items=publicTracks(response.items).map(t=>({id:t.platform_id,title:t.title,artist:t.artist}));
    const cached=!!response.cached;
    const status=response.status==='ok'&&!items.length?'empty':response.status??'unavailable';
    if(!response.local&&(!cached||!this.last))this.last={status,cached,at:Date.now(),retryAt:response.retryAt};
    return {items,status,cached,detail:response.local&&!response.retryAt?'Catalog requests are busy. Try again shortly.':cached?'Cached public metadata. Playback not tested.':messages[status]};
  }
  async tracks(raw:string,background:boolean,official:boolean,meter?:Meter,token?:CancelToken):Promise<Track[]>{
    token?.check(); const q=raw.trim().replace(/\s+/g,' ');
    if(q.length<2||q.length>200||/https?:\/\/|[\x00-\x1f]/i.test(raw))return [];
    const response=await this.fetch(q,background,meter);token?.check();
    if(!response.local&&!response.cached&&response.status)this.last={status:response.status,cached:false,at:Date.now(),retryAt:response.retryAt};
    return publicTracks(!official ? response.items : response.items.filter(v=>typeof v?.channelTitle==='string'&&/ - Topic$/i.test(v.channelTitle)));
  }
}

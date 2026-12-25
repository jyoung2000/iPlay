import type { Track } from '../api';
import { logEvent } from './diagnostics';
import { shareable } from './hub-sources';

type Pair = [string,string];
type CopyResult = {saved:string[]; missing:string[]; full:boolean};
type CopyState = { library:string; running:boolean; total:number; saved:number; missing:number; error?:string };
type CopySource = {
  tracks:()=>Promise<Track[]>;
  matches:()=>Promise<{sources:Pair[]}>;
  source:(t:Track)=>string|null|undefined;
  send:(pairs:Pair[])=>Promise<CopyResult>;
};

// The copy outlives the Settings view. Each retry reconciles with Docker first,
// including files committed before a lost acknowledgement or an app restart.
export class SavedCopy {
  private state:CopyState|null=null;
  private listeners=new Set<()=>void>();
  private generation=0;
  snapshot=()=>this.state;
  subscribe=(fn:()=>void)=>{
    this.listeners.add(fn);
    return ()=>{this.listeners.delete(fn)};
  };
  private publish(state:CopyState|null){
    this.state=state;
    this.listeners.forEach(fn=>fn());
  }
  linkChanged(library?:string){
    if(this.state && this.state.library!==library){
      this.generation++;
      this.publish(null);
    }
  }
  async start(library:string,source:CopySource){
    if(!library || this.state?.running)return;
    const id=++this.generation;
    let total=0,saved=0,missing=0;
    const update=(running:boolean,error?:string)=>this.publish({library,running,total,saved,missing,error});
    update(true);
    logEvent('saved-copy','started');
    try{
      const [tracks,{sources}]=await Promise.all([source.tracks(),source.matches()]);
      if(id!==this.generation)return;
      const known=new Map(sources);
      const unique=new Map(tracks.map(t=>[t.key,t]));
      total=unique.size;
      if(!total){logEvent('saved-copy','empty');update(false,'There are no saved songs to copy.');return}
      const pairs:Pair[]=[];
      for(const [key,t] of unique){
        if(!key || key.length>200 || String(t.provider)==='imported' || t.kind==='radio-programme'){
          missing++;continue;
        }
        const url=known.get(key) ?? source.source(t);
        if(shareable(url))pairs.push([key,url]);
        else missing++;
      }
      update(true);
      for(let i=0;i<pairs.length;i+=8){
        if(id!==this.generation)return;
        const batch=pairs.slice(i,i+8);
        const result=await source.send(batch);
        if(id!==this.generation)return;
        const confirmed=new Set(result.saved);
        const count=batch.filter(([key])=>confirmed.has(key)).length;
        saved+=count;
        if(result.full && saved+missing<total)throw Error('Saved music limit reached.');
        missing+=batch.length-count;
        logEvent('saved-copy','progress',saved,total,missing);
        update(true);
      }
      logEvent('saved-copy','done',saved,total,missing);
      update(false);
    }catch(e){
      if(id!==this.generation)return;
      const msg=e instanceof Error?e.message:'';
      const reason=/limit reached|quota|507/i.test(msg)?'storage'
        :/allow saved|permission|403/i.test(msg)?'blocked'
        :/link changed|pairing|401/i.test(msg)?'link-expired'
        :/timed? ?out|in time|timeout/i.test(msg)?'timeout'
        :/network|connect|temporarily unavailable|503/i.test(msg)?'network':'failed';
      logEvent('saved-copy',reason,saved,total,missing);
      update(false,reason==='storage'?'Saved music storage is full. Ask the admin to increase the limit.'
        :reason==='blocked'?'Ask the admin to allow saved music for this library.'
        :reason==='link-expired'?'Check your library link before retrying.'
        :/Update (?:jPlay on Docker|(?:the |your )?jPlay server)/i.test(msg)?'Update your jPlay server to copy saved music.'
        :'Copy interrupted. Retry to continue from the songs already saved.');
    }
  }
}

export const savedCopy=new SavedCopy();

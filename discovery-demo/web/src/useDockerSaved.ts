import { useEffect, useMemo, useState } from 'react';
import type { PlaylistSummary, SavedItem, Track } from './api';
import { hubRequest } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { readySources } from './engine/ready-source';
import { localLibrary } from './engine/local-audio';

type Pair=[string,string];
type Plan={enabled:boolean;pending:Track[]};
const idle:Plan={enabled:false,pending:[]};
const shareable=(url:string)=>/^https:\/\/(?:music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url)||
  /^https:\/\/(?:www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url);

// Feed small batches to the existing queue loader. It owns source selection,
// provider permissions, network limits, and in-flight download deduplication.
export function useDockerSaved(saved:SavedItem[]|null,lists:PlaylistSummary[],admin:boolean,active:boolean) {
  const [plan,setPlan]=useState<Plan>(idle);
  const tracks=useMemo(()=>{
    const unique=new Map<string,Track>();
    function add(t:Track|null|undefined){
      if(t?.key&&t.key.length<=200&&t.kind!=='radio-programme'&&String(t.provider)!=='imported'&&unique.size<5000&&!unique.has(t.key))unique.set(t.key,t);
    }
    if(window.AirwaveNative?.docker&&active){
      for(const song of saved??[])add(song.track);
      for(const list of lists)for(const item of list.items)add(item.track);
    }
    return [...unique.values()];
  },[saved,lists,active]);

  useEffect(()=>{
    if(!tracks.length){setPlan(idle);return}
    let live=true,busy=false,refreshAt=0,cursor=0,rotateAt=0;
    let timer:ReturnType<typeof setTimeout>;
    const held=new Set<string>();
    async function check(){
      if(!live||busy)return;
      busy=true;
      clearTimeout(timer);
      let delay=30000;
      try{
        if(Date.now()>=refreshAt){
          const policy=await hubRequest<{enabled:boolean;managed?:boolean;sources:Pair[]}>('saved-cache',{action:'status'});
          if(!live)return;
          if(!policy.enabled){setPlan(idle);return}
          refreshAt=Date.now()+30000;
          held.clear();
          const known=new Map(policy.sources);
          const sources: {key:string;url:string}[]=[];
          for(const {key} of tracks){
            const url=known.get(key);
            if(url&&shareable(url)){held.add(key);sources.push({key,url})}
          }
          if(sources.length){
            readySources.rememberMany(sources);
            localLibrary.observe(sources.slice(0,100).map(s=>s.url));
          }
          // Keep receiving ready URLs while the server owns the download plan.
          if(policy.managed){refreshAt=0;setPlan(idle);return}
        }
        const remaining=tracks.filter(t=>!held.has(t.key));
        if(Date.now()>=rotateAt){
          if(rotateAt)cursor+=16;
          rotateAt=Date.now()+60000;
        }
        if(cursor>=remaining.length)cursor=0;
        const batch=remaining.slice(cursor,cursor+16);
        const pairs:Pair[]=[];
        for(const track of batch){
          const url=queueAudio.readyUrl(track);
          if(url&&shareable(url))pairs.push([track.key,url]);
        }
        if(pairs.length){
          const result=await hubRequest<{saved:string[];full:boolean}>('saved-cache',{action:'retain',pairs});
          if(!live)return;
          for(const key of result.saved)held.add(key);
          if(result.full){setPlan(idle);refreshAt=0;return}
        }
        const pending=batch.filter(t=>!held.has(t.key));
        if(remaining.length)delay=2000;
        setPlan(old=>old.enabled&&old.pending.length===pending.length&&pending.every((t,i)=>old.pending[i]===t)
          ?old:{enabled:true,pending});
      }catch{if(live){setPlan(idle);refreshAt=0}}
      finally{
        busy=false;
        if(live)timer=setTimeout(check,delay);
      }
    }
    const refresh=()=>{refreshAt=0;void check()};
    window.addEventListener('jplay-saved-policy',refresh);
    void check();
    return ()=>{live=false;clearTimeout(timer);window.removeEventListener('jplay-saved-policy',refresh)};
  },[tracks,admin]);
  return plan;
}

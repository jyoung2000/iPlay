import { useEffect, useRef, useState } from 'react';
import { api, type Track } from './api';
import { Art } from './Art';
import { confidentMatch } from './engine/imported-genres';
import { ROW_COVER } from './row-cover';

// Notifications may only give us a title and artist. Look up visible rows as
// background metadata, never replacing the recording or its playback source.
type Song = Pick<Track,'title'|'artists'|'artist'|'duration'|'version'|'artwork'> & Partial<Pick<Track,'provider'|'platform_id'>>;
type Work = {song:Song; listeners:Set<(url:string)=>void>; controller?:AbortController};
const requests=new Map<string,Work>();
const covers=new Map<string,{url:string;until:number}>();
let running=0;
async function lookup(song:Song,signal:AbortSignal){
  const artist=song.artists?.[0]||song.artist;
  if(!artist||!song.title)return '';
  const target={...song,artists:song.artists??[artist]};
  const query=(song.title+' '+artist).slice(0,190);
  for(const sources of [['apple','deezer'],['ytmusic','youtube']]){
    if(signal.aborted)return '';
    const result=await api.search(query,signal,sources,undefined,true);
    const hit=confidentMatch(target,result.results.filter(t=>t.artwork?.startsWith('https://')));
    if(hit)return hit.match.artwork!;
    if(Object.values(result.sources??{}).some(s=>s.state==='budget'))break;
  }
  return '';
}
function drain(){
  for(const [key,work] of requests){
    if(running>=2)break;
    if(work.controller)continue;
    running++;
    const controller=work.controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),12000);
    void lookup(work.song,controller.signal).catch(()=>'').then(url=>{
      if(controller.signal.aborted||!work.listeners.size)return;
      if(covers.size>=256)covers.delete(covers.keys().next().value!);
      covers.set(key,{url,until:Date.now()+(url?3600000:60000)});
      if(url)for(const notify of work.listeners)notify(url);
    }).finally(()=>{
      clearTimeout(timer);
      if(requests.get(key)===work)requests.delete(key);
      running--;
      drain();
    });
  }
}

function MissingCover({song}:{song:Song}){
  const host=useRef<HTMLSpanElement>(null);
  const key=JSON.stringify([song.title,song.artists??song.artist,song.version,song.duration]);
  const [found,setFound]=useState<{key:string;url:string}>();
  useEffect(()=>{
    const node=host.current;
    if(!node)return;
    const receive=(url:string)=>setFound({key,url});
    const subscribe=()=>{
      const cached=covers.get(key);
      if(cached && cached.until>Date.now()){receive(cached.url);return}
      const work=requests.get(key)??{song,listeners:new Set<(url:string)=>void>()};
      requests.set(key,work);
      work.listeners.add(receive);
      drain();
    };
    const unsubscribe=()=>{
      const work=requests.get(key);
      if(work && work.listeners.delete(receive) && !work.listeners.size){
        requests.delete(key);
        work.controller?.abort();
      }
    };
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(([entry])=>{
      if(entry?.isIntersecting)subscribe();else unsubscribe();
    });
    if(observer)observer.observe(node);else subscribe();
    return ()=>{observer?.disconnect();unsubscribe()};
  },[key]);
  return <span ref={host} className="imported-art"><Art src={found?.key===key?found.url:null} size={ROW_COVER}/></span>;
}

export function ImportedArt({song,imported=false}:{song:Song;imported?:boolean}){
  const youtube=song.provider==='ytmusic'||song.provider==='youtube';
  const url=song.artwork || (youtube && /^[\w-]{11}$/.test(song.platform_id??'') ?
    'https://i.ytimg.com/vi/'+song.platform_id+'/hqdefault.jpg' : undefined);
  return !url && (imported||song.provider==='spotify') ?
    <MissingCover song={song}/> : <Art src={url} size={ROW_COVER}/>;
}

import { api } from '../api';
import { accountScope } from './account-storage';
import { dl, hubRequest } from './downloads';
import { recordingKey } from './identity';
import { musicRequestBudget, readYouTubeSelection, youtubeRequest, type YouTubeLink, type YouTubeList } from './youtube-library';

export type Watch = {library:string;connectionId:string;ids:string[];likes:boolean;saveLikes:boolean};
const key='jplay.ytm.watch.v1';
export const watchChange='jplay-ytm-watch-change';
export const watchStatus='jplay-ytm-watch-status';
export function getWatch():Watch|undefined {
  try {
    const value=JSON.parse(localStorage.getItem(key)??'null');
    if(value?.library && value.connectionId && Array.isArray(value.ids)) return value;
  } catch { /* Storage unavailable. Stay off. */ }
}
export function setWatch(value?:Watch) {
  if (value) localStorage.setItem(key,JSON.stringify(value));
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(watchChange));
}
export function phoneHistory() {
  const shell=window.AirwaveNative;
  return !!shell?.hubAvailable?.() && !shell.docker && !shell.desktopHub;
}
async function current(library:string, signal:AbortSignal) {
  const info=await hubRequest<{connected:boolean;automatic?:boolean;library:string}>('info');
  signal.throwIfAborted();
  const shell=window.AirwaveNative;
  if(!info.connected || info.library!==library || info.automatic===false || shell?.changingSession ||
     (accountScope && accountScope!==library) || (shell?.libraryScope && shell.libraryScope()!==accountScope) ||
     localStorage.getItem('jplay.auto-sync.'+library)==='off') throw Error('Library changed');
}

export async function syncListens(library:string,signal:AbortSignal) {
  await current(library,signal);
  const {enabled,rows}=await dl.musicListens(library,'read');
  if(!enabled || !rows.length) return 0;
  await current(library,signal);
  const result=await api.importHistory(rows.map(({id,title,artist,ts,source})=>({
    event_id:(source==='spotify'?'imp-sp-live-':'imp-yt-live-')+id,title,artist,ts,key:recordingKey(title,[artist]),kind:'qualified',
    origin:source==='spotify'?'import:spotify':'import:youtube-music',confidence:0.7,listened:30,
  })));
  // Discard opted-out listens so they cannot block another service or replay on resume.
  if(result.recorded+result.duplicates+(result.paused??0)!==rows.length) throw Error('Incomplete history write');
  signal.throwIfAborted();
  await dl.musicListens(library,'ack',rows.at(-1)!.id);
  return result.recorded;
}

// Each linked copy is replaced only after a complete read. A missing/private
// list or failed page leaves the previous copy intact.
export async function syncMusic(watch:Watch,signal:AbortSignal,changed:()=>void) {
  const {library,connectionId,ids,likes,saveLikes}=watch;
  await current(library,signal);
  // A second device may have moved this selection to Docker. Do not run
  // two mirrors against the same library after the handoff.
  const server=await youtubeRequest<{watching?:boolean;deviceOwner?:boolean}>(library,'watch-status');
  signal.throwIfAborted();
  if(server?.watching===false) {
    // Atomic claim. Another device may have adopted its old watch since the status response.
    const result=await hubRequest<{watching:boolean}>('youtube',{...watch,action:'watch-adopt'});
    if(!result.watching) throw Error('Could not move sync to Docker');
    server.watching=true;
  }
  if(!server?.watching && server?.deviceOwner!==true) throw Error('Docker did not confirm sync');
  if(server.watching) {
    if(JSON.stringify(getWatch())===JSON.stringify(watch)) setWatch();
    return {pages:0,failed:0};
  }
  // Only a server explicitly delegating this device may use the legacy reader.
  let pages=0, failed=0;
  const slot=musicRequestBudget(signal,()=>{});
  const request=async()=>{await slot();signal.throwIfAborted();pages++};
  for(const id of [...(likes||saveLikes?['LL']:[]),...ids.slice(0,50)]) {
    signal.throwIfAborted();
    try {
      if(id!=='LL') await request();
      const list=id==='LL'?undefined:await youtubeRequest<YouTubeList>(library,'playlist',{connectionId,playlistId:id});
      if(list && list.id!==id) throw Error('Wrong playlist');
      const {input,capped}=await readYouTubeSelection(library,connectionId,list?[list]:[],!list,[],
        ()=>{},signal,request);
      const songs=list?input.playlists[0]?.songs??[]:input.likes;
      if(list && (capped.length || (list.count>0 && !songs.length))) { failed++; continue }
      const status=await youtubeRequest<YouTubeLink>(library,'status');
      if(!status.connected || status.connectionId!==connectionId) throw Error('Google account changed');
      await current(library,signal);
      if(!list && likes && songs.length) {
        const result=await api.importYouTubeBatch({type:'likes',songs});
        if(result.signals) changed();
      }
      if(list || saveLikes) {
        if(!list && likes) await current(library,signal);
        const result=await api.importYouTubeBatch({type:'playlist',mirror:true,id,name:list?.name??'Liked Music',songs});
        if(result.playlists) changed();
      }
    } catch {
      signal.throwIfAborted();
      failed++;
      // Stop on authorization, quota or connection failures instead of
      // multiplying requests across the remaining selection.
      break;
    }
  }
  return {pages,failed};
}

export function watchMusic(changed:()=>void) {
  let controller=new AbortController();
  let timer=0, historyTimer=0, failures=0;
  async function refresh(signal:AbortSignal) {
    const watch=getWatch();
    if(!watch || signal.aborted) return;
    let delay=300_000;
    const report=(message:string)=>{
      try { localStorage.setItem('jplay.ytm.status.'+watch.library,message) } catch { /* Optional */ }
      window.dispatchEvent(new CustomEvent(watchStatus,{detail:{library:watch.library,message}}));
    };
    try {
      report('Checking YouTube Music…');
      const {pages,failed}=await syncMusic(watch,signal,changed);
      if(signal.aborted) return;
      // A full playlist page costs two API calls, plus one metadata call per list.
      delay=Math.max(delay,pages*45_000);
      if(failed) throw Error();
      failures=0;
      report('Last checked '+new Date().toLocaleTimeString());
    } catch {
      if(signal.aborted) return;
      delay=Math.max(delay,Math.min(3600_000,300_000*2**failures++));
      report('Sync paused. Check Google access, playlist size and library space. Retrying automatically.');
    }
    if(!signal.aborted) timer=window.setTimeout(()=>void refresh(signal),delay);
  }
  async function history(signal:AbortSignal) {
    if(!phoneHistory() || signal.aborted) return;
    try {
      const library=localStorage.getItem('jplay.ytm.phone');
      if(library && await syncListens(library,signal) && !signal.aborted) changed();
    } catch { /* Keep unacknowledged listens on the phone for retry. */ }
    if(!signal.aborted) historyTimer=window.setTimeout(()=>void history(signal),15_000);
  }
  function stop(){ controller.abort(); clearTimeout(timer); clearTimeout(historyTimer) }
  function start(){
    stop(); controller=new AbortController();
    void refresh(controller.signal);
    void history(controller.signal);
  }
  function storage(event:StorageEvent){
    if(event.key===null || event.key.endsWith(key)) start();
  }
  window.addEventListener('storage',storage);
  window.addEventListener(watchChange,start);
  start();
  return ()=>{stop();window.removeEventListener(watchChange,start);window.removeEventListener('storage',storage)};
}

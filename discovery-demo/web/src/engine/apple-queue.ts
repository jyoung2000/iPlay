import { appleTouch } from './apple-touch';
import { directAudio } from './mobile-browser';
import { hubRequest } from './downloads';

export function nativePlaylist(a: HTMLAudioElement): boolean {
  return directAudio() && appleTouch() && !!globalThis.crypto?.getRandomValues &&
    !!(a.canPlayType?.('application/vnd.apple.mpegurl') || a.canPlayType?.('application/x-mpegURL'));
}

type Entry = {key:string;url:string};
export function contiguous<T extends {key:string}>(first:Entry, next:readonly T[], ready:(item:T)=>string|null) {
  const rows=[first];
  for(const item of next){
    if(rows.length===24 || rows.some(row=>row.key===item.key))break;
    const url=ready(item);
    if(!url)break;
    rows.push({key:item.key,url});
  }
  return rows;
}

// Use the actual segment lengths (including encoder delay), never catalog times.
export function section(durations:number[], at:number){
  let index=0, offset=0;
  while(index+1<durations.length && at>=offset+durations[index]!){
    offset+=durations[index++]!;
  }
  return {index,offset,position:Math.max(0,at-offset)};
}

// Registration and play() must start synchronously in the same tap. The server
// accepts the manifest GET before the POST arrives, scoped to this browser.
export function openQueue(rows:Entry[], changed:()=>void, failed:()=>void) {
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
  const root='/hub/apple-queue/'+id+'/';
  const abort=new AbortController();
  let busy=false, timer:number|undefined;
  const run={
    src:root+'queue.m3u8', rows, durations:[] as number[], index:0, offset:0, adopting:'',
    close(){
      abort.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow',wake);
    },
  };
  async function poll(){
    if(busy||abort.signal.aborted||run.durations.length===rows.length)return;
    busy=true;
    window.clearTimeout(timer);
    try{
      const r=await fetch(root+'timeline.json',{signal:abort.signal,cache:'no-store'});
      if(!r.ok)throw Error();
      const {durations}=await r.json();
      if(!Array.isArray(durations)||durations.length<1||durations.length>rows.length||
        !durations.every(n=>Number.isFinite(n)&&n>0))throw Error();
      if(!abort.signal.aborted){run.durations=durations;changed();}
    } catch {
      // The native element can keep playing while the page is suspended.
    } finally {
      busy=false;
      if(!abort.signal.aborted&&run.durations.length<rows.length)
        timer=window.setTimeout(poll,run.durations.length<2?2500:10000);
    }
  }
  function wake(){
    if(document.hidden||abort.signal.aborted)return;
    // Safari can advance the native player while script execution is frozen.
    // A complete timeline requires no network fetch, but still needs a clock check.
    if(run.durations.length)changed();
    void poll();
  }
  document.addEventListener('visibilitychange',wake);
  window.addEventListener('pageshow',wake);
  void hubRequest<{count:number}>('apple-queue',{id,urls:rows.map(r=>r.url),allowPrefix:true}).then(({count})=>{
    if(abort.signal.aborted)return;
    if(Number.isInteger(count)&&count>=2&&count<rows.length)rows.length=count;
    void poll();
  },()=>{
    if(!abort.signal.aborted)failed();
  });
  return run;
}

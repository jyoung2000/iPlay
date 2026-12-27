import { appleTouch, guestAudioPass } from './apple-touch';
import { directAudio } from './mobile-browser';
import { hubRequest } from './downloads';
import { logEvent } from './diagnostics';

export function nativePlaylist(a: HTMLAudioElement): boolean {
  // Safari on iPad can acknowledge a guest manifest without ever loading
  // a segment. Use the authorized range file and warm the next one instead.
  if (window.AirwaveNative?.hubMode==='guest' && /iPad|Macintosh/i.test(navigator.userAgent) && guestAudioPass()) return false;
  return directAudio() && appleTouch() && !!globalThis.crypto?.getRandomValues &&
    !!(a.canPlayType?.('application/vnd.apple.mpegurl') || a.canPlayType?.('application/x-mpegURL'));
}

type Entry = {key:string;url:string};

/** Switch inside the existing native playlist only when WebKit has already buffered
 * the selected file's opening. An unknown boundary still uses the normal tap path. */
export function seekBufferedSection(q:ReturnType<typeof openQueue>, a:HTMLAudioElement, key:string, url:string):boolean {
  if(q.adopting || q.paused || a.paused || a.ended || a.error || a.seeking || a.getAttribute('src')!==q.src)return false;
  const index=q.rows.findIndex(row=>row.key===key && row.url===url);
  if(index<0 || index===q.index || index>=q.durations.length)return false;
  const offset=q.durations.slice(0,index).reduce((sum,seconds)=>sum+seconds,0);
  try {
    const buffered=a.buffered;
    for(let i=0;i<buffered.length;i++){
      if(buffered.start(i)>offset || buffered.end(i)<offset+0.25)continue;
      a.currentTime=offset;
      q.index=index;
      q.offset=offset;
      q.adopting=key;
      q.seeked(a);
      return true;
    }
  } catch { /* A disappearing range must not prevent a normal selection. */ }
  return false;
}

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

// The server can receive the manifest GET before registration. Reserve only
// its URL in the tap, then register the actual order computed at commit.
export function queueTicket() {
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
  const pass=guestAudioPass();
  const root='/hub/apple-queue/'+id+'/'+(pass?pass+'/':'');
  return {id,root,src:root+'queue.m3u8'};
}

export function openQueue(rows:Entry[], changed:()=>void, failed:()=>void, ticket=queueTicket()) {
  const {id,root,src}=ticket;
  const abort=new AbortController();
  let busy=false, timer:number|undefined;
  let deadline:number|undefined, paused=false, baseline=0;
  function pause(){
    paused=true;
    window.clearTimeout(deadline);
    deadline=undefined;
  }
  // On iPad the play promise can remain pending or "playing" can fire at
  // 0:00. A shift to the first packet timestamp, a clock reset and an
  // initial seek all move currentTime without actually playing a second.
  // Don't let repeated stalled/playing events extend the deadline.
  function seeked(a: HTMLAudioElement) {
    if(deadline!==undefined)baseline=a.currentTime;
  }
  function watch(a:HTMLAudioElement){
    if(abort.signal.aborted||deadline!==undefined)return;
    paused=false;
    // The previous file's timestamp can linger until WebKit loads metadata.
    baseline=a.readyState===0?0:a.currentTime;
    function check(grace:boolean){
      deadline=undefined;
      if(abort.signal.aborted||paused||a.ended||a.getAttribute('src')!==src)return;
      // A hidden page can miss every timeupdate at the transition. Reconcile
      // the section before choosing which held file should resume.
      if(!a.seeking&&run.durations.length&&section(run.durations,a.currentTime).index!==run.index){
        changed();
        if(abort.signal.aborted||paused||a.getAttribute('src')!==src)return;
      }
      const delta=a.currentTime-baseline;
      if(!a.paused&&!a.error&&!a.seeking&&delta>=0.25&&a.currentTime>=1){
        // Safari need not emit waiting or another play at a segment
        // boundary. Keep checking the same element after the first song.
        baseline=a.currentTime;
        deadline=window.setTimeout(()=>check(true),8000);
        return;
      }
      // A slow first segment may have just begun. Check once more before
      // replacing the stream, even when a seek landed exactly at the limit.
      if(grace&&(delta>0||a.seeking)){
        deadline=window.setTimeout(()=>check(false),1250);
        return;
      }
      logEvent('playback','timeout',a.readyState,a.networkState,run.durations.length,Math.round(a.currentTime*1000));
      failed();
    }
    // If no metadata arrives after four seconds, give the held file a
    // chance. Keep the original window once the native loader has started.
    deadline=window.setTimeout(()=>{
      if(a.readyState===0 && a.currentTime<0.25 && !a.seeking)check(false);
      else deadline=window.setTimeout(()=>check(true),4000);
    },4000);
  }
  const run={
    src, rows, durations:[] as number[], index:0, offset:0, adopting:'',
    watch,pause,seeked,get paused(){return paused;},
    close(){
      pause();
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
  logEvent('playback','request',2,rows.length);
  void hubRequest<{count:number}>('apple-queue',{id,urls:rows.map(r=>r.url),allowPrefix:true}).then(({count})=>{
    if(abort.signal.aborted)return;
    if(Number.isInteger(count)&&count>=2&&count<rows.length)rows.length=count;
    void poll();
  },()=>{
    if(!abort.signal.aborted)failed();
  });
  return run;
}

import { logEvent } from './diagnostics';
import { appleTouch } from './apple-touch';

// WebKit's media loader can stop after a successful two-byte probe. Use
// the page's authenticated fetch for ONE already held file, never a provider
// URL, a redirect or a partial response. Bound the actual stream as well as
// Content-Length (a proxy may remove the latter).
async function heldBlob(src:string, signal:AbortSignal) {
  const max=24*1024*1024;
  const result=await fetch(src,{credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal});
  const size=Number(result.headers.get('content-length')||0);
  const type=result.headers.get('content-type')?.split(';')[0]?.trim();
  if(result.status!==200||!type||!/^audio\/(mp4|mpeg|aac|wav)$/i.test(type)||!result.body||size>max){
    void result.body?.cancel().catch(()=>{});
    logEvent('audio-cache',size>max?'too-large':'failed',result.status);
    return null;
  }
  const reader=result.body.getReader();
  const parts:Uint8Array<ArrayBuffer>[]=[];
  let bytes=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    if((bytes+=value.byteLength)>max){
      void reader.cancel().catch(()=>{});
      logEvent('audio-cache','too-large',result.status);
      return null;
    }
    parts.push(new Uint8Array(value));
  }
  if(!bytes||(size&&bytes!==size)){
    logEvent('audio-cache','invalid-data',result.status);
    return null;
  }
  return new Blob(parts,{type});
}

/** Safari can leave paused=false and readyState=0 after an HTTP error. Reopen
 * the same authorized file on the same element. Never skip a track, steal
 * playback from a new selection, or loop indefinitely on a permanent error. */
export function rangePlayback(audio: HTMLAudioElement, ui: {
  loading(): void;
  progressed(): void;
  checkMissing?(stillWaiting: () => boolean): void;
  stopped(message: string): void;
}) {
  let timer: number | undefined;
  let retries = 0, generation = 0, position = 0;
  let baseline = 0;
  let active = false, pendingRetry = false, failed = false;
  let fileRequest:AbortController|undefined, objectUrl:string|undefined;
  const appleFile=()=>{
    const src=audio.getAttribute?.('src');
    return src?.startsWith('/local-audio?')&&src.endsWith('&apple=1')&&appleTouch()?src:null;
  };
  let seek: (() => void) | undefined;
  const clear = () => {
    window.clearTimeout(timer);
    timer = undefined;
    audio.removeEventListener('timeupdate', progressed);
    audio.removeEventListener('seeking', moved);
    audio.removeEventListener('seeked', moved);
    if (seek) audio.removeEventListener('loadedmetadata', seek);
    seek = undefined;
  };
  function cancel() {
    active = pendingRetry = false;
    generation++;
    fileRequest?.abort();
    fileRequest=undefined;
    clear();
  }
  function dispose(){
    cancel();
    if(objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl=undefined;
  }
  function stop(message: string) {
    cancel();
    failed = true;
    audio.pause();
    ui.stopped(message);
  }
  async function recoverFile(src:string,attempt:number) {
    const controller=fileRequest=new AbortController();
    const deadline=window.setTimeout(()=>controller.abort(),12000);
    logEvent('audio-cache','request');
    let file:Blob|null=null;
    try {
      file=await heldBlob(src,controller.signal);
    } catch {
      if(generation===attempt)logEvent('audio-cache',controller.signal.aborted?'timeout':'network');
    } finally {
      window.clearTimeout(deadline);
      if(fileRequest===controller)fileRequest=undefined;
    }
    if(!active||generation!==attempt||appleFile()!==src)return;
    if(audio.ended)return cancel();
    if(advanced(position))return recovered();
    if(file&&!controller.signal.aborted){
      try {
        objectUrl=URL.createObjectURL(file);
        audio.src=objectUrl;
        logEvent('audio-cache','ready',file.size);
      }catch{logEvent('audio-cache','failed');}
    }
    start(true);
  }
  function retry() {
    if (!active || pendingRetry) return;
    if (retries >= 2) {
      logEvent('playback', 'failed', audio.error?.code ?? 0);
      return stop('This song could not start. Tap Play to retry.');
    }
    position = audio.currentTime || position;
    generation++;
    clear();
    pendingRetry = true;
    logEvent('playback', 'resuming', retries + 1, audio.error?.code ?? 0);
    ui.loading();
    // The element doesn't expose the HTTP status. Let Docker recheck the
    // exact file during backoff without holding up an ordinary range retry.
    const attempt = generation;
    ui.checkMissing?.(() => active && generation === attempt && pendingRetry && !audio.ended && !advanced(position));
    timer = window.setTimeout(() => {
      if (audio.ended) return cancel();
      // A slow range can recover while the retry is waiting. Reopening it
      // then would interrupt the song just as the listener hears it.
      if (advanced(position)) return recovered();
      const src=appleFile();
      if(src&&retries===1&&position<1&&audio.readyState===0){
        void recoverFile(src,generation);
        return;
      }
      start(true);
    }, [750, 2000][retries++]);
  }
  // WebKit can dispatch "playing" at 0:00 and then stop sending events.
  // A first packet timestamp can shift the clock while it still reads 0:00.
  // Keep the deadline and retry count until playback is visibly advancing.
  function advanced(from: number) {
    return !audio.seeking && !audio.paused && !audio.error && !audio.ended &&
      audio.currentTime >= 1 && audio.currentTime - from >= 0.25;
  }
  function progressed() {
    if (!active || pendingRetry || !advanced(baseline)) return;
    recovered();
  }
  // WebKit may resume without another playing event, even during backoff
  // or the fallback fetch. Release the timer so a later stall can rearm it.
  function recovered() {
    pendingRetry = false;
    retries = 0;
    clear();
    ui.progressed();
  }
  function moved() {
    baseline = position = audio.currentTime;
  }
  function watch() {
    if (!active || pendingRetry || timer !== undefined) return;
    baseline = audio.currentTime;
    audio.addEventListener('timeupdate', progressed);
    audio.addEventListener('seeking', moved);
    audio.addEventListener('seeked', moved);
    function check() {
      if (audio.ended) return cancel();
      if (advanced(baseline)) return progressed();
      logEvent('playback', 'timeout', audio.readyState, audio.networkState, audio.error?.code ?? 0, Math.round(audio.currentTime*1000));
      retry();
    }
    timer = appleFile()&&audio.readyState===0&&baseline<1
      ? window.setTimeout(()=>{
        if(audio.readyState===0 && audio.currentTime<0.25 && !audio.seeking)check();
        else timer=window.setTimeout(check,7200);
      },2800)
      : window.setTimeout(check,10000);
  }
  function start(reopen = false, tapped?: Promise<void>) {
    cancel();
    const attempt = generation;
    active = true;
    if (reopen) {
      // load() invalidates the failed range request. The element and its
      // gesture permission survive. Keep a partial track's playhead, too.
      // A fresh same-origin URL also bypasses a failed media resource held
      // by WebKit. Leave the encoded library URL and session checks intact.
      const src=audio.getAttribute?.('src');
      if (src?.startsWith('/local-audio?') && src.endsWith('&apple=1')) {
        const base=src.replace(/&jp_retry=\d+(?=&apple=1$)/,'');
        audio.src=base.replace(/&apple=1$/, '&jp_retry='+Date.now()+'&apple=1');
      }
      audio.load();
      if (position > 0 && (!objectUrl || position>=1)) {
        seek = () => {
          if (active && generation === attempt) {
            try {
              audio.currentTime = position;
              moved();
            } catch { /* Keep playing if this source cannot seek. */ }
          }
        };
        audio.addEventListener('loadedmetadata', seek, { once: true });
      }
    }
    watch();
    void (tapped ?? audio.play()).catch((error: unknown) => {
      if (generation !== attempt) return;
      if ((error as Error)?.name === 'NotAllowedError') {
        logEvent('playback', 'blocked');
        stop('Song ready. Tap Play to start listening.');
      } else if ((error as Error)?.name === 'AbortError' && audio.paused && !audio.error) {
        logEvent('playback', 'cancelled');
        stop('Playback was interrupted. Tap Play to retry.');
      } else retry();
    });
  }
  return {
    play(tapped?: Promise<void>) {
      retries = 0;
      const reopen = !tapped && (failed || !!audio.error || pendingRetry || (active && !audio.paused && audio.readyState < 2));
      failed = false;
      position = audio.currentTime || (reopen ? position : 0);
      start(reopen,tapped);
    },
    waiting: watch,
    playing() {
      if (audio.paused || audio.error) return;
      watch();
    },
    error: retry,
    pause() { if (audio.paused && !audio.error) cancel(); },
    cancel,dispose,
  };
}

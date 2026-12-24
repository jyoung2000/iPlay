import { logEvent } from './diagnostics';

/** Safari can leave paused=false and readyState=0 after an HTTP error. Reopen
 * the same authorized file on the same element. Never skip a track, steal
 * playback from a new selection, or loop indefinitely on a permanent error. */
export function rangePlayback(audio: HTMLAudioElement, ui: {
  loading(): void;
  stopped(message: string): void;
}) {
  let timer: number | undefined;
  let retries = 0, generation = 0, position = 0;
  let baseline = 0;
  let active = false, pendingRetry = false, failed = false;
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
    clear();
  }
  function stop(message: string) {
    cancel();
    failed = true;
    audio.pause();
    ui.stopped(message);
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
    timer = window.setTimeout(() => {
      if (audio.ended) return cancel();
      // A slow range can recover while the retry is waiting. Reopening it
      // then would interrupt the song just as the listener hears it.
      if (advanced(position)) {
        timer = undefined;
        pendingRetry = false;
        retries = 0;
        return;
      }
      start(true);
    }, [750, 2000][retries++]);
  }
  // WebKit can dispatch "playing" at 0:00 and then stop sending events.
  // Keep the deadline and retry count until the media clock actually moves.
  function advanced(from: number) {
    return !audio.seeking && !audio.paused && !audio.error && audio.currentTime > from;
  }
  function progressed() {
    if (!active || pendingRetry || !advanced(baseline)) return;
    retries = 0;
    clear();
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
    timer = window.setTimeout(() => {
      if (audio.ended) return cancel();
      if (advanced(baseline)) return progressed();
      logEvent('playback', 'timeout', audio.readyState);
      retry();
    }, 10000);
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
      if (position > 0) {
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
    pause() { if (audio.paused && !audio.error && !pendingRetry) cancel(); },
    cancel,
  };
}

/** Safari can leave paused=false and readyState=0 after an HTTP error. Reopen
 * the same authorized file on the same element. Never skip a track, steal
 * playback from a new selection, or loop indefinitely on a permanent error. */
export function rangePlayback(audio: HTMLAudioElement, ui: {
  loading(): void;
  stopped(message: string): void;
}) {
  let timer: number | undefined;
  let retries = 0, generation = 0, position = 0;
  let active = false, pendingRetry = false, failed = false;
  let seek: (() => void) | undefined;
  const clear = () => {
    window.clearTimeout(timer);
    timer = undefined;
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
    if (retries >= 2) return stop('This song could not start. Tap Play to retry.');
    position = audio.currentTime || position;
    generation++;
    clear();
    pendingRetry = true;
    ui.loading();
    timer = window.setTimeout(() => start(true), [750, 2000][retries++]);
  }
  function watch() {
    if (!active || pendingRetry || timer !== undefined) return;
    const at = audio.currentTime;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!audio.ended && audio.currentTime === at) retry();
    }, 10000);
  }
  function start(reopen = false) {
    cancel();
    const attempt = generation;
    active = true;
    if (reopen) {
      // load() invalidates the failed range request. The element and its
      // gesture permission survive. Keep a partial track's playhead, too.
      audio.load();
      if (position > 0) {
        seek = () => {
          if (active && generation === attempt) {
            try { audio.currentTime = position; } catch { /* Keep playing if this source cannot seek. */ }
          }
        };
        audio.addEventListener('loadedmetadata', seek, { once: true });
      }
    }
    watch();
    void audio.play().catch((error: unknown) => {
      if (generation !== attempt) return;
      if ((error as Error)?.name === 'NotAllowedError') {
        stop('Song ready. Tap Play to start listening.');
      } else if ((error as Error)?.name === 'AbortError' && audio.paused && !audio.error) {
        cancel();
      } else retry();
    });
  }
  return {
    play() {
      retries = 0;
      const reopen = failed || !!audio.error || pendingRetry || (active && !audio.paused && audio.readyState < 2);
      failed = false;
      position = audio.currentTime || (reopen ? position : 0);
      start(reopen);
    },
    waiting: watch,
    playing() {
      if (audio.paused || audio.error) return;
      active = true;
      pendingRetry = failed = false;
      retries = 0;
      clear();
    },
    error: retry,
    pause() { if (audio.paused && !audio.error && !pendingRetry) cancel(); },
    cancel,
  };
}

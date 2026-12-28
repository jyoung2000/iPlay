import { flushSync } from 'react-dom';
import { appleTouch } from './apple-touch';

// Phone and tablet WebKit/Chrome can suspend a Web Audio graph even when a
// media element has a lock-screen session. Keep the native APK on its own engine.
export function mobileWeb(): boolean {
  return typeof window!=='undefined' && !!window.AirwaveNative?.docker &&
    (navigator.maxTouchPoints>0 || appleTouch() || /Android/i.test(navigator.userAgent));
}

export function directAudio(): boolean {
  if (!mobileWeb()) return false;
  try { return localStorage.getItem('jplay.web-audio')!=='effects'; }
  catch { return true; }
}

export function playbackSession(): void {
  if (!mobileWeb()) return;
  try {
    const audio = (navigator as Navigator & {audioSession?:{type:string}}).audioSession;
    if (audio && audio.type!=='playback') audio.type='playback';
  } catch { /* Media Session still works without the Audio Session API. */ }
}
/** WebKit needs the audio element updated while awake. Desktop track keys
 * can also arrive in one turn, so commit each step before reading the next
 * handler. Leave ordinary volume, seek and playback updates batched. */
export function mediaAction(run: () => void, trackStep = false): void {
  const direct = directAudio();
  if (direct) playbackSession();
  if (direct || trackStep) flushSync(run);
  else run();
}

/** Prepare the authorized, seekable copy of just the next held song. This
 * never plays a second deck or transfers any audio to a background tab. */
export function prepareAppleNext(url: string | null): (() => void) | undefined {
  if (!url?.startsWith('/local-audio?') || !url.endsWith('&apple=1') || !directAudio()) return;
  const controller = new AbortController();
  void fetch(url, { method:'HEAD', credentials:'same-origin', redirect:'error', signal:controller.signal })
    .catch(() => undefined); // A cold miss can still be handled by the selected source.
  return () => controller.abort();
}

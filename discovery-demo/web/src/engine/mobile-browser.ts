// Phone and tablet WebKit/Chrome can suspend a Web Audio graph even when a
// media element has a lock-screen session. Keep the native APK on its own engine.
export function mobileWeb(): boolean {
  return typeof window!=='undefined' && !!window.AirwaveNative?.docker &&
    (navigator.maxTouchPoints>0 || /iPhone|iPad|Android/i.test(navigator.userAgent));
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

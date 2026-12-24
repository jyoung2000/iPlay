/** Which shell the web bundle is running inside. The browser has no native downloader at all. */
export type ShellPlatform = 'android' | 'windows' | 'browser';

interface NativeWindow { AirwaveNative?: { downloads?: unknown; docker?: boolean } }

/**
 * Both shells expose the same `AirwaveNative` bridge, so the bridge alone cannot tell them apart;
 * the user agent is the discriminator. Verified against MainActivity.kt
 * (`addJavascriptInterface(Bridge(this), "AirwaveNative")`) and windows/preload.cjs
 * (`exposeInMainWorld('AirwaveNative', …)`).
 */
export function shellPlatform(): ShellPlatform {
  const native = (globalThis as unknown as NativeWindow).AirwaveNative;
  if (native?.docker) return 'browser';
  const android = /android/i.test(globalThis.navigator?.userAgent ?? '');
  if (typeof native?.downloads !== 'function') return android ? 'android' : 'browser';
  return android ? 'android' : 'windows';
}

/** Windows must wait for a saved opt-in, including during the first paint. */
export function preloadAllowed(windowsPreload?: boolean): boolean {
  return shellPlatform() !== 'windows' || windowsPreload === true;
}

// Hover and search callbacks can run before settings arrive or after the user
// switches tabs. Check the current preference when work actually starts.
let windowsPreload = false;
export function setWindowsPreload(enabled: boolean): void { windowsPreload = enabled; }
export function canWarmAudio(): boolean { return preloadAllowed(windowsPreload); }

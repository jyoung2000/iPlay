/**
 * MIC-WAIT-001 (owner, 2026-12-05): the search bar said "Waiting for microphone permission…" every time the Mic was
 * pressed, for the second or so the phone takes to open the microphone, although the permission had been given long
 * before. This asks whether the permission is really still to be given, so the screen can say what is true.
 */
export type MicPermission = 'granted' | 'prompt' | 'unknown';

interface Shell { micGranted?: () => boolean }

export async function micPermission(): Promise<MicPermission> {
  // The Android shell knows exactly: its WebView has no Permissions API answer for the microphone.
  const shell = (globalThis as { AirwaveNative?: Shell }).AirwaveNative;
  if (typeof shell?.micGranted === 'function') {
    try {
      return shell.micGranted() ? 'granted' : 'prompt';
    } catch {
      return 'unknown';
    }
  }
  try {
    const p = (globalThis.navigator as Navigator | undefined)?.permissions;
    if (!p?.query) return 'unknown';
    const s = await p.query({ name: 'microphone' as PermissionName });
    // "denied" is not a wait: opening the microphone fails at once and the help text takes over.
    return s.state === 'granted' ? 'granted' : s.state === 'prompt' ? 'prompt' : 'unknown';
  } catch {
    return 'unknown';
  }
}

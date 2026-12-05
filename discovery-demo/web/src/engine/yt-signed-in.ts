/**
 * YT-SIGNIN-FAST-001 (owner, 2026-12-05): "When youtube cookies/ api is loaded explicit songs should load just as fast as
 * non explicit ones, no need to force download workaround on them anymore. we can remove that once the user adds youtube
 * cookies".
 *
 * Whether a YouTube sign-in is saved on this device, mirrored here (never a cookie, only yes/no) so the source choices
 * can stop working around YouTube's age gate once it no longer applies: signed in, an age-restricted song plays from
 * YouTube itself, streamed like any other song, instead of from a public copy that has to download first. The
 * Settings card and the app's start-up keep it current; localStorage lets every page of the app read the same answer.
 */
const KEY = 'airwave.yt-signed-in.v1';

export function ytSignedIn(): boolean {
  try { return globalThis.localStorage?.getItem(KEY) === '1'; } catch { return false; }
}

export function setYtSignedIn(on: boolean): void {
  try { if (on) globalThis.localStorage?.setItem(KEY, '1'); else globalThis.localStorage?.removeItem(KEY); } catch { /* private mode */ }
}

/** A YouTube or YouTube Music link. */
export function isYouTubeLink(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch { return false; }
}

/**
 * The remembered source of a song, unless it is the old way round YouTube's age gate: signed in, a public copy that is
 * not already held on this device gives way to the song's own YouTube link (or a fresh lookup, which finds YouTube).
 */
export function rememberedSource(kept: string | null, own: string | null, held: (url: string) => boolean): string | null {
  if (kept && ytSignedIn() && !isYouTubeLink(kept) && !kept.startsWith('imported:') && !held(kept)) return own;
  return kept ?? own;
}

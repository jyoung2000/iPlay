import type { Track } from '../api';
import { explicitness } from './full-song-chain';

/**
 * EXPLICIT-PREFER-001 (owner, 2026-12-05): "a check box to prefer explicit version of song in settings ... so the user
 * can get explicit version of songs if an explicit version of the song exist when enabled, its okay to fallback to non
 * explicit but only when an explict doesnt exist".
 *
 * The setting itself lives in the engine's settings (`prefer_explicit`), which the source chain reads directly. This
 * mirror lets the places that play a YouTube Music song from its own id, without asking the chain, know when to ask:
 * a song YouTube Music itself marks clean goes through the chain, which keeps the clean id only when no explicit
 * version exists. Kept in localStorage so every page of the app (and a restart) sees the same answer.
 */
const KEY = 'airwave.prefer-explicit.v1';

export function preferExplicit(): boolean {
  try { return globalThis.localStorage?.getItem(KEY) === '1'; } catch { return false; }
}

export function setPreferExplicit(on: boolean): void {
  try { if (on) globalThis.localStorage?.setItem(KEY, '1'); else globalThis.localStorage?.removeItem(KEY); } catch { /* private mode */ }
}

/** The song's own YouTube Music id, unless explicit versions are preferred and this one is known to be clean. */
export function ownVideoId(track: Pick<Track, 'provider' | 'platform_id' | 'title'> & { explicit?: boolean | null }): string | null {
  if (track.provider !== 'ytmusic' || !track.platform_id) return null;
  return preferExplicit() && explicitness(track) === false ? null : track.platform_id;
}

/**
 * EXPLICIT-PREFER-001 (owner, 2026-12-05: "the discover and recommendation engine tries to find explicit version if it
 * exist"). Two catalogue rows the matcher calls the same recording are merged into one; with explicit preferred, a
 * known-clean row takes the explicit row's identity (its id, link and rating), so the song shown and played is the
 * explicit version. This costs nothing: both rows are already in hand. Rows of another provider only add their link.
 */
export function preferExplicitRow(kept: Record<string, unknown>, other: Record<string, unknown>): void {
  if (explicitness(other as never) !== true || explicitness(kept as never) !== false) return;
  const links = (kept['links'] ??= {}) as Record<string, unknown>;
  if (other['provider'] === kept['provider']) {
    kept['platform_id'] = other['platform_id'];
    kept['url'] = other['url'];
    if (other['title']) kept['title'] = other['title'];
    kept['explicit'] = true;
    links[String(other['provider'])] = { url: other['url'], id: other['platform_id'] };
  } else if (other['provider'] === 'ytmusic' || other['provider'] === 'deezer') {
    // The playable link of the explicit version; the source chain also prefers it when this row is played.
    links[String(other['provider'])] = { url: other['url'], id: other['platform_id'] };
  }
}

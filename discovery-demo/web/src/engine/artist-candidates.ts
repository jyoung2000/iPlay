/** Small discovery reads, not the artist page's full-discography allowance. */
import { pickSoundCloud } from './artist-extras';
import { cached } from './deezer';
import type { Store } from './store';
import { fold, matchRecordings, parseTitle } from './identity';
import { stripHandle, type Ctx, type SoundCloud } from './soundcloud';
import type { Track } from './track';

export const SC_ARTIST_UPLOAD_LIMIT = 8;
const PAGE_SIZE = 24;

/** Existing artist-extras account checks: verified matching name, or two known uploads.
 * Only one 24-upload page per account (at most two namesakes); never follows next_href or sets.
 * All calls inherit the caller's exact meter and cancellation token, with no allowance reserve.
 */
export async function artistCandidates(sc: SoundCloud, name: string, known: readonly Track[], c: Ctx, store?: Store): Promise<Track[]> {
  c.token?.check();
  const evidence = known.map(t => `${t.key}:${t.duration ?? ''}`).sort().join(';');
  return cached(c.refresh ? undefined : store, `sc:artist-candidates:v2:${fold(stripHandle(name))}:${evidence}`, 'metadata', 6 * 3600,
    () => readArtistCandidates(sc, name, known, c));
}

async function readArtistCandidates(sc: SoundCloud, name: string, known: readonly Track[], c: Ctx): Promise<Track[]> {
  c.token?.check();
  name = stripHandle(name).trim();
  if (!fold(name)) return [];
  const found = await sc.api(`/search/users?q=${encodeURIComponent(name)}&limit=10`, c);
  const users = ((found['collection'] ?? []) as Record<string, any>[])
    .map((u) => ({ ...u, username: stripHandle(u['username'] ?? '') }));
  const pick = pickSoundCloud(users, name);
  for (const account of pick.verified ? [pick.verified] : pick.maybe) {
    c.token?.check();
    const id = String(account['id']);
    if (!/^\d{1,15}$/.test(id)) continue;
    const data = await sc.api(`/users/${id}/tracks?limit=${PAGE_SIZE}&linked_partitioning=1`, c);
    const tracks = ((data['collection'] ?? []) as Record<string, any>[]).slice(0, PAGE_SIZE)
      .filter((x) => x?.['kind'] === 'track' && x['title'] && /^\d{1,15}$/.test(String(x['id'])))
      .map((x) => sc.toTrack(x)).filter(t => !t.artist_from_title);
    if (!pick.verified) {
      const matched = new Set(tracks.filter((t) => known.some((k) => matchRecordings({ ...k, artists: k.artists.map(stripHandle) }, t).verdict === 'same')).map((t) => parseTitle(t.title).core));
      if (matched.size < 2) continue;
    }
    // SNIP/BLOCK have no full-song link: not upload candidates. Keep the uploader's own credits,
    // not someone else's song that this account reposted or used in an 'Artist - Title' upload.
    return mergeArtistCandidates([], tracks.filter((t) => t.url && t.duration && t.duration > 0 && t.artists.some((a) => fold(a) === fold(name))))
      .slice(0, SC_ARTIST_UPLOAD_LIMIT);
  }
  return [];
}

/** Preserve catalogue priority on duplicates, while retaining unique uploads even when it answered. */
export function mergeArtistCandidates<T extends { key: string }>(catalogue: readonly T[], uploads: readonly T[]): T[] {
  const seen = new Set<string>();
  return [...catalogue, ...uploads].filter((t) => {
    if (!t.key || seen.has(t.key)) return false;
    seen.add(t.key); return true;
  });
}

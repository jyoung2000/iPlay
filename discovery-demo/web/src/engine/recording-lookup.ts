import { api, type Track } from '../api';
import { hubRequest } from './downloads';
import { fold, matchRecordings, type TrackLike } from './identity';
import { publicTracks, type PublicYouTubeVideo } from './public-youtube';
import { recordingLinks } from './recording-links';

type Lookup = { music: string; youtube: string; matched: boolean; preferYouTube?: true };
const recent = new Map<string, { until: number; result: Promise<Lookup>; background: boolean }>();
const windowMs = 15 * 60_000;
const mode = () => typeof window !== 'undefined' && window.AirwaveNative?.docker && window.AirwaveNative.hubMode;

// Only return official navigation links. A catalog result says nothing about
// the availability of audio in the listener's library.
function find(track: Track, rows: (TrackLike & { provider: string; platform_id: string })[]): Lookup {
  const known = recordingLinks(track);
  for (const row of rows.slice(0, 12)) {
    if (!row || !['ytmusic', 'youtube'].includes(row.provider) || typeof row.platform_id !== 'string' ||
        !/^[\w-]{11}$/.test(row.platform_id)) continue;
    const { music, youtube } = recordingLinks({ ...track, provider:'ytmusic', platform_id:row.platform_id, url:undefined });
    if (known.direct) {
      if (known.youtube === youtube) return { music, youtube, matched:true };
      continue;
    }
    // Public uploads often repeat the channel artist before the title.
    const title = (row.title ?? '').replace(/\s*[(\[]official (?:music video|video|audio)[)\]]\s*$/i, '');
    const prefix = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
    const name = prefix && fold(prefix[1]!) === fold(row.artist ?? '') ? prefix[2]! : title;
    if (matchRecordings(track, { ...row, title:name }).verdict === 'same') return { music, youtube, matched:true };
  }
  throw Error('No matching recording');
}

/** Call once for the selected or first missing song, never for a queue batch. */
export async function lookupRecording(track: Track, background = false): Promise<Lookup> {
  const { music, youtube } = recordingLinks(track);
  const fallback = { music, youtube, matched:false };
  const scope = mode();
  const artist = track.artist?.trim() || track.artists?.[0]?.trim();
  if (!scope || !artist || !track.title?.trim() || String(track.provider) === 'imported' ||
      track.provider === 'radio' || track.radio_station || track.kind === 'radio-programme') return fallback;
  // This lookup prepares navigation only. An idle queue already has a usable
  // provider link, so leave the catalog for playback and explicit recovery.
  if (background && (track.provider === 'soundcloud' || track.provider === 'spotify') && track.url) return fallback;
  const query = (artist + ' ' + track.title).normalize('NFC').trim().replace(/\s+/g, ' ');
  if (query.length > 200 || /https?:\/\/|[\x00-\x1f]/i.test(query)) return fallback;

  // The public catalog spends a shared daily quota. Coalesce simultaneous
  // opens, cache misses too, and bound automatic lookups during rapid skips.
  const now = Date.now();
  for (const [key, value] of recent) if (value.until <= now) recent.delete(key);
  const key = JSON.stringify([scope, query.toLowerCase(), track.version, track.duration, track.isrc, youtube]);
  const cached = recent.get(key);
  if (cached && (background || !cached.background)) return cached.result;
  if (!cached && recent.size >= 6) return fallback;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<Lookup>(resolve => { timer = setTimeout(() => resolve(fallback), 8000); });
  // A refused Music search is reported in sources even when the search API
  // itself returned 200. Keep the public result in the navigation UI only.
  let denied = false;
  const search = background ? api.search(query,controller.signal,['ytmusic'],undefined,true)
    : api.search(query,controller.signal,['ytmusic']);
  const musicSearch = search.then(r => {
    denied = /\bHTTP 403\b/.test(r.sources?.ytmusic?.detail ?? '');
    if (denied) throw Error('Music refused the search');
    return find(track, r.results);
  }, error => {
    denied = /\bHTTP 403\b/.test(String(error));
    throw error;
  });
  const publicSearch = () => hubRequest<{ items: PublicYouTubeVideo[] }>('youtube-public',
    {query,limit:8,...(background ? {background:true} : {})})
    .then((r): Lookup => ({ ...find(track, publicTracks(r.items)), preferYouTube:true }));
  // A speculative link should not race a healthy Music answer for shared quota.
  // A visible recovery keeps both paths available without waiting for a timeout.
  const lookup = background ? musicSearch.catch(() => {
    if (controller.signal.aborted || mode() !== scope) return fallback;
    return publicSearch();
  }) : Promise.any([musicSearch, publicSearch()]);
  const result = Promise.race([lookup, timeout])
    .catch(() => fallback)
    .then((found): Lookup => {
      if (mode() !== scope) return fallback;
      const entry = recent.get(key);
      if (found.matched && entry?.result === result) entry.background = false;
      return denied ? { ...found, preferYouTube:true } : found;
    })
    .finally(() => { clearTimeout(timer); controller.abort(); });
  recent.set(key, { until: now + windowMs, result, background });
  return result;
}

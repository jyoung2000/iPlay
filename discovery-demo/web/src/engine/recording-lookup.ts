import { api, type Track } from '../api';
import { hubRequest } from './downloads';
import { fold, matchRecordings, type TrackLike } from './identity';
import { publicTracks, type PublicYouTubeVideo } from './public-youtube';
import { recordingLinks } from './recording-links';

type Lookup = { music: string; youtube: string; matched: boolean };
const recent = new Map<string, { until: number; result: Promise<Lookup> }>();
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
export async function lookupRecording(track: Track): Promise<Lookup> {
  const { music, youtube } = recordingLinks(track);
  const fallback = { music, youtube, matched:false };
  const scope = mode();
  const artist = track.artist?.trim() || track.artists?.[0]?.trim();
  if (!scope || !artist || !track.title?.trim() || String(track.provider) === 'imported' ||
      track.provider === 'radio' || track.radio_station || track.kind === 'radio-programme') return fallback;
  const query = (artist + ' ' + track.title).trim().replace(/\s+/g, ' ');
  if (query.length > 200 || /https?:\/\/|[\x00-\x1f]/i.test(query)) return fallback;

  // The public catalog spends a shared daily quota. Coalesce simultaneous
  // opens, cache misses too, and bound automatic lookups during rapid skips.
  const now = Date.now();
  for (const [key, value] of recent) if (value.until <= now) recent.delete(key);
  const key = JSON.stringify([scope, query.toLowerCase(), track.version, track.duration, track.isrc, youtube]);
  const cached = recent.get(key);
  if (cached) return cached.result;
  if (recent.size >= 6) return fallback;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<Lookup>(resolve => { timer = setTimeout(() => resolve(fallback), 8000); });
  const musicSearch = api.search(query, controller.signal, ['ytmusic']).then(r => find(track, r.results));
  const publicSearch = hubRequest<{ items: PublicYouTubeVideo[] }>('youtube-public', {query,limit:8})
    .then(r => find(track, publicTracks(r.items)));
  const result = Promise.race([Promise.any([musicSearch, publicSearch]), timeout])
    .then(found => mode() === scope ? found : fallback, () => fallback)
    .finally(() => { clearTimeout(timer); controller.abort(); });
  recent.set(key, { until: now + windowMs, result });
  return result;
}

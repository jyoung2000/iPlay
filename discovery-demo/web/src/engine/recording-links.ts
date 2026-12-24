import type { Track } from '../api';

const videoId = /^[a-zA-Z0-9_-]{11}$/;
const watchHosts = new Set(['www.youtube.com', 'music.youtube.com', 'm.youtube.com', 'youtube.com']);

// Extract just the recording ID. Links opened by the listener never inherit
// credentials, tracking parameters, redirects or fragments from metadata.
function watchId(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1);
      if (videoId.test(id)) return id;
    }
    if (watchHosts.has(url.hostname) && url.pathname === '/watch') {
      const ids = url.searchParams.getAll('v');
      if (ids.length === 1 && ids[0] && videoId.test(ids[0])) return ids[0];
    }
  } catch { /* Non-URL metadata falls through to an external search. */ }
}

function recordingId(track: Track, artist: string) {
  const own = watchId(track.url);
  if (own) return own;
  if ((track.provider === 'ytmusic' || track.provider === 'youtube') && videoId.test(track.platform_id)) {
    return track.platform_id;
  }
  for (const source of track.also_on ?? []) {
    const other = watchId(source.url);
    if (other) return other;
  }
  // The listener supplied this specific watch page for the original recording.
  // Keep the mapping out of the playback engine and exclude alternate versions.
  if (track.title.trim().toLowerCase() === '#freepretti' && artist.toLowerCase() === 'prettifun' &&
      (!track.artists?.length || (track.artists.length === 1 && track.artists[0]?.trim().toLowerCase() === 'prettifun')) &&
      !track.version?.trim() && !track.versions?.length) return 'dH7sgGK9gdM';
}

export function recordingLinks(track: Track) {
  const artist = (track.artist?.trim() || (track.artists ?? []).join(', ')).trim();
  const id = recordingId(track, artist);
  if (id) return {
    youtube: `https://www.youtube.com/watch?v=${id}`,
    music: `https://music.youtube.com/watch?v=${id}`,
    direct: true,
  };
  const query = [artist, track.title].filter(Boolean).join(' ').trim();
  return {
    youtube: `https://www.youtube.com/results?${new URLSearchParams({ search_query: query })}`,
    music: `https://music.youtube.com/search?${new URLSearchParams({ q: query })}`,
    direct: false,
  };
}

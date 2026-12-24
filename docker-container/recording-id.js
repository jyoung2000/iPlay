// Pure ID matching shared by the browser's external links and the server's
// read-only library checks. These hints must never become download requests.
const videoId = /^[a-zA-Z0-9_-]{11}$/;
const watchHosts = new Set(['www.youtube.com', 'music.youtube.com', 'm.youtube.com', 'youtube.com']);
const valid = id => typeof id === 'string' && videoId.test(id);
const fold = text => typeof text === 'string' ? text.trim().toLowerCase() : '';

function watchId(value, external) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('https://')) return;
  // Only a plain public link may identify a file during sync. External
  // navigation can also strip a share link down to its public watch ID.
  if (!external && !/^https:\/\/(?:(?:music\.|www\.|m\.)?youtube\.com\/watch\?v=|youtu\.be\/)[\w-]{11}$/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.port || url.username || url.password) return;
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1);
      if (valid(id)) return id;
    }
    if (watchHosts.has(url.hostname) && url.pathname === '/watch') {
      const ids = url.searchParams.getAll('v');
      if (ids.length === 1 && valid(ids[0])) return ids[0];
    }
  } catch { /* Invalid metadata is never forwarded. */ }
}

function exactId(track, external) {
  const own = watchId(track.url, external);
  if (own) return own;
  if ((track.provider === 'ytmusic' || track.provider === 'youtube') && valid(track.platform_id)) return track.platform_id;
  if (valid(track.links?.ytmusic?.id)) return track.links.ytmusic.id;
  if (Array.isArray(track.also_on)) for (const source of track.also_on.slice(0, 32)) {
    const other = watchId(source?.url, external);
    if (other) return other;
  }
  // The listener supplied this watch page for the original recording only.
  const artists = Array.isArray(track.artists) ? track.artists : [];
  if (fold(track.title) === '#freepretti' && (fold(track.artist) || fold(artists[0])) === 'prettifun' &&
      (!artists.length || (artists.length === 1 && fold(artists[0]) === 'prettifun')) &&
      !fold(track.version) && !track.versions?.length) return 'dH7sgGK9gdM';
}

export function recordingUrls(track, external = false) {
  if (!track || track.provider === 'imported' || track.kind === 'radio-programme' || track.radio_station) return [];
  const id = exactId(track, external);
  return id ? [`https://music.youtube.com/watch?v=${id}`, `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}`] : [];
}

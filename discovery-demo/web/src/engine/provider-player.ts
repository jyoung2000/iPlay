import type { Playback, Track } from '../api';

// Build player URLs locally. Provider-supplied HTML and synced embed URLs are never rendered.
export function providerPlayer(provider: unknown, url: unknown): Playback['embed'] {
  if (typeof url !== 'string') return null;
  if (provider === 'spotify') {
    const id = /^https:\/\/open\.spotify\.com\/track\/([a-zA-Z0-9]{22})\/?(?:[?#].*)?$/.exec(url)?.[1];
    return id ? {provider, url:'https://open.spotify.com/embed/track/' + id} : null;
  }
  if (provider === 'soundcloud') {
    const path = /^https:\/\/(?:(?:www|m)\.)?soundcloud\.com\/([\w-]+\/[\w-]+)\/?(?:[?#].*)?$/.exec(url)?.[1];
    if (path) return {provider, url:'https://w.soundcloud.com/player/?url=' +
      encodeURIComponent('https://soundcloud.com/' + path) + '&auto_play=true&visual=false'};
  }
  return null;
}

export function withSpotifyOrigin(track: Track, options: Track[]): Track[] {
  if (track.provider !== 'spotify' || !providerPlayer('spotify',track.url)) return options;
  const link = {provider:track.provider,id:track.platform_id,url:track.url!} as const;
  const title = (t: Track) => t.title.trim().normalize('NFC').toLowerCase();
  return options.map(t => title(t) === title(track) && !t.also_on?.some(a => a.provider === 'spotify')
    ? {...t,also_on:[...t.also_on ?? [],link]} : t);
}

import type { Track } from '../api';

import { recordingUrls } from '../../../../docker-container/recording-id.js';

export function recordingLinks(track: Track) {
  const artist = (track.artist?.trim() || (track.artists ?? []).join(', ')).trim();
  const [music, youtube] = recordingUrls(track,true);
  if (youtube && music) return {youtube,music,direct:true};
  const query = [artist, track.title].filter(Boolean).join(' ').trim();
  return {
    youtube: `https://www.youtube.com/results?${new URLSearchParams({ search_query: query })}`,
    music: `https://music.youtube.com/search?${new URLSearchParams({ q: query })}`,
    direct: false,
  };
}

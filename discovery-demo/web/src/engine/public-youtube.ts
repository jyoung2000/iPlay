import { makeTrack, release, type Track } from './track';

/** Public metadata from Docker. Credentials and account data have no place in a worker or page. */
export interface PublicYouTubeVideo {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  duration: number;
  thumbnail: string;
}
export type PublicYouTubeSearch = (query: string, limit: number, fallback?: boolean) => Promise<PublicYouTubeVideo[]>;

/** Build canonical catalog references from the validated IDs. Only the
 * existing artist-credit and variant filters can admit them to a queue. */
export function publicTracks(videos: PublicYouTubeVideo[]): Track[] {
  if (!Array.isArray(videos)) return [];
  const out: Track[] = [];
  for (const v of videos.slice(0, 10)) {
    if (typeof v?.id !== 'string' || !/^[\w-]{11}$/.test(v.id) ||
        typeof v.channelId !== 'string' || !/^UC[\w-]{22}$/.test(v.channelId) ||
        typeof v.channelTitle !== 'string' || typeof v.title !== 'string' ||
        !Number.isFinite(v.duration) || v.duration < 10 || v.duration > 1200) continue;
    const artist = v.channelTitle.trim().replace(/ - Topic$/i, '').trim();
    const title = v.title.trim();
    if (!artist || !title) continue;
    out.push(makeTrack({
      provider: 'ytmusic', platformId: v.id, title, artists: [artist], artistIds: {ytmusic: v.channelId},
      kind: 'song', duration: v.duration, artwork: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
      url: `https://music.youtube.com/watch?v=${v.id}`,
      rel: typeof v.publishedAt === 'string' ? release(v.publishedAt.slice(0, 10), 'upload', 'YouTube') : null,
    }));
  }
  return out;
}

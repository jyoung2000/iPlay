import type { Track, ArtistTarget } from './api';
export type AlbumTarget = { id: string; single?: boolean } | { track: Track };
export const albumTargetKey = (t: AlbumTarget): string => ('id' in t ? t.id : `track:${t.track.key}`);
export const artistTargetKey = (t: ArtistTarget): string => t.id ?? `name:${(t.name ?? '').toLowerCase()}`;

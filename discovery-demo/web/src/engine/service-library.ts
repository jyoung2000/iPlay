import type { PlaylistItem, PlaylistSummary, Track } from '../api';
import { songFromTrack, type NativeFolder } from './media-native';
import { LibraryContexts, type LibrarySnapshot } from './service-actor';

export type ServicePlaylist = Pick<PlaylistSummary,'id'|'name'|'album'> & {items:Pick<PlaylistItem,'key'|'track'>[]};

/** PLAYLIST-PARITY-001: the database owner, not a mounted phone screen, supplies car playlists. */
export class ServiceLibrary {
  private current: LibrarySnapshot;
  private pending: Promise<void> = Promise.resolve();
  private lastLists?: ServicePlaylist[];
  private signature = '';
  constructor(private readonly d: {
    initial: LibrarySnapshot;
    contexts: LibraryContexts;
    read: () => Promise<ServicePlaylist[]>;
    publish: (folders: NativeFolder[]) => void;
    source?: (track: Track) => string | null;
  }) { this.current = d.initial; }

  snapshot(): LibrarySnapshot { return this.current; }

  /** A subsequent playlist refresh must not bring back the pre-clear queue. */
  replaceQueue(tracks: readonly Track[]): void {
    const held = new Set(this.current.playlists.flatMap(p => p.songs.map(s => s.id)));
    const byKey = new Map(this.current.tracks.filter(t => held.has(t.key)).map(t => [t.key, t]));
    for (const t of tracks) byKey.set(t.key, t);
    this.current = { ...this.current, tracks: [...byKey.values()], songs: tracks.map(t => ({ id: t.key })) };
    this.d.contexts.replace(this.current);
  }

  /** Serialize reads so a delayed earlier snapshot can never overwrite a later one. */
  refresh(reason: 'library' | 'sources' = 'library'): Promise<void> {
    const run = this.pending.catch(() => undefined).then(async () => {
      // Download ticks only change file readiness. Reuse the last successful
      // list read, never a snapshot taken before a pending edit completed.
      const lists = reason === 'sources' && this.lastLists ? this.lastLists : await this.d.read();
      this.lastLists = lists;
      const tracks = new Map(this.current.tracks.map(t => [t.key, t]));
      const folders: NativeFolder[] = lists.map(list => ({
        id: list.id, title: list.name,
        songs: list.items.flatMap(item => {
          const t = item.track;
          if (!t || t.key !== item.key) return [];
          tracks.set(t.key, t);
          const source = this.d.source?.(t) ?? null;
          return [songFromTrack(t, source !== null, source)];
        }),
        ...(list.album ? { album: true, artist: list.album.artist, artwork: list.album.artwork } : {}),
      }));
      this.current = {
        songs: this.current.songs,
        playlists: folders.map(f => ({ id: f.id, songs: f.songs.map(s => ({ id: s.id })) })),
        tracks: [...tracks.values()],
      };
      this.d.contexts.replace(this.current);
      const signature = JSON.stringify(folders);
      if (signature !== this.signature) {
        this.d.publish(folders);
        this.signature = signature;
      }
    });
    this.pending = run;
    return run;
  }
}

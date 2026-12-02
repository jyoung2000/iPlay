import type { PlaylistSummary, Track } from '../api';
import { songFromTrack, type NativeFolder } from './media-native';
import { LibraryContexts, type LibrarySnapshot } from './service-actor';

/** PLAYLIST-PARITY-001: the database owner, not a mounted phone screen, supplies car playlists. */
export class ServiceLibrary {
  private current: LibrarySnapshot;
  private pending: Promise<void> = Promise.resolve();
  private signature = '';
  constructor(private readonly d: {
    initial: LibrarySnapshot;
    contexts: LibraryContexts;
    read: () => Promise<PlaylistSummary[]>;
    publish: (folders: NativeFolder[]) => void;
    source?: (track: Track) => string | null;
  }) { this.current = d.initial; }

  snapshot(): LibrarySnapshot { return this.current; }

  /** Serialize reads so a delayed earlier snapshot can never overwrite a later one. */
  refresh(): Promise<void> {
    const run = this.pending.catch(() => undefined).then(async () => {
      const lists = await this.d.read();
      const tracks = new Map(this.d.initial.tracks.map(t => [t.key, t]));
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
        songs: this.d.initial.songs,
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

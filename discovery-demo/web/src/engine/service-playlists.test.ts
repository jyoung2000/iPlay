// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { pushServicePlaylists, songFromTrack, type NativeFolder } from './media-native';
import type { Track } from '../api';
afterEach(() => { delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative; });
it('sends the entire saved library in bounded ordered parts without touching playback state', () => {
  const media = vi.fn();
  (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { media };
  const folders: NativeFolder[] = Array.from({ length: 8 }, (_, p) => ({ id: `p${p}`, title: `Playlist ${p}`, songs: Array.from({ length: 500 }, (_, n) => songFromTrack({ key: `${p}:${n}`, title: `Song ${n}`, artists: ['Artist'], artwork: `https://example.test/${'a'.repeat(900)}` } as Track, false)) }));
  folders.push({ id: 'empty', title: 'Empty', songs: [] });
  pushServicePlaylists(folders);
  const messages = media.mock.calls.map(([json]) => { expect(json.length).toBeLessThan(240_000); return JSON.parse(json); });
  expect(messages.length).toBeGreaterThan(1);
  const parts = messages.map(m => { expect(m.state).toBeUndefined(); return m.playlistSnapshot; });
  expect(parts.map(p => p.index)).toEqual(parts.map((_, i) => i));
  expect(new Set(parts.map(p => p.revision)).size).toBe(1);
  expect(parts.every(p => p.count === parts.length)).toBe(true);
  const rebuilt = new Map<string, string[]>();
  for (const part of parts) for (const f of part.playlists) {
    if (!f.append) rebuilt.set(f.id, []);
    rebuilt.get(f.id)!.push(...f.songs.map((s: { id: string }) => s.id));
  }
  expect([...rebuilt]).toEqual(folders.map(f => [f.id, f.songs.map(s => s.id)]));
});
it('publishes a known empty library as a complete replacement', () => {
  const media = vi.fn();
  (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { media };
  pushServicePlaylists([]);
  expect(JSON.parse(media.mock.calls[0]![0]).playlistSnapshot).toMatchObject({ index: 0, count: 1, playlists: [] });
});

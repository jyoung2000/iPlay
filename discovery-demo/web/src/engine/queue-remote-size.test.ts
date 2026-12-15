import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { makeTag, type Tag } from './genres';
import { RemoteQueue, QUEUE_BRIDGE_TAGS, type WatchTimer } from './queue-remote';

const timer: WatchTimer = { set: () => 0, clear: () => undefined };
const reggae = makeTag('reggae', 'Deezer album genre', 'album', 0.8)!;
const dancehall = makeTag('dancehall', 'MusicBrainz artist tags', 'artist', 0.8)!;
const hiphop = makeTag('hip-hop', 'MusicBrainz artist tags', 'artist', 0.8)!;

const song = (i: number, tags: Tag[]): Track => ({
  key: `artist ${i}|song ${i}|`, id: `dz:${i}`, title: `Song ${i}`, artist: `Artist ${i}`, artists: [`Artist ${i}`],
  album: `Album ${i}`, provider: 'deezer', url: `https://www.deezer.com/track/${i}`, artwork: `https://cdn-images.dzcdn.net/images/cover/${'a'.repeat(32)}/500x500.jpg`,
  duration: 200, tags,
} as unknown as Track);

describe('the queue handed to the service (QUEUE-BRIDGE-SIZE-001)', () => {
  it('sends each tag once, so a song whose tags were repeated hundreds of times does not stop the whole queue', async () => {
    const request = vi.fn(async () => ({ status: 200, body: {}, cacheSnapshot: { tracks: [], expired: [] } }));
    const q = new RemoteQueue({ request }, () => 0, timer);
    const bloated = Array.from({ length: 211 }, () => [reggae, dancehall, hiphop]).flat();
    q.update([song(1, bloated), song(2, [reggae])]);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    const sent = (request.mock.calls[0] as unknown as [string, string, { tracks: Track[] }])[2].tracks;
    expect(sent[0]!.tags!.map((t) => t.name)).toEqual(['reggae', 'dancehall', 'hip-hop']);
    // An ordinary song goes over exactly as it is.
    expect(sent[1]).toEqual(song(2, [reggae]));
  });

  it('keeps the owner\'s measured queue (791 songs, 76 with 500+ repeated tags) under the bridge limit', async () => {
    const request = vi.fn(async () => ({ status: 200, body: {}, cacheSnapshot: { tracks: [], expired: [] } }));
    const q = new RemoteQueue({ request }, () => 0, timer);
    const tracks = Array.from({ length: 791 }, (_, i) => song(i, i < 76 ? Array.from({ length: 180 }, () => [reggae, dancehall, hiphop]).flat() : [reggae, hiphop]));
    // Before the fix this list alone was over the 2,000,000-character limit the client and the shell enforce.
    expect(JSON.stringify({ method: 'POST', path: '/_native/queue/update', body: { tracks } }).length).toBeGreaterThan(2_000_000);
    q.update(tracks);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    const [method, path, body] = request.mock.calls[0] as unknown as [string, string, unknown];
    expect(JSON.stringify({ method, path, body }).length).toBeLessThan(1_000_000);
  });

  it('caps how many distinct tags one song carries over the bridge', async () => {
    const request = vi.fn(async () => ({ status: 200, body: {}, cacheSnapshot: { tracks: [], expired: [] } }));
    const q = new RemoteQueue({ request }, () => 0, timer);
    const many = Array.from({ length: 60 }, (_, i) => makeTag(`genre${i}`, 'x', 'album', 0.5) ?? { ...reggae, name: `genre${i}` });
    q.update([song(1, many)]);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    const sent = (request.mock.calls[0] as unknown as [string, string, { tracks: Track[] }])[2].tracks;
    expect(sent[0]!.tags!.length).toBe(QUEUE_BRIDGE_TAGS);
  });
});

it('polls a large queue without resending artwork and genre tags or piling up slow requests', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const request = vi.fn(async (_method: string, _path: string, _data: unknown) => {
    await wait;
    return { status: 200, body: {}, cacheSnapshot: { tracks: [], expired: [] } };
  });
  let now = 0;
  const q = new RemoteQueue({ request }, () => now, timer);
  const tracks = Array.from({ length: 500 }, (_, i) => song(i, [reggae, hiphop]));
  q.snapshotFor(tracks);
  now += 3000;
  q.snapshotFor(tracks);
  const sent = (request.mock.calls[0]![2] as { tracks: Track[] }).tracks;
  release();
  expect(request).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(500);
  expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(tracks).length / 4);
  expect(sent.map(t => t.key)).toEqual(tracks.map(t => t.key));
  expect(sent[0]).not.toHaveProperty('tags');
  expect(sent[0]).not.toHaveProperty('artwork');
});

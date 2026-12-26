// MIX-QUEUE-001: the Sound card must describe the songs actually loaded in the queue and
// starting seeds, so a linked Docker view matches Android instead of a stale browser history.
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

const port = { request: async () => { throw new Error('no network in this test'); } } as unknown as HttpPort;
const song = (n: number, genre: string) => ({
  key: `dz:${n}`, id: String(n), title: `Song ${n}`, artists: [`Artist ${n}`],
  genres: [genre], tags: [{ name: genre, weight: 1 }], provider: 'deezer', platform_id: String(n),
});
const item = (n: number, genre: string) => ({ track: song(n, genre), playback: { open: [], preview: null, embed: null } });

describe('Queue mix', () => {
  it('counts and places every loaded queue row and starting seed, not the browser play history', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.setSeeds([song(1, 'Rock')]);
    await store.put('last_result', { items: [item(2, 'Electronic'), item(3, 'Rock'), item(4, 'Jazz')] });
    await store.addFeedback('p1', 'dz:99', 'complete', 'Artist 99', song(99, 'Pop'), null);
    const api = new LocalApi({ store, port, encoder: null });
    const res = await api.handle('GET', '/api/queue/mix');
    expect(res.status).toBe(200);
    const body = res.body as { songs: number; taste: { genres: { name: string; score: number }[] } | null };
    expect(body.songs).toBe(4);
    const scores = Object.fromEntries((body.taste?.genres ?? []).map((g) => [g.name, g.score]));
    expect(scores['Rock']).toBeGreaterThan(scores['Electronic'] ?? 0);
    expect(scores['Electronic']).toBeCloseTo(scores['Jazz'] ?? 0, 5);
    expect(scores['Pop']).toBeUndefined();
  });
});

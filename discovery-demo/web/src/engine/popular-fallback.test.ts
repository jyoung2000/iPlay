// POPULAR-FALLBACK-001: with nothing to go on yet, Find new music loads random popular catalog songs instead of
// refusing with 'Nothing to go on yet'. Opening/using the app fresh never shows that error.
import { describe, expect, it } from 'vitest';
import { LocalApi, START_QUEUE_TARGET } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));
const track = (id: number, artist = `Artist ${id % 11}`) => ({
  id, title: `Popular Track ${id}`, duration: 200, artist: { id: id % 300 + 1, name: artist },
  album: { id: id + 5000, title: `Album ${id}`, cover_medium: 'art' }, readable: true, rank: 800000,
  preview: `https://cdns-preview.test/${id}.mp3`, link: `https://www.deezer.com/track/${id}`,
});
const item = (id: number) => ({ track: { key: `dz:${id}`, title: `Popular Track ${id}`, artists: [`Artist ${id % 11}`], provider: 'deezer', platform_id: String(id), url: `https://www.deezer.com/track/${id}` }, playback: { open: [{ provider: 'deezer', url: `https://www.deezer.com/track/${id}` }], preview: `https://cdns-preview.test/${id}.mp3`, embed: null } });

function catalogApi(store: Store, asked: string[], genres = [{ id: 132, name: 'Pop' }, { id: 116, name: 'Hip Hop' }]) {
  const port = { request: async ({ url }: { url: string }) => {
    const u = new URL(url);
    asked.push(u.pathname + u.search);
    if (u.pathname === '/genre') return { status: 200, headers: {}, body: encode({ data: genres }) };
    const m = /^\/chart\/(\d+)\/tracks$/.exec(u.pathname);
    if (m) {
      const genre = Number(m[1]) || 1;
      const limit = Math.min(100, Number(u.searchParams.get('limit') ?? 50));
      return { status: 200, headers: {}, body: encode({ data: Array.from({ length: limit }, (_, i) => track(genre * 1000 + i)) }) };
    }
    return { status: 404, headers: {}, body: encode({}) };
  } } as unknown as HttpPort;
  return new LocalApi({ store, port, encoder: null });
}

async function finish(api: LocalApi, id: string) {
  for (let i = 0; i < 600; i++) {
    const st = (await api.handle('GET', `/api/jobs/${id}`)).body as { done: boolean; error?: string | null; result?: Record<string, unknown> };
    if (st.done) return st;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('discovery job did not finish');
}

describe('random popular music when there is nothing to go on yet', () => {
  it('a fresh press loads at least fifty popular songs from random catalog charts instead of an error', async () => {
    const store = await Store.open(new MemoryBackend());
    const asked: string[] = [];
    const api = catalogApi(store, asked);
    const res = await api.handle('POST', '/api/recommend', {});
    expect(res.status).toBe(200);
    const id = String((res.body as { job: string }).job);
    const done = await finish(api, id);
    expect(done.error).toBeFalsy();
    const result = store.get<{ items: { track: { key: string } }[]; started_from?: string }>('last_result');
    expect(result?.items.length).toBeGreaterThanOrEqual(50);
    expect(new Set(result?.items.map((x) => x.track.key)).size).toBe(result?.items.length);
    expect(result?.started_from).toMatch(/popular music/i);
    expect(asked).toContain('/genre');
    expect(asked.some((p) => /^\/chart\/(132|116)\/tracks/.test(p))).toBe(true);
  });

  it('adds new popular songs when the opening queue already holds the global chart', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.put('last_result', { items: Array.from({ length: START_QUEUE_TARGET }, (_, i) => item(i + 1)) });
    const asked: string[] = [];
    const api = catalogApi(store, asked);
    const res = await api.handle('POST', '/api/recommend', {});
    expect(res.status).toBe(200);
    const done = await finish(api, String((res.body as { job: string }).job));
    expect(done.error).toBeFalsy();
    const result = store.get<{ items: { track: { key: string } }[] }>('last_result');
    expect(result!.items.length).toBeGreaterThanOrEqual(START_QUEUE_TARGET + 50);
    expect(new Set(result!.items.map((x) => x.track.key)).size).toBe(result!.items.length);
    expect(result!.items.some((x) => /Popular Track (132|116)\d+/.test((x.track as { title?: string }).title ?? ''))).toBe(true);
    expect(asked.some((p) => /^\/chart\/(132|116)\/tracks/.test(p))).toBe(true);
  });

  it('an unrecorded listening request is skipped quietly, never with the nothing-to-go-on error', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = catalogApi(store, []);
    const res = await api.handle('POST', '/api/recommend', { trigger: 'listening', played: [], current_key: null });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/Nothing to go on yet/);
  });
});

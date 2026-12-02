import { describe, expect, it } from 'vitest';
import { SoundCloud } from './soundcloud';
import { Http, HostPacer, CancelToken, Meter } from './net';
import { Store, MemoryBackend } from './store';
import { Pipeline, Job } from './pipeline';
import { DEFAULT_ENGINE } from './config';
import { makeTrack } from './track';

const raw = (id: number, title = 'Song', artist = 'Tooly?') => ({ kind: 'track', id, title, duration: 136000, user: { username: artist }, permalink_url: `https://soundcloud.com/artist/song-${id}` });
const seed = makeTrack({ provider: 'deezer', platformId: '1', title: 'Song', artists: ['Tooly?(@walkinghardt)'], duration: 136, url: '' });
async function fixture() {
  const store = await Store.open(new MemoryBackend());
  await store.cachePut('sc:client_id', 'meta', 'x'.repeat(32), 86400);
  const seen: string[] = [];
  const sc = new SoundCloud(new Http({ request: async (req) => {
    const u = new URL(req.url); seen.push(u.pathname + u.search);
    const body = u.pathname === '/resolve' ? raw(1, 'Fresh') : u.pathname.endsWith('/related') ? { collection: [raw(Number(u.pathname.split('/')[2]) + 100, 'Unique SC cut')] } : { collection: [raw(1)] };
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
  } }, new HostPacer({}, 0)), store);
  return { store, sc, seen };
}

describe('bounded cross-platform SoundCloud discovery', () => {
  it('related caches are isolated by numeric platform ID even when both URLs are empty', async () => {
    const { sc, seen } = await fixture();
    const a = sc.toTrack({ ...raw(1), policy: 'SNIP' });
    const b = sc.toTrack({ ...raw(2), policy: 'BLOCK' });
    expect((await sc.related(a, 2))[0]?.platform_id).toBe('101');
    expect((await sc.related(b, 2))[0]?.platform_id).toBe('102');
    expect(seen.filter((x) => x.includes('/related'))).toHaveLength(2);
    await expect(sc.related({ ...a, platform_id: '1/evil' }, 2)).rejects.toThrow(/id/i);
  });
  it('refresh bypasses resolve cache, and the old mapping namespace is not read', async () => {
    const { sc, store, seen } = await fixture();
    const url = 'https://soundcloud.com/artist/song';
    await store.cachePut(`sc:track:${url}`, 'track', { ...seed, title: 'Old decorated mapping' }, 86400);
    expect((await sc.resolveLink(url)).title).toBe('Fresh');
    await sc.resolveLink(url); await sc.resolveLink(url, { refresh: true });
    expect(seen.filter((x) => x.startsWith('/resolve'))).toHaveLength(2);
  });
  it('normalizes handle decorations in publisher credits, not only uploader names', async () => {
    const { sc } = await fixture();
    expect(sc.toTrack({ ...raw(1), publisher_metadata: { artist: 'Tooly?(@walkinghardt)' } }).artists).toEqual(['Tooly?']);
  });
  it('non-SC seed reaches unique SC related candidates in the final capped gather', async () => {
    const { sc, store } = await fixture();
    const p = new Pipeline(store, null as never, {} as never, {} as never, sc, { search: async () => [] } as never, null, null);
    const job = new Job('sc-bridge');
    const out = await p.gather(job, [seed], { [seed.key]: { dz: null, ytm_vid: null } }, DEFAULT_ENGINE, false);
    expect(out.cands.some((x) => x['platform_id'] === '101' && x['provider'] === 'soundcloud')).toBe(true);
    expect(out.cands.length).toBeLessThanOrEqual(DEFAULT_ENGINE.mergedCap);
    expect(Object.entries(job.sources).find(([k]) => k.startsWith('soundcloud-recommended:'))?.[1]['count']).toBeGreaterThan(0);
  });
  it('rejects fuzzy, wrong-duration and wrong-version bridges, and forwards the original context', async () => {
    const { sc } = await fixture();
    const c = { token: new CancelToken(), meter: new Meter(1000, 2000) };
    const originalSearch = sc.search.bind(sc);
    let context: unknown;
    for (const bad of [
      { title: 'Some Other Song' }, { duration: 100 }, { title: 'Song (Remix)' }, { artists: ['Namesake'] },
    ]) {
      sc.search = async (_q, limit, ctx) => { expect(limit).toBe(5); context = ctx; return [{ ...seed, provider: 'soundcloud', platform_id: '1', artists: ['Tooly?'], ...bad }]; };
      expect(await sc.recordingBridge(seed, c)).toBeNull();
      expect(context).toBe(c);
    }
    sc.search = originalSearch;
    c.token.cancel('stop');
    await expect(sc.recordingBridge(seed, c)).rejects.toThrow(/stop/);
  });
  it('never bridges more than three non-SC seeds and preserves source/merged caps', async () => {
    const { sc, store } = await fixture();
    let calls = 0;
    sc.recordingBridge = async () => { calls++; return sc.toTrack(raw(1)); };
    const seeds = Array.from({ length: 8 }, (_, i) => ({ ...seed, key: `${seed.key}-${i}` }));
    const profiles = Object.fromEntries(seeds.map((s) => [s.key, { dz: null, ytm_vid: null }]));
    const cfg = { ...DEFAULT_ENGINE, perSourceCap: 2, mergedCap: 2 };
    const p = new Pipeline(store, null as never, {} as never, {} as never, sc, { search: async () => [] } as never, null, null);
    const out = await p.gather(new Job('bridge-cap'), seeds, profiles, cfg, false);
    expect(calls).toBe(3);
    expect(out.cands.length).toBeLessThanOrEqual(2);
  });
});

// Opt-in: public metadata only, with a real Apple seed and the production SoundCloud bridge.
it.skipIf(process.env['LIVE_SC'] !== '1')('live public metadata yields a unique SoundCloud candidate in final gather', async () => {
  const lookup = await fetch('https://itunes.apple.com/lookup?id=1674411599', { signal: AbortSignal.timeout(12000) });
  const data = await lookup.json() as { results: { trackId: number; trackName: string; artistName: string; trackTimeMillis: number; trackViewUrl: string }[] };
  const a = data.results[0]!;
  expect(a.trackName).toBe('Nothing');
  const liveSeed = makeTrack({ provider: 'apple', platformId: String(a.trackId), title: a.trackName, artists: [a.artistName], duration: a.trackTimeMillis / 1000, url: a.trackViewUrl });
  const store = await Store.open(new MemoryBackend());
  const http = new Http({ request: async (req, signal) => {
    const response = await fetch(req.url, { headers: req.headers, ...(signal ? { signal } : {}) });
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: new Uint8Array(await response.arrayBuffer()) };
  } }, new HostPacer({}, 0));
  const sc = new SoundCloud(http, store);
  const p = new Pipeline(store, http, {} as never, {} as never, sc, { search: async () => [] } as never, null, null);
  const job = new Job('live-sc'); job.meter = new Meter(2000000, 5000000);
  const gathered = await p.gather(job, [liveSeed], { [liveSeed.key]: { dz: null, ytm_vid: null } }, DEFAULT_ENGINE, false);
  const unique = gathered.cands.filter((t) => t['provider'] === 'soundcloud' && t['key'] !== liveSeed.key);
  console.log('LIVE_SC_FINAL_GATHER', JSON.stringify({ seed: { id: liveSeed.id, title: liveSeed.title, artists: liveSeed.artists, duration: liveSeed.duration }, finalCount: gathered.cands.length, unique: unique.slice(0, 5).map((t) => ({ id: t['id'], title: t['title'], artists: t['artists'], duration: t['duration'], provenance: t['provenance'] })), sources: job.sources }));
  expect(unique.length).toBeGreaterThan(0);
  expect(unique.some((t) => (t['provenance'] as { source: string }[]).some((x) => x.source === 'soundcloud-recommended'))).toBe(true);
}, 60000);

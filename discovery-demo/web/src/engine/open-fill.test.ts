// START-QUEUE-100-001 + AGE-SLIDER-001 settings plumbing (owner, 2026-12-06): "The app should always start with
// a queue of atleast 100 songs ... so the user can open the app and immediately pick from 100 songs" and the
// Older↔Newer slider that "can replace the prefer new releases check box".
import { describe, expect, it } from 'vitest';
import { RESERVE_KEY } from './budget';
import { LocalApi, START_QUEUE_TARGET } from './local-api';
import { MemoryBackend, Store } from './store';
import { playbackFor } from './shape';
import type { HttpPort } from './net';

const port = { request: async () => { throw new Error('no network in this test'); } } as unknown as HttpPort;
const apiOf = async (prime?: (store: Store) => Promise<void>) => {
  const store = await Store.open(new MemoryBackend());
  if (prime) await prime(store);
  const api = new LocalApi({ store, port, encoder: null });
  return { store, api };
};
const song = (n: number) => ({ key: `dz:${n}`, title: `Song ${n}`, artists: [`Artist ${n % 7}`], genres: ['Rap/Hip Hop'], provider: 'deezer', platform_id: String(n), url: `https://www.deezer.com/track/${n}` });
const item = (n: number) => ({ track: song(n), playback: { open: [{ provider: 'deezer', url: song(n).url }], preview: `https://cdn.example/${n}.mp3`, embed: null } });
const done = async (api: LocalApi, id: string) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const st = (await api.handle('GET', `/api/jobs/${id}`)).body as { done: boolean; error?: string | null };
    if (st.done) return st;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('Open fill did not finish');
};

describe('the Older↔Newer slider replaces the checkbox in settings (AGE-SLIDER-001)', () => {
  it('a ticked checkbox from an older build opens as a full Newer lean; unticked as the middle', async () => {
    for (const [fresh, want] of [[true, 1.0], [false, 0.5]] as const) {
      const { api } = await apiOf((s) => s.put('settings', { fresh }));
      const got = (await api.handle('GET', '/api/settings')).body as Record<string, unknown>;
      expect(got['newness']).toBe(want);
      expect('fresh' in got).toBe(false);
      expect(got['popularity']).toBe(0.5);
      // A 100-song opening list is streamable, not an order to download 100 full recordings at startup; the
      // owner's 2026-12-06 default (100) is how many of the list the queue DOES preload ahead of a Play press.
      expect(got['preload_target']).toBe('count');
      expect(got['preload_count']).toBe(100);
    }
  });

  it('an older page still sending the checkbox body is understood as the slider it means', async () => {
    const { api } = await apiOf();
    const put = await api.handle('PUT', '/api/settings', { fresh: true });
    expect((put.body as Record<string, unknown>)['newness']).toBe(1.0);
    const back = await api.handle('PUT', '/api/settings', { fresh: false });
    expect((back.body as Record<string, unknown>)['newness']).toBe(0.5);
  });

  it('both sliders store, clamp and answer back', async () => {
    const { api } = await apiOf();
    const put = await api.handle('PUT', '/api/settings', { newness: 0.3, popularity: 1.7 });
    const body = put.body as Record<string, unknown>;
    expect(body['newness']).toBe(0.3);
    expect(body['popularity']).toBe(1); // clamped to the dial's end
    expect(((await api.handle('GET', '/api/settings')).body as Record<string, unknown>)['popularity']).toBe(1);
    expect((await api.handle('PUT', '/api/settings', { popularity: 'loud' })).status).toBe(400);
  });
});

describe('the app opens onto a filling queue (START-QUEUE-100-001)', () => {
  it('rechecks synced listening while idle without starting a new queue or touching a playlist', async () => {
    const { api, store } = await apiOf();
    const check = async () => (await api.handle('POST','/api/recommend',{trigger:'open',reserve:true})).body as {job:string|null};
    expect((await check()).job).toBeNull();
    await store.setSeeds([song(1000)]);
    await store.put('last_result',{items:Array.from({length:71},(_,i)=>item(i))});
    expect((await check()).job).toBeNull();
    await store.addFeedback('phone','yt:0','skip','Artist 0',{...song(0),key:'yt:0'},0);
    await store.put('queue_playlist',{id:'saved'});
    expect((await check()).job).toBeNull();
    store.drop('queue_playlist');
    await store.put('settings',{discover_while_listening:false});
    expect((await check()).job).toBeNull();
    await store.put('settings',{discover_while_listening:true});
    const {job} = await check();
    expect(job).toBeTruthy();
    await api.handle('DELETE','/api/jobs/'+job);
  });

  it('keeps fifty distinct unheard songs with a small batch, a synced listen and an unavailable row', async () => {
    const { api, store } = await apiOf(async s => {
      await s.put('settings', { queue_size: 5, preload_count: 1 });
      await s.setSeeds([song(1000)]);
      const rows = Array.from({ length: 43 }, (_, i) => item(i));
      await s.put('last_result', {items:[...rows, {...item(10),track:{...song(10),key:'alias'}}]});
      await s.addSyncedEvents([{event_id:'other-device', key:'youtube:1', kind:'partial', ts:1,
        artist:'Artist 1', track:{...song(1),key:'youtube:1'}, listened:15}]);
    });
    api.unavailableForPreload = key => key === 'dz:2';
    let batches = 0;
    const played = new Set(['dz:0']);
    expect(api.unheardQueueCount(played)).toBe(40);
    Object.assign(api, { runJob: async () => {
      batches++;
      const before = store.get<{items:ReturnType<typeof item>[]}>('last_result')!.items;
      await store.put('last_result',{items:[...before,...Array.from({length:5},(_,i)=>item(before.length+i))]});
    }});
    const response = (await api.handle('POST','/api/recommend',{trigger:'queue', current_key:'dz:0'})).body as {job:string};
    expect((await done(api,response.job)).error).toBeFalsy();
    expect(batches).toBe(2);
    expect(api.unheardQueueCount(played)).toBe(50);
  });

  it('stops a short listening fill on a dry batch instead of spinning on the same providers', async () => {
    const { api } = await apiOf(async s => {
      await s.setSeeds([song(1000)]);
      await s.put('last_result',{items:[item(0), item(1)]});
    });
    let batches = 0;
    Object.assign(api, { runJob: async () => { batches++; } });
    const r = (await api.handle('POST','/api/recommend',{trigger:'queue',current_key:'dz:0'})).body as {job:string};
    await done(api,r.job);
    expect(batches).toBe(1);
  });

  it('does not invent an embed URL from a track without a provider ID', () => {
    expect(playbackFor({ provider: 'ytmusic', url: 'https://music.youtube.com/watch?v=abc' }).embed).toBeNull();
    expect(playbackFor({ provider: 'soundcloud', url: '' }).embed).toBeNull();
  });
  it('chases the target even when the listener has a five-song batch setting', async () => {
    const { api, store } = await apiOf(async (s) => {
      await s.put('settings', { queue_size: 5 });
      await s.setSeeds([song(1000)]);
      await s.put('last_result', { items: [item(0)] });
    });
    let batches = 0;
    Object.assign(api, { runJob: async (job: { result: unknown }, _seeds: unknown[], _settings: unknown, trigger: string, lane: string, _mood: boolean, finish: boolean) => {
      expect(trigger).toBe('open');
      expect(lane).toBe('background');
      expect(finish).toBe(false);
      batches++;
      const before = ((store.get('last_result') as { items: ReturnType<typeof item>[] }).items);
      const items = [...before, ...Array.from({ length: 5 }, (_, i) => item(before.length + i))];
      await store.put('last_result', { items });
      job.result = { phase: 'final', items };
    } });
    const response = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    const state = await done(api, response.job);
    expect(state.error).toBeFalsy();
    expect(batches).toBeGreaterThan(4);
    expect((store.get('last_result') as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(START_QUEUE_TARGET);
  });

  it('does not treat a metadata-only or hidden row as a ready-to-play song', async () => {
    const { api, store } = await apiOf(async (s) => {
      const rows = Array.from({ length: START_QUEUE_TARGET }, (_, i) => item(i));
      await s.put('last_result', { items: [...rows, { track: { key: 'no-audio', title: 'Unplayable', artists: ['Artist'] }, playback: { open: [], embed: null, preview: null } }] });
      await s.addFeedback('h1', 'dz:1', 'hide', 'Artist 1', song(1), null);
      await s.setSeeds([song(1000)]);
    });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string | null };
    expect(r.job).not.toBeNull();
    await api.handle('DELETE', `/api/jobs/${r.job}`);
    void store;
  });

  it('an external open link alone is not an in-app Play path', async () => {
    const { api } = await apiOf(async (s) => {
      await s.put('last_result', { items: Array.from({ length: START_QUEUE_TARGET }, (_, i) => ({ ...item(i), playback: { open: [{ provider: 'deezer', url: song(i).url }], preview: null, embed: null } })) });
      await s.setSeeds([song(1000)]);
    });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string | null };
    expect(r.job).not.toBeNull();
    await api.handle('DELETE', `/api/jobs/${r.job}`);
  });

  it('defers instead of spending background bytes when the metered allowance is paused', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.setSeeds([song(1000)]);
    await store.put(RESERVE_KEY, { level: 0, at: Date.now() / 1000, capacity: 100_000_000, metered: true });
    let requests = 0;
    const api = new LocalApi({ store, port: { request: async () => { requests++; throw Error('unexpected provider request'); }, metered: async () => true } as unknown as HttpPort, encoder: null });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string | null; reason?: string; resumes_at?: number };
    expect(r.job).toBeNull();
    expect(r.reason).toMatch(/allowance|data|paused/i);
    expect(r.resumes_at).toBeGreaterThan(Date.now() / 1000);
    expect(requests).toBe(0);
  });

  it('a queue already holding the target is left alone', async () => {
    const { api } = await apiOf((s) =>
      s.put('last_result', { items: Array.from({ length: START_QUEUE_TARGET }, (_, i) => item(i)) }));
    const r = await api.handle('POST', '/api/recommend', { trigger: 'open' });
    expect(r.status).toBe(200);
    const body = r.body as Record<string, unknown>;
    expect(body['job']).toBeNull();
    expect(String(body['reason'])).toMatch(/already holds/);
  });

  it('songs the listener has heard do not count towards the opening hundred', async () => {
    const { api, store } = await apiOf(async (s) => {
      await s.put('last_result', { items: Array.from({ length: START_QUEUE_TARGET }, (_, i) => ({ track: song(i) })) });
      await s.addFeedback('e1', 'dz:0', 'complete', 'Artist 0', song(0), 200, 1);
    });
    void store;
    const r = await api.handle('POST', '/api/recommend', { trigger: 'open' });
    expect((r.body as Record<string, unknown>)['job']).not.toBeNull(); // one short, so the fill runs
    await api.handle('DELETE', `/api/jobs/${(r.body as Record<string, unknown>)['job']}`);
  });

  it('a fresh installation needs no setup: it builds an opening queue from the public catalog', async () => {
    const store = await Store.open(new MemoryBackend());
    const requested: string[] = [];
    const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));
    const api = new LocalApi({ store, encoder: null, port: { request: async ({ url }: { url: string }) => {
      requested.push(url);
      const data = Array.from({ length: START_QUEUE_TARGET }, (_, i) => ({
        id: i + 1, title: `Track ${i}`, duration: 210, artist: { id: i + 100, name: `Artist ${i}` },
        album: { id: i + 1000, title: `Album ${i}` }, readable: true, rank: 500_000,
        preview: `https://cdns-preview.test/${i}.mp3`, link: `https://www.deezer.com/track/${i + 1}`,
      }));
      return { status: 200, headers: {}, body: encode({ data, total: data.length }) };
    } } as unknown as HttpPort });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    expect(r.job).toBeTruthy();
    expect((await done(api, r.job)).error).toBeFalsy();
    const result = store.get<{ items: { sources: string[]; playback: { open: { url: string }[]; preview: string | null } }[] }>('last_result');
    expect(result?.items).toHaveLength(START_QUEUE_TARGET);
    expect(result?.items[0]?.sources).toEqual(['Deezer']);
    expect(result?.items.every((x) => x.playback.open.some((p) => !!p.url) || !!x.playback.preview)).toBe(true);
    expect(requested).toEqual([expect.stringMatching(/\/chart\/0\/tracks\?limit=100/)]);
    expect(store.seeds()).toEqual([]); // no setup and no invisible edits to the listener's starting songs
  });

  it('a chart with one duplicate recording asks another genre and still reaches 100', async () => {
    const store = await Store.open(new MemoryBackend());
    const paths: string[] = [];
    const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));
    const catalogTrack = (id: number) => ({
      id, title: `Track ${id}`, duration: 210, artist: { id: id + 100, name: `Artist ${id}` },
      album: { id: id + 1000, title: `Album ${id}` }, readable: true, rank: 100_000,
      preview: `https://cdns-preview.test/${id}.mp3`, link: `https://www.deezer.com/track/${id}`,
    });
    const api = new LocalApi({ store, encoder: null, port: { request: async ({ url }: { url: string }) => {
      const path = new URL(url).pathname;
      paths.push(path);
      const payload = path === '/genre' ? { data: [{ id: 116, name: 'Hip Hop' }] }
        : path === '/chart/0/tracks' ? { data: Array.from({ length: START_QUEUE_TARGET }, (_, i) => catalogTrack(i === 99 ? 1 : i + 1)) }
          : { data: [catalogTrack(101)] };
      return { status: 200, headers: {}, body: encode(payload) };
    } } as unknown as HttpPort });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    expect((await done(api, r.job)).error).toBeFalsy();
    expect(store.get<{ items: unknown[] }>('last_result')?.items).toHaveLength(START_QUEUE_TARGET);
    expect(paths).toContain('/genre');
    expect(paths).toContain('/chart/116/tracks');
  });

  it('offline on the first-ever launch ends the job with a failure rather than claiming 100 songs', async () => {
    const { api } = await apiOf();
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    expect(r.job).toBeTruthy();
    expect((await done(api, r.job)).error).toBeTruthy();
  });

  it('last session’s actual plays lead the recommendation batch without rewriting saved starting songs', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { api, store } = await apiOf(async (s) => {
      await s.setSeeds([song(999)]);
      await s.addFeedback('old', 'dz:70', 'complete', 'Artist 0', song(70), 190, now - 3600, { session: 'old' });
      await s.addFeedback('recent-1', 'dz:71', 'complete', 'Artist 1', song(71), 190, now - 70, { session: 'recent' });
      await s.addFeedback('recent-2', 'dz:72', 'complete', 'Artist 2', song(72), 190, now - 40, { session: 'recent' });
      await s.addFeedback('saved-not-played', 'dz:73', 'save', 'Artist 3', song(73), null, now - 20, { session: 'recent' });
    });
    let asked: string[] = [];
    Object.assign(api, { runJob: async (_job: unknown, seeds: { key: string }[]) => { asked = seeds.map((s) => s.key); } });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    expect((await done(api, r.job)).error).toBeFalsy();
    expect(asked.slice(0, 3)).toEqual(['dz:72', 'dz:71', 'dz:999']);
    expect(asked).not.toContain('dz:70');
    expect(asked).not.toContain('dz:73');
    expect(store.seeds().map((s) => s['key'])).toEqual(['dz:999']);
  });

  it('last session’s plays lead the fill as run-only seeds, never written into starting songs', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { api, store } = await apiOf(async (s) => {
      await s.addFeedback('p1', 'dz:1', 'complete', 'Artist 1', song(1), 200, now - 30);
    });
    const r = await api.handle('POST', '/api/recommend', { trigger: 'open' });
    expect((r.body as Record<string, unknown>)['job']).not.toBeNull();
    // the visible starting songs stay the listener's own (empty here) — LAST-PLAYS-SEED-001 is run-only
    expect(store.seeds()).toHaveLength(0);
    // end the networkless job so nothing leaks into the next test
    const id = String((r.body as Record<string, unknown>)['job']);
    expect((await api.handle('DELETE', `/api/jobs/${id}`)).status).toBe(200);
    for (let i = 0; i < 1000; i++) {
      const st = (await api.handle('GET', `/api/jobs/${id}`)).body as Record<string, unknown>;
      if (st['done']) return;
      await new Promise((x) => setTimeout(x, 10));
    }
    throw new Error('the open fill never ended');
  }, 20_000);
});

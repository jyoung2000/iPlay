import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const artists = [
  { id: 8, name: 'Summrs', fans: 10708 },
  { id: 7, name: 'OsamaSon', fans: 21296 },
];
const artistById = (id: number) => artists.find((artist) => artist.id === id);
const deezerTrack = (id: number, artist: { id: number; name: string }) => ({
  id,
  title: `${artist.name} Song ${id}`,
  duration: 170,
  artist: { id: artist.id, name: artist.name },
  album: { id: id * 3, title: `${artist.name} Album ${id}`, cover_medium: 'cover' },
  preview: `https://cdn.example/${id}.mp3`,
  readable: true,
  rank: 500000,
  link: `https://www.deezer.com/track/${id}`,
});

function port(asked: string[]) {
  return {
    async request({ url }: { url: string }) {
      const u = new URL(url);
      if (u.host !== 'api.deezer.com') return { status: 404, headers: {}, body: encode({}) };
      asked.push(u.pathname + u.search);
      const json = (body: unknown) => ({ status: 200, headers: {}, body: encode(body) });
      if (u.pathname === '/track/9000') return json({ ...deezerTrack(9000, artists[1]!), title: 'Restored 0' });
      if (u.pathname === '/search/artist') {
        const artist = artists.find((x) => x.name.toLowerCase() === (u.searchParams.get('q') ?? '').toLowerCase());
        return json({ data: artist ? [{ id: artist.id, name: artist.name, nb_fan: artist.fans }] : [] });
      }
      const match = /^\/artist\/(\d+)(?:\/(\w+))?$/.exec(u.pathname);
      if (match) {
        const artist = artistById(Number(match[1]));
        if (!artist) return json({ data: [] });
        if (!match[2]) return json({ id: artist.id, name: artist.name, nb_fan: artist.fans });
        if (match[2] === 'related') return json({ data: [] });
        if (match[2] === 'top' || match[2] === 'radio') return json({ data: [1, 2, 3].map((n) => deezerTrack(artist.id * 100 + n, artist)) });
      }
      return json({ data: [] });
    },
  };
}

const makeApi = (store: Store, asked: string[]) => new LocalApi({
  store,
  port: port(asked) as never,
  encoder: null,
  spotifySearch: () => async () => [],
});

async function finish(api: LocalApi, id: string) {
  for (let i = 0; i < 600; i++) {
    const state = (await api.handle('GET', `/api/jobs/${id}`)).body as { done: boolean; error?: string | null; result?: unknown };
    if (state.done) return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Discovery job did not finish.');
}

describe('active-listening discovery (ACTIVE-DISCOVERY-001)', () => {
  it('automatically discovers on a restored 217-song queue before playback, appending only new matches', async () => {
    const store = await Store.open(new MemoryBackend());
    const asked: string[] = [];
    const api = makeApi(store, asked);
    const items = Array.from({ length: 217 }, (_, i) => ({
      track: { id: 'deezer:' + (9000 + i), key: 'restored-' + i, title: 'Restored ' + i, artists: [i ? 'Artist ' + i : 'OsamaSon'],
        artist: i ? 'Artist ' + i : 'OsamaSon', provider: 'deezer', platform_id: String(9000 + i), duration: 170, tags: [] },
      playback: { open: [], preview: 'https://cdn.example/' + i + '.mp3', embed: null },
    }));
    await store.put('last_result', { phase: 'final', items, count: items.length, asked: items.length });
    const open = () => api.handle('POST', '/api/recommend', { trigger: 'open', refresh: true });
    const { job } = (await open()).body as { job: string };
    expect(job).toBeTruthy();
    const done = await finish(api, job);
    expect(done.error).toBeFalsy();
    expect(asked.some(path => /^\/artist\/7\/(top|radio)/.test(path)), JSON.stringify(asked)).toBe(true);
    const queue = store.get<{ items: typeof items }>('last_result')!.items;
    const keys = queue.map(row => row.track.key);
    expect(keys.slice(0, items.length)).toEqual(items.map(row => row.track.key));
    expect(queue[0]?.playback.preview).toBe(items[0]!.playback.preview);
    expect(keys.length).toBeGreaterThan(217);
    expect(keys.length).toBeLessThanOrEqual(227);
    expect(new Set(keys).size).toBe(keys.length);
    expect(store.seeds()).toEqual([]);
    expect(done).toMatchObject({ found: { added: keys.length - 217, target: 10, pass: 1 } });
    expect((await open()).body).toMatchObject({ job: null, skip: 'cooldown' });
    expect((await api.handle('POST', '/api/recommend/active', { current_key: keys[0] })).body)
      .toMatchObject({ job: null, skip: 'cooldown' });
  }, 30_000);

  it('uses the playing Discover song plus saved artist/taste inputs, and enforces its five-minute cooldown', { timeout: 120_000 }, async () => {
    const store = await Store.open(new MemoryBackend());
    const asked: string[] = [];
    const api = makeApi(store, asked);
    await api.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: 'Summrs' } });
    const current = { key: 'deezer:701', title: 'Current track', artists: ['OsamaSon'], artist: 'OsamaSon', provider: 'deezer', platform_id: '701', duration: 170, tags: [] };
    await store.put('last_result', { phase: 'final', items: [{ track: current }], count: 1, asked: 1 });

    const started = await api.handle('POST', '/api/recommend/active', { current_key: current.key });
    const id = String((started.body as { job?: string }).job ?? '');
    expect(id).not.toBe('');
    const done = await finish(api, id);
    expect(done.error).toBeFalsy();
    expect(asked.some((path) => /^\/artist\/8\/(top|radio)/.test(path))).toBe(true);
    expect(((await api.handle('GET', '/api/seeds')).body as { seeds: unknown[] }).seeds).toEqual([]);

    const repeated = await api.handle('POST', '/api/recommend/active', { current_key: current.key });
    expect(repeated.body).toMatchObject({ job: null, reason: 'The active-listening discovery interval has not elapsed yet.' });
  });

  it('refuses missing/non-Discover current tracks and respects the listening-discovery setting', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = makeApi(store, []);
    expect((await api.handle('POST', '/api/recommend/active', { current_key: 'not-in-queue' })).body).toMatchObject({ job: null });
    await store.put('settings', { discover_while_listening: false });
    expect((await api.handle('POST', '/api/recommend/active', { current_key: 'anything' })).body).toMatchObject({ job: null, reason: 'Discovery while listening is turned off.' });
  });
});

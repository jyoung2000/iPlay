/**
 * SIZE-RESTART-001 (audit, 2026-11-30): reopening the app silently turned the artist-size rule off. The live pool is
 * rebuilt from storage (`restorePool`), the size fit was a function and could never be stored, and the reference was
 * never saved either — so the first skip after a restart re-ordered the whole queue with the size multiplier gone and
 * the mainstream rows the run had pushed down came back up.
 *
 * Deezer follower counts are already cached in the store for a week, so a restored pool can read them with no
 * provider call at all. The same cache-only reading now also sizes the provisional first queue (SIZE-FIRST-001),
 * which previously showed unsized rows until the sizing pass landed.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const enc = (s: string) => new TextEncoder().encode(s);
const UNDERGROUND = { id: 7, name: 'OsamaSon', fans: 21296 };
const MAINSTREAM = { id: 9, name: 'Ken Carson', fans: 1_132_480 };
const ALL = [UNDERGROUND, MAINSTREAM];

const dzTrack = (n: number, a: { id: number; name: string }) => ({
  id: n, title: `${a.name} Song ${n}`, duration: 170, artist: { id: a.id, name: a.name },
  album: { id: n * 3, title: `${a.name} LP`, cover_medium: 'c', release_date: '2024-05-05' },
  release_date: '2024-05-05', preview: `https://p/${n}.mp3`, readable: true, rank: 500000,
  link: `https://www.deezer.com/track/${n}`,
});

function fakeDeezer() {
  return {
    async request(req: { url: string }) {
      const u = new URL(req.url);
      const json = (o: unknown) => ({ status: 200, headers: {}, body: enc(JSON.stringify(o)) });
      if (u.host !== 'api.deezer.com') return { status: 404, headers: {}, body: enc('{}') };
      if (u.pathname === '/search/artist') {
        const q = (u.searchParams.get('q') ?? '').toLowerCase();
        const a = ALL.find((x) => x.name.toLowerCase() === q);
        return json({ data: a ? [{ id: a.id, name: a.name, nb_fan: a.fans }] : [] });
      }
      const m = /^\/artist\/(\d+)(?:\/(\w+))?$/.exec(u.pathname);
      if (m) {
        const a = ALL.find((x) => x.id === Number(m[1]));
        if (!a) return json({ data: [] });
        if (!m[2]) return json({ id: a.id, name: a.name, nb_fan: a.fans });
        // The underground artist's radio mixes in the mainstream act, as a real service does.
        if (m[2] === 'top' || m[2] === 'radio') {
          const rows = a.id === UNDERGROUND.id
            ? [dzTrack(101, UNDERGROUND), dzTrack(102, UNDERGROUND), dzTrack(201, MAINSTREAM), dzTrack(202, MAINSTREAM)]
            : [dzTrack(203, MAINSTREAM)];
          return json({ data: rows });
        }
        if (m[2] === 'related') return json({ data: a.id === UNDERGROUND.id ? [{ id: MAINSTREAM.id, name: MAINSTREAM.name }] : [] });
        return json({ data: [] });
      }
      return json({ data: [] });
    },
  };
}

const api = (store: Store) => new LocalApi({ store, port: fakeDeezer() as never, encoder: null, spotifySearch: () => async () => [] });

async function run(a: LocalApi) {
  const started = await a.handle('POST', '/api/recommend', {});
  const id = String((started.body as Record<string, unknown>)['job'] ?? '');
  for (let i = 0; i < 400; i++) {
    const st = (await a.handle('GET', `/api/jobs/${id}`)).body as Record<string, unknown>;
    if (st['done']) return (st['result'] ?? {}) as Record<string, unknown>;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('discovery never finished');
}

type Item = { track: { artists?: string[]; artist?: string }; factors: Record<string, number | null> };
const artistOf = (x: Item) => String(x.track.artists?.[0] ?? x.track.artist ?? '');

describe('the artist-size rule survives a restart (SIZE-RESTART-001)', () => {
  it('a re-rank on a pool restored after a restart still weighs artist size', { timeout: 120_000 }, async () => {
    const store = await Store.open(new MemoryBackend());
    const first = api(store);
    await first.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: UNDERGROUND.name } });
    const out = await run(first);
    const items = (out['items'] ?? []) as Item[];
    expect(items.length).toBeGreaterThan(1);
    expect(items.some((x) => x.factors['size'] !== undefined), 'the run itself sizes artists').toBe(true);

    // The app is closed and reopened: a brand-new LocalApi over the same storage, no discovery run.
    const reopened = api(store);
    const re = await reopened.handle('POST', '/api/rerank', {});
    expect(re.status).toBe(200);
    const after = ((re.body as Record<string, unknown>)['items'] ?? []) as Item[];
    expect(after.length).toBeGreaterThan(1);
    const sized = after.filter((x) => typeof x.factors['size'] === 'number');
    expect(sized.length, 'cached follower counts are enough to size a restored pool').toBeGreaterThan(0);
    const big = after.find((x) => artistOf(x) === MAINSTREAM.name);
    if (big) {
      expect(Number(big.factors['size'])).toBeLessThan(1);
      expect(artistOf(after[0]!), 'the mainstream act must not lead an underground listener’s queue').toBe(UNDERGROUND.name);
    }
  });
});

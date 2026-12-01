/**
 * ERA-FIT-001 (owner, 2026-11-30): "ensure the app can recommend music based on user listening algorithm" and find
 * artists in a similar "time period". Through the whole local API: the period is read from the listener's own
 * listening, it reaches the ranked queue, it survives a live re-rank, and a listener with no years keeps today's
 * behaviour exactly.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const enc = (s: string) => new TextEncoder().encode(s);
const ARTIST = { id: 7, name: 'OsamaSon', fans: 21296 };

/** Four equally related songs from the same artist radio: two from 1995, two from this year. */
const RADIO = [
  { id: 101, year: '1995-04-25', title: 'Shook Ones' },
  { id: 102, year: '1996-02-13', title: 'Dwyck' },
  { id: 103, year: '2026-10-01', title: 'Drop Now' },
  { id: 104, year: '2026-11-02', title: 'Out Today' },
];

const dzTrack = (t: { id: number; year: string; title: string }) => ({
  id: t.id, title: t.title, duration: 170, artist: { id: ARTIST.id, name: ARTIST.name },
  album: { id: t.id * 3, title: `${t.title} LP`, cover_medium: 'c', release_date: t.year },
  release_date: t.year, preview: `https://p/${t.id}.mp3`, readable: true, rank: 500000,
  link: `https://www.deezer.com/track/${t.id}`,
});

function fakeDeezer() {
  return {
    async request(req: { url: string }) {
      const u = new URL(req.url);
      const json = (o: unknown) => ({ status: 200, headers: {}, body: enc(JSON.stringify(o)) });
      if (u.host !== 'api.deezer.com') return { status: 404, headers: {}, body: enc('{}') };
      if (u.pathname === '/search/artist') {
        const q = (u.searchParams.get('q') ?? '').toLowerCase();
        return json({ data: q.includes('osamason') ? [{ id: ARTIST.id, name: ARTIST.name, nb_fan: ARTIST.fans }] : [] });
      }
      const m = /^\/artist\/(\d+)(?:\/(\w+))?$/.exec(u.pathname);
      if (m && Number(m[1]) === ARTIST.id) {
        if (!m[2]) return json({ id: ARTIST.id, name: ARTIST.name, nb_fan: ARTIST.fans });
        if (m[2] === 'top' || m[2] === 'radio') return json({ data: RADIO.map(dzTrack) });
        return json({ data: [] });
      }
      return json({ data: [] });
    },
  };
}

const api = (store: Store) => new LocalApi({ store, port: fakeDeezer() as never, encoder: null, spotifySearch: () => async () => [] });

async function run(a: LocalApi) {
  const started = await a.handle('POST', '/api/recommend', {});
  if (started.status !== 200) return { status: started.status, body: started.body as Record<string, unknown> };
  const id = String((started.body as Record<string, unknown>)['job'] ?? '');
  for (let i = 0; i < 400; i++) {
    const st = (await a.handle('GET', `/api/jobs/${id}`)).body as Record<string, unknown>;
    if (st['done']) return { status: 200, body: (st['result'] ?? {}) as Record<string, unknown> };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('discovery never finished');
}

type Item = { track: { title?: string; release?: { date?: string } | null }; factors: Record<string, number | null> };
const items = (body: Record<string, unknown>) => (body['items'] ?? []) as Item[];
const yearsOf = (list: Item[]) => list.map((x) => String(x.track.release?.date ?? '').slice(0, 4));

const liked = (key: string, title: string, date: string | null) => ({
  kind: 'like',
  event_id: `like:${key}`,
  track: {
    key, title, artists: [ARTIST.name], provider: 'deezer', platform_id: key.split(':')[1], duration: 170,
    ...(date ? { release: { date, precision: 'day', kind: 'release', source: 'Deezer' } } : {}),
  },
});

async function nineties(): Promise<LocalApi> {
  const a = api(await Store.open(new MemoryBackend()));
  await a.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: ARTIST.name } });
  await a.handle('POST', '/api/feedback', liked('deezer:9001', 'Illmatic cut', '1994-04-19'));
  await a.handle('POST', '/api/feedback', liked('deezer:9002', 'The Infamous cut', '1995-04-25'));
  await a.handle('POST', '/api/feedback', liked('deezer:9003', 'Reasonable Doubt cut', '1996-06-25'));
  return a;
}

describe('discovery matches the time period the listener plays (ERA-FIT-001)', () => {
  it('ranks songs from the listener’s own period above this year’s, and says why', { timeout: 120_000 }, async () => {
    const out = await run(await nineties());
    expect(out.status).toBe(200);
    const list = items(out.body);
    expect(list.length).toBeGreaterThanOrEqual(2);
    const years = yearsOf(list);
    // Every candidate is equally related and by the same artist: only the release year differs.
    expect(years[0]).toMatch(/^199/);
    const firstNew = years.findIndex((y) => y.startsWith('202'));
    const lastOld = years.lastIndexOf(years.filter((y) => y.startsWith('199')).at(-1) ?? '');
    if (firstNew >= 0) expect(firstNew).toBeGreaterThan(lastOld - 1);
    const old = list.find((x) => String(x.track.release?.date ?? '').startsWith('199'))!;
    const recent = list.find((x) => String(x.track.release?.date ?? '').startsWith('202'));
    expect(old.factors['era']).toBe(1);
    if (recent) expect(Number(recent.factors['era'])).toBeLessThan(1);
  });

  it('keeps the period through a live re-rank, with no new discovery run', { timeout: 120_000 }, async () => {
    const a = await nineties();
    await run(a);
    const re = await a.handle('POST', '/api/rerank', {});
    expect(re.status).toBe(200);
    const list = items(re.body as Record<string, unknown>);
    expect(list.length).toBeGreaterThan(0);
    expect(yearsOf(list)[0]).toMatch(/^199/);
    expect(list.find((x) => String(x.track.release?.date ?? '').startsWith('199'))!.factors['era']).toBe(1);
  });

  it('claims no period for a listener whose songs carry no year', { timeout: 120_000 }, async () => {
    const a = api(await Store.open(new MemoryBackend()));
    await a.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: ARTIST.name } });
    await a.handle('POST', '/api/feedback', liked('deezer:9101', 'No year', null));
    const out = await run(a);
    expect(out.status).toBe(200);
    const list = items(out.body);
    expect(list.length).toBeGreaterThan(0);
    for (const x of list) expect(x.factors['era']).toBeUndefined();
  });
});

/**
 * AUDIT ONLY (2026-12-08) — no source file is touched by this work.
 *
 * Question: do the three Discover sliders (Familiar↔Adventurous, Underground↔Mainstream, Older↔Newer), the
 * listening mood and the starred artists each actually change what "Find my next favorite" returns?
 *
 * Most cases drive the REAL local API (POST /api/recommend) end to end against one fake Deezer, hold
 * everything else fixed, vary exactly one input between two runs and compare the returned song lists.
 * Observed values are appended to $TMPDIR/jplay-five-inputs-audit.log as well as asserted here.
 */
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalApi, extraField } from './local-api';
import { MemoryBackend, Store } from './store';
import { Deezer } from './deezer';
import * as E from './engine';
import { breadthShare } from './breadth';
import { POP_FLOOR, AGE_FLOOR, DEFAULT_ENGINE, leanFloor } from './config';

const LOG = join(process.env['TMPDIR'] || tmpdir(), 'jplay-five-inputs-audit.log');
const note = (...parts: unknown[]): void => {
  const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  try { appendFileSync(LOG, line + '\n'); } catch { /* evidence only */ }
};

const enc = (s: string) => new TextEncoder().encode(s);
const SEED = { id: 7, name: 'Auditor' };
const DEFAULT_FANS = 50000;

interface Cand { id: number; artist: { id: number; name: string }; rank: number; date?: string; fans?: number; owner?: number; ownerName?: string }

/** Deezer's own genre list, as the real /genre answers it (only the ids the colour asks need). */
const DZ_GENRES = [
  { id: 132, name: 'Pop' }, { id: 116, name: 'Rap/Hip Hop' }, { id: 152, name: 'Rock' },
  { id: 165, name: 'R&B' }, { id: 106, name: 'Electro' }, { id: 113, name: 'Dance' },
  { id: 169, name: 'Soul & Funk' }, { id: 129, name: 'Jazz' }, { id: 84, name: 'Alternative' },
];

function fakeDeezer(cands: Cand[], asked: string[]) {
  const who = new Map<number, { name: string; fans: number }>([[SEED.id, { name: SEED.name, fans: DEFAULT_FANS }]]);
  for (const c of cands) who.set(c.artist.id, { name: c.artist.name, fans: c.fans ?? DEFAULT_FANS });
  for (const c of cands) if (c.owner && !who.has(c.owner)) who.set(c.owner, { name: c.ownerName ?? `Artist ${c.owner}`, fans: DEFAULT_FANS });
  const dzTrack = (c: Cand) => ({
    id: c.id, title: `${c.artist.name} ${c.id}`, duration: 170,
    artist: { id: c.artist.id, name: c.artist.name },
    album: { id: c.id * 3, title: `${c.artist.name} LP`, cover_medium: 'c', ...(c.date ? { release_date: c.date } : {}) },
    ...(c.date ? { release_date: c.date } : {}),
    preview: `https://p/${c.id}.mp3`, readable: true, rank: c.rank,
    link: `https://www.deezer.com/track/${c.id}`,
  });
  return {
    async request(req: { url: string }) {
      const u = new URL(req.url);
      const json = (o: unknown) => ({ status: 200, headers: {}, body: enc(JSON.stringify(o)) });
      if (u.host !== 'api.deezer.com') return { status: 404, headers: {}, body: enc('{}') };
      asked.push(u.pathname + u.search);
      if (u.pathname === '/search/artist') {
        const q = (u.searchParams.get('q') ?? '').toLowerCase();
        for (const [id, a] of who) if (a.name.toLowerCase() === q) return json({ data: [{ id, name: a.name, nb_fan: a.fans }] });
        return json({ data: [] });
      }
      if (u.pathname === '/genre') return json({ data: DZ_GENRES });
      const ch = /^\/chart\/(\d+)\/tracks$/.exec(u.pathname);
      if (ch) {
        const gid = Number(ch[1]);
        const g = DZ_GENRES.find((x) => x.id === gid);
        if (!g) return json({ data: [] });
        // Each genre chart has its own acts, so two different chosen moods bring back different songs.
        const act = `${g.name.replace(/[^A-Za-z]/g, '')} Act`;
        return json({
          data: [1, 2, 3].map((k) => ({
            id: 90000 + gid * 10 + k, title: `${act} ${k}`, duration: 180,
            artist: { id: 900 + gid, name: act },
            album: { id: 7000 + gid * 10 + k, title: `${act} LP`, cover_medium: 'c' },
            preview: `https://p/${90000 + gid * 10 + k}.mp3`, readable: true, rank: 400000,
            link: `https://www.deezer.com/track/${90000 + gid * 10 + k}`,
          })),
        });
      }
      const m = /^\/artist\/(\d+)(?:\/(\w+))?$/.exec(u.pathname);
      if (m) {
        const id = Number(m[1]);
        const a = who.get(id);
        if (!a) return json({ data: [] });
        if (!m[2]) return json({ id, name: a.name, nb_fan: a.fans });
        if (m[2] === 'related') return json({ data: [] });
        if (m[2] === 'top' || m[2] === 'radio') return json({ data: cands.filter((c) => (c.owner ?? SEED.id) === id).map(dzTrack) });
        return json({ data: [] });
      }
      return json({ data: [] });
    },
  };
}

type Item = { track: { title?: string; artists: string[]; release?: { date?: string } | null }; factors: Record<string, number | null> };

const newApi = async (cands: Cand[], asked: string[]) =>
  new LocalApi({ store: await Store.open(new MemoryBackend()), port: fakeDeezer(cands, asked) as never, encoder: null, spotifySearch: () => async () => [] });

async function run(api: LocalApi): Promise<{ status: number; body: Record<string, unknown> }> {
  const started = await api.handle('POST', '/api/recommend', {});
  if (started.status !== 200) return { status: started.status, body: started.body as Record<string, unknown> };
  const b = started.body as Record<string, unknown>;
  if (!b['job']) return { status: 409, body: b };
  const id = String(b['job']);
  for (let i = 0; i < 600; i++) {
    const st = (await api.handle('GET', `/api/jobs/${id}`)).body as Record<string, unknown>;
    if (st['done']) return { status: 200, body: (st['result'] ?? {}) as Record<string, unknown> };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('discovery never finished');
}

const items = (body: Record<string, unknown>) => ((body['items'] ?? []) as Item[]);
const whoOf = (l: Item[]) => l.map((x) => x.track.artists[0] ?? '?');
const yearOf = (x: Item) => String(x.track.release?.date ?? '').slice(0, 4);

/**
 * One press of the button. `audio: false` keeps previews (and therefore sound vectors) out, so nothing
 * but the input under test can reorder the list.
 */
async function oneRun(cands: Cand[], settings: Record<string, unknown>, opts: { star?: boolean; mood?: Record<string, unknown> } = {}) {
  const asked: string[] = [];
  const api = await newApi(cands, asked);
  expect((await api.handle('PUT', '/api/settings', { audio: false, ...settings })).status).toBe(200);
  if (opts.star !== false) expect((await api.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: SEED.name } })).status).toBe(200);
  if (opts.mood) expect((await api.handle('POST', '/api/mood/manual', opts.mood)).status).toBe(200);
  const out = await run(api);
  return { out, asked, api };
}

const THIS_YEAR = new Date().getUTCFullYear();

// =============================================================================================
// 1. Familiar <-> Adventurous  (settings key `adventurous`)
// =============================================================================================
describe('AUDIT 1 — the Familiar↔Adventurous slider', () => {
  it('moves the tier quotas, the reserved new-artist share and the novelty weight', () => {
    const safe = E.tierShares(0);
    const bold = E.tierShares(1);
    note('[1 adventurous] tierShares(0)', safe, 'tierShares(1)', bold);
    expect(bold['experimental']).toBeGreaterThan(safe['experimental']!);
    expect(bold['strong']).toBeLessThan(safe['strong']!);
    note('[1 adventurous] breadthShare 0/0.5/1', [breadthShare(0), breadthShare(0.5), breadthShare(1)]);
    expect(breadthShare(1)).toBeGreaterThan(breadthShare(0));
    const w0 = E.modeWeights(DEFAULT_ENGINE.weights, 0, 0.5);
    const w1 = E.modeWeights(DEFAULT_ENGINE.weights, 1, 0.5);
    note('[1 adventurous] novelty weight 0 ->', w0.novelty, '1 ->', w1.novelty);
    expect(w1.novelty).toBeGreaterThan(w0.novelty);
  });

  it('reorders a real scored pool: an artist new to the starting song climbs towards Adventurous', () => {
    const seed = { key: 'seed', title: 'Seed', artists: ['Auditor'], tags: [], provenance: [], release: null, bpm: null } as unknown as E.Track;
    const mk = (key: string, artist: string, relation: string): E.Track => ({
      key, title: key, artists: [artist], tags: [], bpm: null, release: null,
      provenance: [{ seed: 'seed', relation, rank: 0, source: 'deezer-artist-radio' }],
    } as unknown as E.Track);
    const cands = [mk('fam|a', 'Auditor', 'seed_artist_top'), mk('fam|b', 'Auditor', 'seed_artist_top'), mk('new|a', 'Stranger', 'artist_radio'), mk('new|b', 'Outsider', 'artist_radio')];
    const ctxOf = (adventurous: number): E.Context => ({
      seeds: [seed], vectors: new Map(), relatedArtists: new Map(),
      feedback: { track: {}, artist: {}, excluded: new Set(), hidden: new Set(), likedArtists: new Set(), events: 0 },
      impressions: {}, settings: E.normaliseSettings({ adventurous }), now: new Date(), rankV2: true,
    });
    const s0 = E.scoreAll(cands, ctxOf(0));
    const s1 = E.scoreAll(cands, ctxOf(1));
    const scoreOf = (l: E.Scored[], k: string) => l.find((x) => x.track.key === k)!.final;
    const r0 = scoreOf(s0, 'new|a') / scoreOf(s0, 'fam|a');
    const r1 = scoreOf(s1, 'new|a') / scoreOf(s1, 'fam|a');
    note('[1 adventurous] order 0 ->', E.recommend(cands, ctxOf(0)).map((x) => x.track.key));
    note('[1 adventurous] order 1 ->', E.recommend(cands, ctxOf(1)).map((x) => x.track.key));
    note('[1 adventurous] new/familiar score ratio 0 ->', r0, '1 ->', r1);
    expect(r1).toBeGreaterThan(r0);
  });

  it('end to end: the slider reaches the run and is reported back on the result', { timeout: 180_000 }, async () => {
    const POOL: Cand[] = [
      { id: 501, artist: { id: 51, name: 'Auditor' }, rank: 500000 },
      { id: 502, artist: { id: 52, name: 'Stranger' }, rank: 500000 },
      { id: 503, artist: { id: 53, name: 'Outsider' }, rank: 500000 },
    ];
    const fam = await oneRun(POOL, { adventurous: 0 });
    const adv = await oneRun(POOL, { adventurous: 1 });
    expect(fam.out.status).toBe(200);
    expect(adv.out.status).toBe(200);
    note('[1 adventurous] e2e reported adventurous', [fam.out.body['adventurous'], adv.out.body['adventurous']]);
    note('[1 adventurous] e2e order 0 ->', whoOf(items(fam.out.body)));
    note('[1 adventurous] e2e order 1 ->', whoOf(items(adv.out.body)));
    expect(fam.out.body['adventurous']).toBe(0);
    expect(adv.out.body['adventurous']).toBe(1);
  });
});

// =============================================================================================
// 2. Underground <-> Mainstream  (settings key `popularity`)
// =============================================================================================
describe('AUDIT 2 — the Underground↔Mainstream slider', () => {
  // Four equally related songs by four artists, no release date at all (so neither the Older↔Newer
  // slider, the era band nor the new-release reward can touch them). Only the Deezer rank differs.
  const SAME_SIZE: Cand[] = [
    { id: 201, artist: { id: 21, name: 'Quiet One' }, rank: 1000 },
    { id: 202, artist: { id: 22, name: 'Quiet Two' }, rank: 1500 },
    { id: 203, artist: { id: 23, name: 'Loud One' }, rank: 900000 },
    { id: 204, artist: { id: 24, name: 'Loud Two' }, rank: 1000000 },
  ];
  // The same four, but now the artists really are different sizes (followers), which is the ONE
  // popularity signal the slider can still read.
  const DIFF_SIZE: Cand[] = [
    { id: 211, artist: { id: 21, name: 'Quiet One' }, rank: 1000, fans: 300 },
    { id: 212, artist: { id: 22, name: 'Quiet Two' }, rank: 1500, fans: 500 },
    { id: 213, artist: { id: 23, name: 'Loud One' }, rank: 900000, fans: 4000000 },
    { id: 214, artist: { id: 24, name: 'Loud Two' }, rank: 1000000, fans: 8000000 },
  ];
  const quiet = (n: string) => n.startsWith('Quiet');

  it('the per-song Deezer rank sits on the track, flattened, which is where the readers now look', () => {
    // deezer.ts:95 hands makeTrack `extra: { album_id, popularity: x.rank }`; track.ts:89 does
    // Object.assign(t, p.extra), so the rank lands at the TOP level of the track and `track.extra`
    // exists on no song the app builds. popSignal and characteristicsOf used to read
    // `t.extra.popularity` and so found nothing; both go through `extraField` now (POP-SLIDER-001),
    // which accepts either shape.
    const t = new Deezer(null as never).toTrack({ id: 1, title: 'x', artist: { id: 2, name: 'a' }, rank: 1000000, album: { id: 3 } }) as unknown as Record<string, unknown>;
    note('[2 popularity] toTrack keys matching popular/extra/album_id:', Object.keys(t).filter((k) => /popular|extra|album_id/.test(k)));
    note('[2 popularity] t.popularity =', t['popularity'], ' t.extra =', t['extra'] ?? null);
    expect(t['popularity']).toBe(1000000);     // the rank is on the track …
    expect(t['extra']).toBeUndefined();         // … and never under `extra`, so the top level is what counts.
    expect(extraField(t, 'popularity')).toBe(1000000);
  });

  it('FIXED: with same-size artists, a 1000x rank difference reverses the list', { timeout: 180_000 }, async () => {
    const under = await oneRun(SAME_SIZE, { popularity: 0 });
    const main = await oneRun(SAME_SIZE, { popularity: 1 });
    const u = whoOf(items(under.out.body)).filter((n) => n !== SEED.name);
    const m = whoOf(items(main.out.body)).filter((n) => n !== SEED.name);
    note('[2 popularity] same-size artists, popularity=0 ->', u);
    note('[2 popularity] same-size artists, popularity=1 ->', m);
    note('[2 popularity] same-size listeners @0 =', items(under.out.body).map((x) => `${x.track.artists[0]}=${x.factors['listeners']}`));
    note('[2 popularity] same-size listeners @1 =', items(main.out.body).map((x) => `${x.track.artists[0]}=${x.factors['listeners']}`));
    expect(u.length).toBe(4);
    expect(m.length).toBe(4);
    // The song's OWN rank is the signal now, so the two ends of the slider no longer agree.
    expect(m).not.toEqual(u);
    expect(u.slice(0, 2).every(quiet), `Underground should lead with the low-rank songs, got ${u.join(', ')}`).toBe(true);
    expect(m.slice(0, 2).some(quiet), `Mainstream should lead with the high-rank songs, got ${m.join(', ')}`).toBe(false);
    const l = items(main.out.body);
    const loud = l.find((x) => (x.track.artists[0] ?? '').startsWith('Loud'))!;
    const soft = l.find((x) => (x.track.artists[0] ?? '').startsWith('Quiet'))!;
    note('[2 popularity] listeners factor loud / quiet =', loud.factors['listeners'], '/', soft.factors['listeners']);
    // Each song gets its own reading, instead of one shared artist-follower figure for all of them.
    expect(Number(loud.factors['listeners'])).toBeGreaterThan(Number(soft.factors['listeners']));
    expect(Number(loud.factors['listeners'])).toBeGreaterThan(0.9);
    expect(Number(soft.factors['listeners'])).toBeCloseTo(leanFloor(POP_FLOOR, 1), 6);
  });

  it('the slider itself IS wired: with different-size artists it reverses the list', { timeout: 180_000 }, async () => {
    const under = await oneRun(DIFF_SIZE, { popularity: 0 });
    const main = await oneRun(DIFF_SIZE, { popularity: 1 });
    const u = whoOf(items(under.out.body)).filter((n) => n !== SEED.name);
    const m = whoOf(items(main.out.body)).filter((n) => n !== SEED.name);
    note('[2 popularity] different-size artists, popularity=0 ->', u);
    note('[2 popularity] different-size artists, popularity=1 ->', m);
    expect(u.length).toBe(4);
    expect(m.length).toBe(4);
    expect(u.slice(0, 2).every(quiet)).toBe(true);   // Underground → the small acts lead
    expect(m.slice(0, 2).some(quiet)).toBe(false);   // Mainstream  → the big acts lead
    expect(u.slice(0, 2)).not.toEqual(m.slice(0, 2));
    const big = items(main.out.body).find((x) => (x.track.artists[0] ?? '').startsWith('Loud'))!;
    const small = items(main.out.body).find((x) => (x.track.artists[0] ?? '').startsWith('Quiet'))!;
    note('[2 popularity] listeners factor big / small at Mainstream =', big.factors['listeners'], '/', small.factors['listeners']);
    expect(Number(big.factors['listeners'])).toBeGreaterThan(0.9);
    expect(Number(small.factors['listeners'])).toBeCloseTo(leanFloor(POP_FLOOR, 1), 6);
  });

  it('the neutral middle writes no popularity factor at all', { timeout: 180_000 }, async () => {
    const mid = await oneRun(DIFF_SIZE, { popularity: 0.5 });
    const l = items(mid.out.body);
    expect(l.length).toBeGreaterThan(0);
    for (const x of l) expect(x.factors['listeners']).toBeUndefined();
  });
});

// =============================================================================================
// 3. Older <-> Newer  (settings key `newness`)
// =============================================================================================
describe('AUDIT 3 — the Older↔Newer slider', () => {
  // Same rank and same artist size for all four; only the release year differs. January of this year
  // keeps the 60-day "new release" reward out of it, so the slider is the only thing at work.
  const AGE: Cand[] = [
    { id: 301, artist: { id: 31, name: 'Old One' }, rank: 500000, date: '1968-04-25' },
    { id: 302, artist: { id: 32, name: 'Old Two' }, rank: 500000, date: '1971-02-13' },
    { id: 303, artist: { id: 33, name: 'New One' }, rank: 500000, date: `${THIS_YEAR}-01-10` },
    { id: 304, artist: { id: 34, name: 'New Two' }, rank: 500000, date: `${THIS_YEAR}-01-20` },
  ];
  const old = (n: string) => n.startsWith('Old');

  it('full Older puts the old records first; full Newer reverses it', { timeout: 180_000 }, async () => {
    const older = await oneRun(AGE, { newness: 0 });
    const newer = await oneRun(AGE, { newness: 1 });
    expect(older.out.status).toBe(200);
    expect(newer.out.status).toBe(200);
    const o = items(older.out.body).filter((x) => x.track.artists[0] !== SEED.name);
    const n = items(newer.out.body).filter((x) => x.track.artists[0] !== SEED.name);
    note('[3 newness] newness=0 ->', o.map((x) => `${x.track.artists[0]}:${yearOf(x)}`));
    note('[3 newness] newness=1 ->', n.map((x) => `${x.track.artists[0]}:${yearOf(x)}`));
    expect(o.length).toBeGreaterThanOrEqual(4);
    expect(n.length).toBeGreaterThanOrEqual(4);
    expect(whoOf(o).slice(0, 2).every(old)).toBe(true);
    expect(whoOf(n).slice(0, 2).some(old)).toBe(false);
    expect(whoOf(o).slice(0, 2)).not.toEqual(whoOf(n).slice(0, 2));
  });

  it('the strength is visible: the mismatched side is pulled to the age floor', { timeout: 180_000 }, async () => {
    const newer = await oneRun(AGE, { newness: 1 });
    const l = items(newer.out.body);
    const fresh = l.find((x) => (x.track.artists[0] ?? '').startsWith('New'))!;
    const stale = l.find((x) => (x.track.artists[0] ?? '').startsWith('Old'))!;
    note('[3 newness] age factor new / old at Newer =', fresh.factors['age'], '/', stale.factors['age']);
    expect(Number(fresh.factors['age'])).toBeGreaterThan(0.9);
    // DISCOVER-LEAN-001: the floor at full lean fell from AGE_FLOOR to leanFloor(AGE_FLOOR, 1); this 1971 fixture's
    // real pull (0.167) now shows instead of being masked by the old floor.
    expect(Number(stale.factors['age'])).toBeGreaterThanOrEqual(leanFloor(AGE_FLOOR, 1) - 1e-6);
    expect(Number(stale.factors['age'])).toBeLessThanOrEqual(AGE_FLOOR + 1e-6);
  });

  it('the neutral middle writes no age factor at all', { timeout: 180_000 }, async () => {
    const mid = await oneRun(AGE, { newness: 0.5 });
    const l = items(mid.out.body);
    expect(l.length).toBeGreaterThan(0);
    for (const x of l) expect(x.factors['age']).toBeUndefined();
  });
});

// =============================================================================================
// 4. The listening mood
// =============================================================================================
describe('AUDIT 4 — the listening mood', () => {
  const POOL: Cand[] = [
    { id: 601, artist: { id: 61, name: 'Auditor' }, rank: 500000 },
    { id: 602, artist: { id: 62, name: 'Neighbour' }, rank: 500000 },
  ];

  it('a mood locked to chosen genres is held, and it changes what the services are asked for', { timeout: 180_000 }, async () => {
    const auto = await oneRun(POOL, {});
    expect(auto.out.status).toBe(200);
    const mood = await oneRun(POOL, {}, { mood: { genres: ['family:soul-jazz-funk'], locked: true } });
    expect(mood.out.status).toBe(200);
    const state = (await mood.api.handle('GET', '/api/mood/manual')).body as Record<string, unknown>;
    note('[4 mood] state after set+lock =', state);
    expect(state['mode']).toBe('locked');
    const only = (a: string[], b: string[]) => a.filter((p) => !b.includes(p));
    note('[4 mood] asks the chosen mood added =', only(mood.asked, auto.asked).slice(0, 20));
    note('[4 mood] asks only the auto run made =', only(auto.asked, mood.asked).slice(0, 20));
    note('[4 mood] auto items =', whoOf(items(auto.out.body)), ' mood items =', whoOf(items(mood.out.body)));
    expect(only(mood.asked, auto.asked).length).toBeGreaterThan(0);
  });

  it('two different chosen moods bring back different songs', { timeout: 180_000 }, async () => {
    const soul = await oneRun(POOL, {}, { mood: { genres: ['family:soul-jazz-funk'], locked: true } });
    const elec = await oneRun(POOL, {}, { mood: { genres: ['family:electronic'], locked: true } });
    const only = (a: string[], b: string[]) => a.filter((p) => !b.includes(p));
    note('[4 mood] soul-only asks =', only(soul.asked, elec.asked).slice(0, 20));
    note('[4 mood] electronic-only asks =', only(elec.asked, soul.asked).slice(0, 20));
    note('[4 mood] soul items =', whoOf(items(soul.out.body)));
    note('[4 mood] electronic items =', whoOf(items(elec.out.body)));
    // Each chosen mood asks its OWN genre chart …
    expect(only(elec.asked, soul.asked).some((p) => p.startsWith('/chart/'))).toBe(true);
    expect(only(soul.asked, elec.asked).some((p) => p.startsWith('/chart/'))).toBe(true);
    // … and the songs that come back differ because of it.
    expect(whoOf(items(soul.out.body))).not.toEqual(whoOf(items(elec.out.body)));
  });

  it('turning mood-led discovery off takes the chosen genre chart back out of the asks', { timeout: 180_000 }, async () => {
    const on = await oneRun(POOL, {}, { mood: { genres: ['family:electronic'], locked: true } });
    const off = await oneRun(POOL, { mood_queue: false }, { mood: { genres: ['family:electronic'], locked: true } });
    note('[4 mood] mood_queue=true asks /chart =', on.asked.filter((p) => p.startsWith('/chart/')));
    note('[4 mood] mood_queue=false asks /chart =', off.asked.filter((p) => p.startsWith('/chart/')));
    note('[4 mood] items on =', whoOf(items(on.out.body)), ' off =', whoOf(items(off.out.body)));
    expect(on.asked.some((p) => p.startsWith('/chart/'))).toBe(true);
    expect(off.asked.some((p) => p.startsWith('/chart/'))).toBe(false);
  });
});

// =============================================================================================
// 5. Starred (favourite) artists
// =============================================================================================
describe('AUDIT 5 — starred artists', () => {
  const POOL: Cand[] = [
    { id: 401, artist: { id: 41, name: 'Auditor' }, rank: 500000 },
    { id: 402, artist: { id: 42, name: 'Neighbour' }, rank: 500000 },
  ];

  it('uses public charts with no personal signals and switches to artist recommendations after one star', { timeout: 180_000 }, async () => {
    const cold = await oneRun(POOL, {}, { star: false });
    note('[5 favourites] no star ->', cold.out.status, cold.out.body['message'] ?? cold.out.body);
    expect(cold.out.status).toBe(200);
    const chart = items(cold.out.body);
    expect(chart.length).toBeGreaterThan(0);
    expect(cold.out.body).toMatchObject({started_from:'Popular music from the public catalog',
      discovery:{trigger:'search',added:chart.length}});
    expect(cold.asked).toContain('/genre');
    expect(cold.asked.some(path=>/^\/chart\/\d+\/tracks/.test(path))).toBe(true);
    expect(cold.asked.some(path=>path.startsWith('/artist/'))).toBe(false);
    expect(whoOf(chart).every(name=>name.endsWith(' Act'))).toBe(true);
    expect(cold.out.body['mood']).toBeUndefined();

    const starred = await oneRun(POOL, {});
    expect(starred.out.status).toBe(200);
    const l = items(starred.out.body);
    note('[5 favourites] one star ->', whoOf(l));
    note('[5 favourites] artist pages asked =', starred.asked.filter((p) => p.startsWith('/artist/')).slice(0, 10));
    expect(l.length).toBeGreaterThan(0);
    expect(starred.asked.some((p) => p.startsWith(`/artist/${SEED.id}/`))).toBe(true);
    // The star's own songs, and the artists beside them, are what came back.
    expect(whoOf(l)).toContain('Auditor');
  });

  it('the star is what is asked for: starring an artist no service knows returns nothing', { timeout: 180_000 }, async () => {
    const asked: string[] = [];
    const api = await newApi(POOL, asked);
    await api.handle('PUT', '/api/settings', { audio: false });
    await api.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: 'Nobody At All' } });
    const out = await run(api);
    note('[5 favourites] unknown star ->', out.status, whoOf(items(out.body)), 'searched:', asked.filter((p) => p.startsWith('/search')).slice(0, 6));
    expect(items(out.body).length).toBe(0);
  });

  it('which artist is starred decides which songs come back', { timeout: 180_000 }, async () => {
    // Two catalogues on one fake service: each starred artist's own radio, and nothing shared.
    const TWO: Cand[] = [
      { id: 411, artist: { id: 41, name: 'Auditor Cut' }, rank: 500000, owner: 7 },
      { id: 412, artist: { id: 42, name: 'Auditor Friend' }, rank: 500000, owner: 7 },
      { id: 413, artist: { id: 43, name: 'Rival Cut' }, rank: 500000, owner: 8, ownerName: 'Rival' },
      { id: 414, artist: { id: 44, name: 'Rival Friend' }, rank: 500000, owner: 8, ownerName: 'Rival' },
    ];
    const starOf = async (name: string) => {
      const asked: string[] = [];
      const api = await newApi(TWO, asked);
      await api.handle('PUT', '/api/settings', { audio: false });
      // 'Rival' is artist 8 on the fake service; the star is matched by name through /search/artist.
      await api.handle('POST', '/api/fav-artists', { op: 'add', artist: { name, deezerId: name === 'Rival' ? '8' : '7' } });
      return { out: await run(api), asked };
    };
    const a = await starOf('Auditor');
    const b = await starOf('Rival');
    note('[5 favourites] star=Auditor ->', whoOf(items(a.out.body)));
    note('[5 favourites] star=Rival   ->', whoOf(items(b.out.body)));
    expect(items(a.out.body).length).toBeGreaterThan(0);
    expect(items(b.out.body).length).toBeGreaterThan(0);
    expect(whoOf(items(a.out.body)).every((n) => n.startsWith('Auditor'))).toBe(true);
    expect(whoOf(items(b.out.body)).every((n) => n.startsWith('Rival'))).toBe(true);
  });

  it('NOT A BUG, recorded: once a run has happened, un-starring no longer blocks the next run', { timeout: 180_000 }, async () => {
    const asked: string[] = [];
    const api = await newApi(POOL, asked);
    await api.handle('PUT', '/api/settings', { audio: false });
    await api.handle('POST', '/api/fav-artists', { op: 'add', artist: { name: SEED.name } });
    const withStar = await run(api);
    expect(withStar.status).toBe(200);
    expect(items(withStar.body).length).toBeGreaterThan(0);
    const off = await api.handle('POST', '/api/fav-artists', { op: 'remove', artist: { name: SEED.name } });
    const after = await api.handle('POST', '/api/recommend', {});
    note('[5 favourites] remove ->', off.status, ' next run ->', after.status, (after.body as Record<string, unknown>)['message'] ?? after.body);
    // The first run left cold starters behind (NEXT-FAV-COLD-001's other two sources), so the button
    // still works — it is the star that is gone, not the ability to discover.
    expect(after.status).toBe(200);
  });
});

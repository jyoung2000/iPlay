/**
 * DISCOVER-LEAN-001 (owner, 2026-12-16: "it feels like the sliders arent taking into account when discovering /
 * recommending music"): the Underground↔Mainstream and Older↔Newer dials add gathering lanes of their own. Measured
 * before this on the emulator, a full-Underground run's whole pool sat above Deezer rank ~400k (the relatedness
 * lanes list each scene's biggest acts by construction) and nine rows in ten carried no release date, so the two
 * ranking factors had nothing to work on. Fake HTTP, no network.
 */
import { describe, expect, it } from 'vitest';
import * as E from './engine';
import { DEFAULT_ENGINE } from './config';
import { Deezer } from './deezer';
import { Http, HostPacer, type HttpPort, type HttpRequest } from './net';
import { Job, LEAN_DEADBAND, Pipeline, undergroundFanCeiling } from './pipeline';
import { Store, MemoryBackend } from './store';

const enc = (s: string) => new TextEncoder().encode(s);
const dzTrack = (id: number, title: string, artist: { id: number; name: string }, album: Record<string, unknown> = {}) => ({
  id, title, title_short: title, duration: 170, artist, contributors: [artist], album: { id: id * 3, title: `${title} - Single`, cover_medium: 'c', ...album },
  preview: `https://p/${id}.mp3`, readable: true, rank: 500000, link: `https://www.deezer.com/track/${id}`,
});
const related = [
  { id: 201, name: 'Big Act', nb_fan: 2_000_000 },
  { id: 202, name: 'Mid Act', nb_fan: 250_000 },
  { id: 203, name: 'Small Act', nb_fan: 30_000 },
  { id: 204, name: 'Tiny Act', nb_fan: 4_000 },
];
// Second hop (the related acts of the least-followed hop-1 acts): a pop star's own related list is all big names,
// so a strong lean walks one step further; Hidden Act only appears there.
const hop2 = [{ id: 301, name: 'Hidden Act', nb_fan: 60_000 }, { id: 302, name: 'Another Big Act', nb_fan: 3_000_000 }];
const allActs = [...related, ...hop2];
// The seed's own catalogue: two hits and two deep cuts (rank is Deezer's listen rank).
const catalogue = [
  { ...dzTrack(1001, 'Seed Hit', { id: 100, name: 'Seed' }), rank: 900_000 },
  { ...dzTrack(1002, 'Seed Hit Two', { id: 100, name: 'Seed' }), rank: 700_000 },
  { ...dzTrack(1003, 'Seed Deep Cut', { id: 100, name: 'Seed' }), rank: 30_000 },
  { ...dzTrack(1004, 'Seed Rarity', { id: 100, name: 'Seed' }), rank: 20_000 },
];
const albums: Record<string, unknown[]> = {
  '100': [
    { id: 9001, title: 'Early', release_date: '1996-05-01', record_type: 'album' },
    { id: 9002, title: 'Middle', release_date: '2010-05-01', record_type: 'album' },
    { id: 9003, title: 'Late', release_date: '2024-05-01', record_type: 'album' },
    { id: 9004, title: 'Brand New', release_date: new Date().toISOString().slice(0, 10), record_type: 'album' },
    { id: 9005, title: 'A Single', release_date: '1990-01-01', record_type: 'single' },
  ],
};

async function gatherWith(lean: { popularity: number; newness: number }) {
  const asked: string[] = [];
  const port: HttpPort = {
    async request(req: HttpRequest) {
      asked.push(req.url);
      const u = new URL(req.url);
      const p = u.pathname;
      const json = (body: unknown) => ({ status: 200, headers: {}, body: enc(JSON.stringify(body)) });
      if (u.host !== 'api.deezer.com') return json({ data: [] });
      const relOf = /^\/artist\/(\d+)\/related$/.exec(p);
      if (relOf) return json({ data: relOf[1] === '100' ? related : hop2 });
      const top = /^\/artist\/(\d+)\/top$/.exec(p);
      if (top && top[1] === '100') return json({ data: u.searchParams.get('limit') === '100' ? catalogue : catalogue.slice(0, 2) });
      if (top) { const a = allActs.find((r) => String(r.id) === top[1]); return json({ data: a ? [dzTrack(Number(top[1]) * 10, `${a.name} Hit`, { id: a.id, name: a.name })] : [] }); }
      const alb = /^\/artist\/(\d+)\/albums$/.exec(p);
      if (alb) return json({ data: albums[alb[1]!] ?? [] });
      const one = /^\/album\/(\d+)$/.exec(p);
      if (one) {
        const meta = Object.values(albums).flat().find((a) => String((a as { id: number }).id) === one[1]) as Record<string, unknown> | undefined;
        if (!meta) return json({ error: { type: 'DataException', message: 'no data' } });
        return json({ ...meta, artist: { id: 100, name: 'Seed' }, tracks: { data: [dzTrack(Number(one[1]) * 10 + 1, `${meta['title']} Song`, { id: 100, name: 'Seed' })] } });
      }
      return json({ data: [] });
    },
  };
  const http = new Http(port, new HostPacer({}, 0));
  const store = await Store.open(new MemoryBackend());
  const dz = new Deezer(http, store);
  const p = new Pipeline(store, http, dz, null as never, null as never, { search: async () => [] } as never, null, null);
  const seed = { key: 'seed|seed hit', title: 'Seed Hit', artists: ['Seed'], provider: 'local', platform_id: '' };
  const profiles = { [seed.key]: { dz: { artist_ids: { deezer: '100' } }, ytm_vid: null, dz_uncertain: [] } };
  const job = new Job('t');
  job.meter = p.meter({});
  const out = await p.gather(job, [seed], profiles, DEFAULT_ENGINE, false, undefined, new Set(), { colours: [], cursor: 0 }, { lean });
  const prov = (title: string) => ((out.cands.find((x) => x['title'] === title)?.['provenance'] as E.Provenance[] | undefined) ?? []).map((p) => [p.relation, p.via]);
  const titles = out.cands.map((c) => String(c['title']));
  return { out, asked, prov, titles, sources: Object.keys(job.sources).map((k) => k.split(':')[0]!) };
}

describe('DISCOVER-LEAN-001: the Underground dial adds a lane of less-followed related acts', () => {
  it('the neutral middle (and the deadband) adds no lane and no request', async () => {
    const mid = await gatherWith({ popularity: 0.5, newness: 0.5 });
    expect(mid.sources).not.toContain('deezer-underground');
    expect(mid.sources).not.toContain('deezer-era');
    // The deadband is in lean units (2*slider-1), so a slider inside 0.5 ± LEAN_DEADBAND/2 stays silent.
    const edge = await gatherWith({ popularity: 0.5 - LEAN_DEADBAND / 2 + 0.01, newness: 0.5 });
    expect(edge.sources).not.toContain('deezer-underground');
  });
  it('full Underground opens the least-followed acts under the ceiling and tags their songs', async () => {
    const r = await gatherWith({ popularity: 0, newness: 0.5 });
    expect(r.sources).toContain('deezer-underground');
    expect(r.prov('Tiny Act Hit')).toContainEqual(['underground_artist_top', 'Tiny Act']);
    expect(r.prov('Small Act Hit')).toContainEqual(['underground_artist_top', 'Small Act']);
    // 250k fans is above the full-Underground ceiling (40k); the lane did not open that act for this lean.
    expect(r.prov('Mid Act Hit').some(([rel]) => rel === 'underground_artist_top')).toBe(false);
    expect(r.prov('Big Act Hit').some(([rel]) => rel === 'underground_artist_top')).toBe(false);
  });
  it("a strong lean walks a second hop and finds the act only the related acts' lists name", async () => {
    const r = await gatherWith({ popularity: 0.1, newness: 0.5 });
    // Ceiling at this lean is ~50k: Tiny (4k) and Small (30k) fit; Hidden (60k) is the next least-followed and
    // fills the third place because the lane always opens three acts.
    expect(r.asked.some((u) => u.includes('/artist/204/related'))).toBe(true);
    expect(r.prov('Hidden Act Hit')).toContainEqual(['underground_artist_top', 'Hidden Act']);
    expect(r.prov('Another Big Act Hit').some(([rel]) => rel === 'underground_artist_top')).toBe(false);
  });
  it('the mildest lean stays on the first hop', async () => {
    const r = await gatherWith({ popularity: 0.5 - LEAN_DEADBAND / 2, newness: 0.5 });
    expect(r.asked.some((u) => /\/artist\/20\d\/related/.test(u))).toBe(false);
  });
  it("the starting artist's lowest-listened songs come in as deep cuts, its hits do not", async () => {
    const r = await gatherWith({ popularity: 0, newness: 0.5 });
    expect(r.sources).toContain("deezer-deep-cuts");
    expect(r.asked.some((u) => u.includes("/artist/100/top?limit=100"))).toBe(true);
    expect(r.prov('Seed Rarity')).toContainEqual(['deep_cut', null]);
    expect(r.prov('Seed Deep Cut')).toContainEqual(['deep_cut', null]);
    expect(r.prov('Seed Hit Two').some(([rel]) => rel === 'deep_cut')).toBe(false);
  });
  it('the lane credits its artists to the artist factor like related acts', async () => {
    const r = await gatherWith({ popularity: 0, newness: 0.5 });
    expect([...(r.out.related.get('seed|seed hit') ?? [])]).toContain('tiny act');
  });
  it('the mildest Underground lean keeps a mid-sized act under its 300k ceiling', async () => {
    const r = await gatherWith({ popularity: 0.5 - LEAN_DEADBAND / 2, newness: 0.5 });
    expect(r.prov('Mid Act Hit')).toContainEqual(['underground_artist_top', 'Mid Act']);
    expect(r.prov('Big Act Hit').some(([rel]) => rel === 'underground_artist_top')).toBe(false);
  });
  it('the ceiling runs from 300k at the deadband to 40k at full lean', () => {
    expect(undergroundFanCeiling(LEAN_DEADBAND)).toBe(300_000);
    expect(undergroundFanCeiling(1)).toBe(40_000);
    expect(undergroundFanCeiling(0.6)).toBeGreaterThan(40_000);
    expect(undergroundFanCeiling(0.6)).toBeLessThan(300_000);
  });
  it('a Mainstream lean adds no underground lane', async () => {
    const r = await gatherWith({ popularity: 1, newness: 0.5 });
    expect(r.sources).not.toContain('deezer-underground');
  });
});

describe('DISCOVER-LEAN-001: the Older↔Newer dial opens albums at the asked end of connected catalogues', () => {
  it('full Older opens the earliest album, dated, and skips singles', async () => {
    const r = await gatherWith({ popularity: 0.5, newness: 0 });
    expect(r.sources).toContain('deezer-era');
    expect(r.prov('Early Song')).toContainEqual(['era_album', null]);
    const early = r.out.cands.find((c) => c['title'] === 'Early Song')!;
    expect((early['release'] as { date: string }).date).toBe('1996-05-01');
    expect(r.titles).not.toContain('A Single Song');
    expect(r.titles).not.toContain('Late Song');
  });
  it('full Newer opens the latest album outside the new-release window (recent covers that window)', async () => {
    const r = await gatherWith({ popularity: 0.5, newness: 1 });
    expect(r.prov('Late Song')).toContainEqual(['era_album', null]);
    expect(r.titles).not.toContain('Early Song');
    // The brand-new album belongs to the recent-releases lane, not this one.
    expect(r.prov('Brand New Song').some(([rel]) => rel === 'era_album')).toBe(false);
  });
  it('a lean past 0.75 opens two albums per artist', async () => {
    const r = await gatherWith({ popularity: 0.5, newness: 0.1 });
    expect(r.prov('Early Song')).toContainEqual(['era_album', null]);
    expect(r.prov('Middle Song')).toContainEqual(['era_album', null]);
  });
});

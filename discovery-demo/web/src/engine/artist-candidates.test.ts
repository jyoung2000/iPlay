import { describe, expect, it } from 'vitest';
import { artistCandidates, mergeArtistCandidates, SC_ARTIST_UPLOAD_LIMIT } from './artist-candidates';
import { SoundCloud } from './soundcloud';
import { CancelToken, Cancelled, BudgetExceeded, Meter } from './net';
import { makeTrack } from './track';

const raw = (id: number, title: string, username = 'Tooly?') => ({ kind: 'track', id, title, duration: 136000, user: { id: 5, username }, permalink_url: `https://soundcloud.com/tooly/song-${id}` });
function source(verified = true, titles = ['One', 'Two', 'Exclusive SC']) {
  const paths: string[] = []; const contexts: unknown[] = [];
  const mapper = new SoundCloud(null as never);
  const sc = { toTrack: (x: Record<string, any>) => mapper.toTrack(x), api: async (path: string, c: unknown) => {
    paths.push(path); contexts.push(c);
    return { collection: path.startsWith('/search/users') ? [{ id: 5, username: 'Tooly?(@walkinghardt)', verified, track_count: 3000 }] : titles.map((s, i) => raw(i + 1, s)) };
  } };
  return { sc: sc as unknown as SoundCloud, paths, contexts };
}
const known = ['One', 'Two'].map((title, i) => makeTrack({ provider: 'deezer', platformId: String(i), title, artists: ['Tooly?'], duration: 136, url: '' }));

it('reuses bounded artist uploads across discovery runs, but honours explicit refresh', async () => {
  const { Store, MemoryBackend } = await import('./store');
  const store = await Store.open(new MemoryBackend());
  const { sc, paths } = source();
  await artistCandidates(sc, 'Tooly?', known, {}, store);
  await artistCandidates(sc, 'Tooly?', known, {}, store);
  expect(paths).toHaveLength(2);
  await artistCandidates(sc, 'Tooly?', known, { refresh: true }, store);
  expect(paths).toHaveLength(4);
});

describe('bounded verified artist upload candidates', () => {
  it('adds unique SoundCloud uploads alongside catalogue songs, bounded to one small upload page', async () => {
    const { sc, paths, contexts } = source(true, Array.from({ length: 40 }, (_, i) => `SC exclusive ${i}`));
    const c = { token: new CancelToken(), meter: new Meter(2000000, 5000000) };
    const got = await artistCandidates(sc, 'Tooly?', known, c);
    expect(got).toHaveLength(SC_ARTIST_UPLOAD_LIMIT);
    expect(paths).toHaveLength(2);
    expect(paths[1]).toMatch(/limit=24(?:&|$)/);
    expect(contexts.every((x) => x === c)).toBe(true);
    const merged = mergeArtistCandidates(known, got);
    expect(merged).toHaveLength(known.length + SC_ARTIST_UPLOAD_LIMIT);
    expect(merged[0]?.provider).toBe('deezer');
  });
  it('an unverified namesake needs two known recordings; one fan upload is insufficient', async () => {
    expect(await artistCandidates(source(false, ['One', 'Stranger']).sc, 'Tooly?', known, {})).toEqual([]);
    const got = await artistCandidates(source(false).sc, 'Tooly?', known, {});
    expect(got.some((x) => x.title === 'Exclusive SC')).toBe(true);
  });
  it('rejects different versions and durations as identity evidence', async () => {
    expect(await artistCandidates(source(false, ['One (Remix)', 'Two (Live)']).sc, 'Tooly?', known, {})).toEqual([]);
    expect(await artistCandidates(source(false).sc, 'Tooly?', known.map((x) => ({ ...x, duration: 20 })), {})).toEqual([]);
  });
  it('never swallows cancellation or increases the passed allowance', async () => {
    const token = new CancelToken(); token.cancel('stop'); const { sc, paths } = source();
    await expect(artistCandidates(sc, 'Tooly?', known, { token })).rejects.toBeInstanceOf(Cancelled);
    expect(paths).toEqual([]);
    const blocked = source(); blocked.sc.api = async () => { throw new BudgetExceeded('spent'); };
    await expect(artistCandidates(blocked.sc, 'Tooly?', known, {})).rejects.toBeInstanceOf(BudgetExceeded);
  });
});


it('starred artist cold-start wires verified SC uploads into final gather alongside Deezer', async () => {
  const { LocalApi } = await import('./local-api');
  const { MemoryBackend, Store } = await import('./store');
  const { Job, Pipeline } = await import('./pipeline');
  const { DEFAULT_ENGINE } = await import('./config');
  const store = await Store.open(new MemoryBackend());
  const api = new LocalApi({ store, encoder: null, port: { request: async () => { throw new Error('no network in fixture'); } }, spotifySearch: () => async () => [] });
  const internal = api as unknown as { sc: SoundCloud };
  const fake = source(); internal.sc.api = fake.sc.api;
  const job = new Job('starred-sc');
  const parts = await (api as unknown as { favSeeds(j: typeof job, a: { name: string; deezerId: string }[]): Promise<{ seed: Record<string, any>; profile: Record<string, any> }[]> }).favSeeds(job, [{ name: 'Tooly?', deezerId: '5' }]);
  const part = parts[0]!;
  expect(part.profile['soundcloud_artist_candidates'].some((t: { title: string }) => t.title === 'Exclusive SC')).toBe(true);
  const catalogue = [...known, makeTrack({ provider: 'deezer', platformId: 'unique', title: 'Catalogue only', artists: ['Tooly?'], duration: 136, url: '' })];
  const dz = { artistRadio: async () => catalogue, artistTop: async () => catalogue, relatedArtists: async () => [], recentAlbums: async () => [] };
  const p = new Pipeline(store, null as never, dz as never, {} as never, internal.sc, { search: async () => [] } as never, null, null);
  const out = await p.gather(job, [part.seed], { [part.seed['key']]: part.profile }, DEFAULT_ENGINE, false);
  expect(out.cands.some((t) => t['provider'] === 'deezer')).toBe(true);
  const exclusive = out.cands.find((t) => t['title'] === 'Exclusive SC');
  expect(exclusive?.['provider']).toBe('soundcloud');
  expect(exclusive?.['provenance']).toContainEqual(expect.objectContaining({ source: 'soundcloud-artist' }));
});

it('Customize openArtist merges SC uniques even while a catalogue page has songs', async () => {
  const { LocalApi } = await import('./local-api');
  const { MemoryBackend, Store } = await import('./store');
  const { Job } = await import('./pipeline');
  const { normaliseCriteria } = await import('./custom-discovery');
  const store = await Store.open(new MemoryBackend());
  const api = new LocalApi({ store, encoder: null, port: { request: async () => { throw new Error('no network in fixture'); } }, spotifySearch: () => async () => [] });
  const internal = api as unknown as { sc: SoundCloud; artists: { open: (...args: unknown[]) => Promise<unknown> } };
  const fake = source(); internal.sc.api = fake.sc.api;
  internal.artists.open = async () => ({ name: 'Tooly?', songs: known, features: [], similar: [] });
  const job = new Job('custom-sc');
  const crit = normaliseCriteria({ count: 5, artists: [{ name: 'Tooly?', own: true, features: false, collaborators: false, similar: false }] });
  await (api as unknown as { runCustom(j: typeof job, c: typeof crit, exclude: Set<string>, settings: Record<string, any>): Promise<void> }).runCustom(job, crit, new Set(), api.settings());
  expect(job.error).toBeNull();
  const saved = store.get<Record<string, any>>('last_result');
  expect(saved?.['items'].some((it: { track: { title: string } }) => it.track.title === 'Exclusive SC')).toBe(true);
  expect(saved?.['items'].some((it: { track: { provider: string } }) => it.track.provider === 'deezer')).toBe(true);
});

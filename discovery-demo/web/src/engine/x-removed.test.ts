// X-REMOVED-001 (owner, 2026-12-09): "Ensure songs that are x'd aren't recommended again after being removed".
// The X on a queue row is a dislike (REMOVE-CONFIRM-001). Every way a song can come back as a recommendation is
// tried here, with the X'd song offered as itself AND as the same recording from another service (a song's key folds
// those together): the main run, the Clear refill, the opening fill, the public-catalog fill and Customize discovery.
// Find similar has its own test (SIMILAR-REMOVED-001). Undoing the dislike frees the song again.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const t = (provider: string, id: string, title: string, artist: string): Track =>
  ({ ...makeTrack({ provider, platformId: id, title, artists: [artist], url: `https://example.invalid/${provider}/${id}`, duration: 200 }), preview: `https://cdn.example/${provider}-${id}.mp3` }) as Track;

const XD = t('deezer', '1', 'Gone For Good', 'Removed Artist');
// The same recording from another service, titled differently; its key folds to the X'd song's.
const XD_ELSEWHERE = t('ytmusic', 'yt-gone', 'Gone For Good (Official Audio)', 'Removed Artist');
const FINE = Array.from({ length: 12 }, (_, i) => t('deezer', String(100 + i), `Keeper ${i}`, `Artist ${i}`));
const SEED = t('deezer', '900', 'Starting Song', 'Seed Artist');

async function setup() {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: 30 });
  await store.setSeeds([SEED as unknown as Dict]);
  const api = new LocalApi({ store, port, encoder: null });
  const handle = async (m: string, path: string, body?: Dict) => (await api.handle(m, path, body ?? {})).body as Dict;
  // The X: the page sends a dislike for the row (Results.tsx), which also takes it off the queue.
  await store.put('last_result', { phase: 'final', items: [{ rank: 1, track: XD, score: 1, reasons: [], playback: {} }], count: 1 });
  await handle('POST', '/api/feedback', { kind: 'dislike', track: XD, event_id: 'x-1' });
  const done = async (id: string) => {
    let s: Dict = {};
    for (let i = 0; i < 400; i++) {
      s = await handle('GET', `/api/jobs/${id}`);
      if (s['done']) return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`job did not finish: ${JSON.stringify({ phase: s['phase'], progress: s['progress'], error: s['error'] })}`);
  };
  const queueKeys = () => (((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as { track: Dict }[]).map((x) => String(x.track['key']));
  const queueTitles = () => (((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as { track: Dict }[]).map((x) => String(x.track['title']));
  return { store, api, handle, done, queueKeys, queueTitles };
}
/** The search sources offer the X'd song (both copies) among songs that are fine. */
const offerBack = (api: LocalApi) => {
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((s) => s);
  vi.spyOn(api.pipeline, 'gather').mockResolvedValue({ cands: [XD, XD_ELSEWHERE, ...FINE] as never, related: new Map() } as never);
  // Genre, tempo and sound look-ups would go to the network; they do not decide which songs are allowed.
  vi.spyOn(api.pipeline, 'enrich').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });
  // The public catalog (used before there is any listening, and by a refill with nothing to start from) offers it too.
  const dz = (api as unknown as { dz: Dict }).dz;
  dz['genreChart'] = async () => [XD, XD_ELSEWHERE, ...FINE];
  dz['genreIds'] = async () => ({});
};
const notBack = (keys: string[], titles: string[]) => {
  expect(keys).not.toContain(XD.key);
  expect(keys).not.toContain(XD_ELSEWHERE.key);
  expect(titles.filter((x) => /gone for good/i.test(x))).toEqual([]);
};

describe('a song the listener X\u2019d is never recommended again (X-REMOVED-001)', () => {
  it('the X really took it off the queue', async () => {
    const { queueKeys } = await setup();
    expect(queueKeys()).not.toContain(XD.key);
  });

  it('Find my next favorite does not bring it back, under its own key or another service\u2019s', { timeout: 20_000 }, async () => {
    const { api, handle, done, queueKeys, queueTitles } = await setup();
    offerBack(api);
    const r = await handle('POST', '/api/recommend', {});
    expect(r['job']).toBeTruthy();
    const s = await done(String(r['job']));
    expect(s['error']).toBeFalsy();
    expect(queueKeys().length).toBeGreaterThan(0);
    notBack(queueKeys(), queueTitles());
  });

  it('a listening top-up and the Clear refill do not bring it back', { timeout: 20_000 }, async () => {
    const { api, handle, done, queueKeys, queueTitles } = await setup();
    offerBack(api);
    await handle('POST', '/api/queue/clear', {});
    const r = await handle('POST', '/api/recommend', { trigger: 'refill' });
    await done(String(r['job']));
    expect(queueKeys().length).toBeGreaterThan(0);
    notBack(queueKeys(), queueTitles());
  });

  it('the opening fill does not bring it back', { timeout: 20_000 }, async () => {
    const { api, handle, done, queueKeys, queueTitles } = await setup();
    offerBack(api);
    const r = await handle('POST', '/api/recommend', { trigger: 'open' });
    await done(String(r['job']));
    expect(queueKeys().length).toBeGreaterThan(0);
    notBack(queueKeys(), queueTitles());
  });

  it('the public-catalog fill (no history yet) does not bring it back', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port, encoder: null });
    await api.handle('POST', '/api/feedback', { kind: 'dislike', track: XD, event_id: 'x-cat' });
    // Only the dislike is on record, so no plays, stars or starting songs: the catalog fill runs.
    const dz = (api as unknown as { dz: Dict }).dz;
    dz['genreChart'] = async () => [XD, XD_ELSEWHERE, ...FINE];
    dz['genreIds'] = async () => ({});
    Object.assign(api, { coldStarters: () => [] });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as Dict;
    expect(r['job']).toBeTruthy();
    for (let i = 0; i < 300; i++) { const s = (await api.handle('GET', `/api/jobs/${r['job']}`)).body as Dict; if (s['done']) break; await new Promise((res) => setTimeout(res, 2)); }
    const items = (((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as { track: Dict }[]);
    expect(items.length).toBeGreaterThan(0);
    notBack(items.map((x) => String(x.track['key'])), items.map((x) => String(x.track['title'])));
  });

  it('Customize discovery skips it even when the page no longer sends it (after a Clear or a restart)', async () => {
    const { api } = await setup();
    let seen: { exclude: Set<string> } | null = null;
    const custom = await import('./custom-discovery');
    const spy = vi.spyOn(custom, 'runCustomDiscovery').mockImplementation(async (_c: unknown, _p: unknown, o: { exclude: ReadonlySet<string> }) => {
      seen = { exclude: new Set(o.exclude) };
      return { picked: [], asked: 0, reason: 'test' } as never;
    });
    const r = (await api.handle('POST', '/api/discover/custom', { criteria: { genres: ['pop'] }, exclude: [] })).body as Dict;
    for (let i = 0; i < 300 && !seen; i++) await new Promise((res) => setTimeout(res, 2));
    spy.mockRestore();
    expect(r['job']).toBeTruthy();
    expect(seen).not.toBeNull();
    expect(seen!.exclude.has(XD.key)).toBe(true);
    expect(seen!.exclude.has(XD_ELSEWHERE.key)).toBe(true);
  });

  it('the shared check refuses both copies and nothing else', async () => {
    const { api } = await setup();
    const refused = (api as unknown as { refusedTest(): (t: Dict) => boolean }).refusedTest();
    expect(refused(XD as never)).toBe(true);
    expect(refused(XD_ELSEWHERE as never)).toBe(true);
    expect(refused(FINE[0] as never)).toBe(false);
    // Another song by the same artist is still welcome; only that song is gone.
    expect(refused(t('deezer', '55', 'A Different Song', 'Removed Artist') as never)).toBe(false);
    // So is a song of the same name by someone else.
    expect(refused(t('deezer', '56', 'Gone For Good', 'Somebody Else') as never)).toBe(false);
    // Copies of the same recording are refused: remastered, clean or explicit, featuring someone.
    for (const name of ['Gone For Good - Remastered 2011', 'Gone For Good (Clean)', 'Gone For Good (Explicit)', 'Gone For Good (feat. Guest)'])
      expect(refused(t('soundcloud', name, name, 'Removed Artist') as never), name).toBe(true);
    // A different recording of it is not: a remix, a live take, a sped-up version.
    for (const name of ['Gone For Good (Remix)', 'Gone For Good (Live)', 'Gone For Good (Sped Up)'])
      expect(refused(t('soundcloud', name, name, 'Removed Artist') as never), name).toBe(false);
  });

  it('a song removed with Remove (not the X) is refused the same way', async () => {
    const { api, handle } = await setup();
    const other = t('deezer', '77', 'Taken Off', 'Some Artist');
    await handle('POST', '/api/feedback', { kind: 'hide', track: other, event_id: 'h-1' });
    const refused = (api as unknown as { refusedTest(): (t: Dict) => boolean }).refusedTest();
    expect(refused(other as never)).toBe(true);
  });

  it('undoing the dislike frees the song again', async () => {
    const { api, handle } = await setup();
    await handle('POST', '/api/feedback', { kind: 'undislike', track: XD, event_id: 'x-2' });
    const refused = (api as unknown as { refusedTest(): (t: Dict) => boolean }).refusedTest();
    expect(refused(XD as never)).toBe(false);
    expect(refused(XD_ELSEWHERE as never)).toBe(false);
  });
});

/**
 * UNOFFICIAL-SONGS-001: the discovery run asks YouTube's videos listing for unreleased songs, remixes
 * and mashups *only* when the setting is on, keeps only related uploads, and treats a provider failure
 * as "no finds" rather than an error. Deterministic stubs; no network.
 */
import { describe, expect, it, vi } from 'vitest';
import { Job, Pipeline } from './pipeline';
import { MemoryBackend, Store } from './store';
import { DEFAULT_ENGINE } from './config';
import type { Dict } from './shape';

const seed: Dict = { key: 'a|song', title: 'Song', artists: ['A'], provider: 'deezer', platform_id: '1', duration: 200 };
const profiles: Record<string, Dict> = { 'a|song': { ytm_vid: null, dz: null, dz_uncertain: [] } };

const uploads = [
  { provider: 'ytmusic', platform_id: 'r1', title: 'Song (DJ X Remix)', artists: ['A'], url: 'u-r1', duration: 200, kind: 'video' },
  { provider: 'ytmusic', platform_id: 'n1', title: 'Brand New', artists: ['A'], url: 'u-n1', duration: 190, kind: 'video' },
  { provider: 'ytmusic', platform_id: 's1', title: 'Song', artists: ['A'], url: 'u-s1', duration: 200, kind: 'video' },
  { provider: 'ytmusic', platform_id: 'x1', title: 'Other Track', artists: ['Z'], url: 'u-x1', duration: 180, kind: 'video' },
  { provider: 'ytmusic', platform_id: 'l1', title: 'Song (Live)', artists: ['A'], url: 'u-l1', duration: 260, kind: 'video' },
];

async function gather(opts: { includeUnofficial?: boolean }, searchVideos = vi.fn(async () => uploads)) {
  const store = await Store.open(new MemoryBackend());
  const ytm = { related: vi.fn(async () => ({ songs: [], artists: [] })), radio: vi.fn(async () => []), searchVideos };
  const apple = { search: vi.fn(async () => []) };
  const spotify = vi.fn(async () => []);
  const p = new Pipeline(store, null as never, {} as never, ytm as never, null as never, apple as never, spotify as never, null);
  const out = await p.gather(new Job('t'), [seed], profiles, { ...DEFAULT_ENGINE }, true, undefined, undefined, { colours: [], cursor: 0 }, opts);
  return { out, searchVideos };
}

describe('include_unofficial off (the default)', () => {
  it('asks YouTube videos nothing at all', async () => {
    const { out, searchVideos } = await gather({});
    expect(searchVideos).not.toHaveBeenCalled();
    expect(out.cands).toEqual([]);
  });
});

describe('include_unofficial on', () => {
  it('asks a bounded set of questions and keeps only related, non-live uploads as songs', async () => {
    const { out, searchVideos } = await gather({ includeUnofficial: true });
    expect(searchVideos).toHaveBeenCalled();
    expect(searchVideos.mock.calls.length).toBeLessThanOrEqual(2); // one seed, two questions
    const ids = out.cands.map((c) => c['platform_id']);
    expect(ids).toContain('r1'); // remix
    expect(ids).toContain('n1'); // unreleased by the same artist
    expect(ids).not.toContain('s1'); // the original again
    expect(ids).not.toContain('x1'); // unrelated
    expect(ids).not.toContain('l1'); // live
    const remix = out.cands.find((c) => c['platform_id'] === 'r1') as Dict;
    expect(remix['kind']).toBe('song'); // a `video` would be dropped downstream
    expect(remix['unofficial']).toBe(true);
    // The remix is its own recording: it did not collapse into the seed's key.
    expect(remix['key']).not.toBe(seed['key']);
  });

  it('a videos-search failure is no finds, not an error', async () => {
    const { out } = await gather({ includeUnofficial: true }, vi.fn(async () => { throw new Error('offline'); }));
    expect(out.cands).toEqual([]);
  });
});

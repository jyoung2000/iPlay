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
  { provider: 'ytmusic', platform_id: 'n1', title: 'Brand New (Unreleased)', artists: ['A'], url: 'u-n1', duration: 190, kind: 'video' },
  { provider: 'ytmusic', platform_id: 's1', title: 'Song', artists: ['A'], url: 'u-s1', duration: 200, kind: 'video' },
  { provider: 'ytmusic', platform_id: 'x1', title: 'Other Track', artists: ['Z'], url: 'u-x1', duration: 180, kind: 'video' },
  { provider: 'ytmusic', platform_id: 'l1', title: 'Song (Live)', artists: ['A'], url: 'u-l1', duration: 260, kind: 'video' },
];

/** UNOFFICIAL-SONGS-001: a mashup producer's own uploads. ch1 names the seed artist (no marker), so
 * only the channel source keeps it; ch2 concerns nobody in the run, so it is dropped. */
const channelUploads = [
  { provider: 'ytmusic', platform_id: 'ch1', title: 'A - Cut 9', artists: ['Some Producer'], url: 'u-ch1', duration: 180, kind: 'song' },
  { provider: 'ytmusic', platform_id: 'ch2', title: 'Nothing To Do With It', artists: ['Some Producer'], url: 'u-ch2', duration: 180, kind: 'song' },
];

async function gather(opts: { includeUnofficial?: boolean }, searchVideos = vi.fn(async () => uploads), channelFn = vi.fn(async () => channelUploads), catalogOnly=false) {
  const store = await Store.open(new MemoryBackend());
  // UNOFFICIAL-YT-001: the unofficial questions go to youtube.com's own search (`searchYouTube`); the test's stub keeps its name.
  const credit={kind:'song',artist_ids:{ytmusic:'UC'+'a'.repeat(22)},video_type:'MUSIC_VIDEO_TYPE_ATV'};
  const release={...uploads[0],...credit};
  const search=vi.fn(async (_query:string)=>[
    ...uploads.map(track=>({...track,...credit})),
    {...release,title:'New recording (Preview)',platform_id:'preview',duration:30},
    {...release,title:'Song (Mashup)',platform_id:'mixed'},
    {...release,title:'Early Cut (Demo)',platform_id:'demo'},
    {...release,title:'Spring Archive (Leaks)',platform_id:'archive'},
    {...release,title:'A - Song (Remix)',artists:['Other'],platform_id:'uncredited'},
    {...release,title:'A - Spring Archive (Leaks)',artists:['Other'],platform_id:'title-only'},
    {...release,title:'Unverified release (Unreleased)',artist_ids:{},platform_id:'unverified'},
    {...release,title:'Song (Bootleg Remix)',platform_id:'forbidden'},
    {...release,title:'Song (Remix)',video_type:'MUSIC_VIDEO_TYPE_UGC',platform_id:'video'},
  ]);
  const ytm = { search, related: vi.fn(async () => ({ songs: [], artists: [] })), radio: vi.fn(async () => []), searchYouTube: searchVideos, searchVideos: vi.fn(async () => []), channelUploads: channelFn };
  const apple = { search: vi.fn(async () => []) };
  const spotify = vi.fn(async () => []);
  const p = new Pipeline(store, null as never, {} as never, ytm as never, null as never, apple as never, spotify as never, null,catalogOnly);
  const out = await p.gather(new Job('t'), [seed], profiles, { ...DEFAULT_ENGINE }, true, undefined, undefined, { colours: [], cursor: 0 }, opts);
  return { out, searchVideos, channelUploads: ytm.channelUploads, search };
}

it('Docker uses catalog song metadata only when enabled and requires a matching artist credit',async()=>{
  const disabled=await gather({},undefined,undefined,true);
  expect(disabled.search).not.toHaveBeenCalled();
  const {out,search,searchVideos,channelUploads}=await gather({includeUnofficial:true},undefined,undefined,true);
  expect(searchVideos).not.toHaveBeenCalled();
  expect(channelUploads).not.toHaveBeenCalled();
  expect(search.mock.calls.map(([query])=>query).sort()).toEqual(['A Song mashup','A Song remix','A demo','A mashup','A preview','A remix']);
  expect(out.cands.map(t=>t.platform_id).sort()).toEqual(['archive','demo','mixed','n1','preview','r1']);
});

describe('include_unofficial off (the default)', () => {
  it('asks YouTube videos nothing at all', async () => {
    const { out, searchVideos } = await gather({});
    expect(searchVideos).not.toHaveBeenCalled();
    expect(out.cands).toEqual([]);
  });
});

describe('include_unofficial on', () => {
  it('asks a bounded set of questions and keeps only related, non-live uploads as songs', async () => {
    const { out, searchVideos, channelUploads: channelFn } = await gather({ includeUnofficial: true });
    expect(searchVideos).toHaveBeenCalled();
    // One seed: two per-song questions ("remix", "mashup") plus four per-artist ones (unreleased, remix,
    // mashup, leak).
    expect(searchVideos.mock.calls.length).toBeLessThanOrEqual(6);
    const asked = searchVideos.mock.calls.map((call) => (call as unknown[])[0]);
    for (const term of ['unreleased', 'remix', 'mashup', 'leak']) expect(asked).toContain(`A ${term}`);
    // One browse of each mashup channel, once.
    expect(channelFn).toHaveBeenCalledTimes(1);
    const ids = out.cands.map((c) => c['platform_id']);
    expect(ids).toContain('r1'); // remix
    expect(ids).toContain('n1'); // unreleased by the same artist
    expect(ids).toContain('ch1'); // the producer's upload that names a seed artist
    expect(ids).not.toContain('s1'); // the original again
    expect(ids).not.toContain('x1'); // unrelated
    expect(ids).not.toContain('l1'); // live
    expect(ids).not.toContain('ch2'); // a producer's upload about nobody in the run
    const remix = out.cands.find((c) => c['platform_id'] === 'r1') as Dict;
    expect(remix['kind']).toBe('song'); // a `video` would be dropped downstream
    expect(remix['unofficial']).toBe(true);
    // The remix is its own recording: it did not collapse into the seed's key.
    expect(remix['key']).not.toBe(seed['key']);
    expect((out.cands.find((c) => c['platform_id'] === 'ch1') as Dict)['unofficial']).toBe(true);
  });

  it('a videos-search failure is no finds, not an error', async () => {
    const { out } = await gather({ includeUnofficial: true }, vi.fn(async () => { throw new Error('offline'); }), vi.fn(async () => { throw new Error('offline'); }));
    expect(out.cands).toEqual([]);
  });
});

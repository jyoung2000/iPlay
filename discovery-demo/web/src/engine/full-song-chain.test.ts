import { describe, expect, it, vi } from 'vitest';
import { explicitness, findFullSong, searchVariants, type ChainSources } from './full-song-chain';
import type { Track } from '../api';

/**
 * SOURCE-CHAIN-001 — a song must not be undownloadable just because YouTube Music's first search
 * missed it.
 *
 * Owner: "fix any error that stops sources from downloading 97 out of 97 songs locally ... Ensure
 * sources can download needed data and actively trys different or retries sources. The downloader &
 * sources needs to download 100% of songs".
 *
 * Before this, `fullSong` asked `ytm.findMatch` once and, on no confident match, wrote
 * `{id: null, source: 'none'}` for six hours — with SoundCloud, Apple and Spotify clients sitting
 * unused on the same object. `matchRecordings` rejects a candidate whose duration differs by more
 * than 8s, so one long YouTube upload was enough to make a song permanently unavailable.
 */

const track = (o: Partial<Track> = {}): Track => ({
  key: 'k', provider: 'deezer', platform_id: '1', title: 'Wallpaper', artists: ['Kevin MacLeod'],
  duration: 180, url: undefined, ...o,
} as Track);

const cand = (o: Partial<Track> = {}): Track => ({
  key: 'c', provider: 'ytmusic', platform_id: 'abcdefghijk', title: 'Wallpaper', artists: ['Kevin MacLeod'],
  duration: 180, ...o,
} as Track);

describe('radio edition lookups', () => {
  const artists = ['Diddy', 'Keyshia Cole'];
  const target = track({title:'Last Night (feat. Keyshia Cole) (Radio Edit)', artists, duration:255, explicit:false});
  const radio = cand({title:'Last Night (Radio Version)', artists, duration:255, explicit:false});

  it('finds a catalog with separate credits and Radio Version metadata within two queries', async () => {
    const search = vi.fn(async (q:string) => q === 'Diddy Keyshia Cole Last Night' ? [radio] : []);
    const result = await findFullSong(target, {ytm:{search},sc:null}, {maxQueries:2});
    expect(result).toMatchObject({id:radio.platform_id, source:'match'});
    expect(search.mock.calls.map(c=>c[0])).toEqual(['Diddy '+target.title, 'Diddy Keyshia Cole Last Night']);
  });

  it('rejects the long album cut, official video, unrelated credits and remixes even on broader searches', async () => {
    const search = async () => [
      {...radio, title:'Last Night', duration:389},
      {...radio, title:'Last Night (Official Music Video)', duration:264},
      {...radio, title:'Last Night (Radio Edit)', artists:['Unrelated artist']},
      {...radio, title:'Last Night (Club Remix) (Radio Edit)'},
      {...radio, title:'Last Night (Radio Edit)', duration:259},
    ];
    expect((await findFullSong(target, {ytm:{search},sc:null})).id).toBeNull();
  });
});

describe('cross-catalog album timing', () => {
  const artists = ['Migos', 'Nicki Minaj', 'Cardi B'];
  const song = track({title:'MotorSport', artists, duration:308, explicit:true});
  const release = {...cand({title:song.title, artists, duration:304, explicit:true,
    album:'Culture II', kind:'song'}), video_type:'MUSIC_VIDEO_TYPE_ATV'};
  const resolve = (rows: Track[], target = song) =>
    findFullSong(target, {ytm:{search:async()=>rows}, sc:null});

  it('recognizes the official album cut with a four-second catalog discrepancy', async () => {
    expect(await resolve([release])).toMatchObject({id:release.platform_id,source:'match'});
    expect((await resolve([{...release,artists:[artists[0]!,artists[2]!,artists[1]!]}])).id).toBe(release.platform_id);
  });

  it('still prefers a strict duration match and excludes a failed upload', async () => {
    const exact = {...release, duration:308, platform_id:'exact000001'};
    expect((await resolve([release,exact])).id).toBe(exact.platform_id);
    const skip = await findFullSong(song, {ytm:{search:async()=>[release]},sc:null},
      {exclude:['https://www.youtube.com/watch?v='+release.platform_id]});
    expect(skip.id).toBeNull();
  });

  it('does not extend the duration tolerance to a video, edit, guest, incomplete credit or conflicting identifiers', async () => {
    const invalid = [
      {...release,video_type:'MUSIC_VIDEO_TYPE_OMV'}, {...release,video_type:''},
      {...release,kind:'video'}, {...release,album:''}, {...release,duration:303},
      {...release,title:'MotorSport (remix)'}, {...release,version:'live'},
      {...release,artists:['Migos']}, {...release,artists:['Migos','Cardi B','Other']},
      {...release,artists:['Cardi B','Nicki Minaj','Migos']}, {...release,explicit:false},
      {...release,explicit:undefined},
    ];
    expect((await resolve(invalid)).id).toBeNull();
    expect((await resolve([{...release,isrc:'USAAA1234567'}],{...song,isrc:'USBBB1234567'})).id).toBeNull();
    expect((await resolve([{...release,duration:80}],{...song,duration:84})).id).toBeNull();
  });
});

it('recognizes an exact multi-artist catalog credit without accepting a guest, edit or different recording', async () => {
  const artists = ['Migos', 'Nicki Minaj', 'Cardi B'];
  const song = track({provider:'deezer', title:'MotorSport', artists, duration:308, explicit:true});
  const hit = cand({title:'Migos, Nicki Minaj, Cardi B - MotorSport (Official Audio)', artists:['Migos'], duration:308});
  const resolve = (rows:Track[]) => findFullSong(song,{ytm:{search:async()=>rows},sc:null});
  const bad = [{...hit, duration:329}, {...hit, artists:['Other']}, {...hit, explicit:false},
    {...hit, title:hit.title.replace('Cardi B','Other')}, {...hit, title:hit.title+' (remix)'}];
  expect((await resolve(bad)).id).toBeNull();
  expect((await resolve([hit])).id).toBe(hit.platform_id);
});

it('matches an Apple feature credit against a redundant upload prefix, retaining recording checks', async () => {
  const song = track({provider:'apple', title:'TTS Castles (feat. Zukenee)', artists:['wavyrevenge'], duration:126});
  const hit = cand({title:'wavyrevenge - TTS Castles', artists:['wavyrevenge'], duration:126});
  const bad = [{...hit, duration:160}, {...hit, artists:['Other']}, {...hit, title:hit.title+' (remix)'}];
  const resolve = (rows:Track[]) => findFullSong(song,{ytm:{search:async()=>rows},sc:null});
  expect((await resolve(bad)).id).toBeNull();
  expect((await resolve([hit])).id).toBe('abcdefghijk');
});

it('matches the Apple PunkStar credit to its specific SoundCloud upload without accepting near misses', async () => {
  const song = track({ provider:'apple', platform_id:'1640611922', title:'TTS Castles (feat. Zukenee)',
    artists:['wavyrevenge'], duration:126, album:'PunkStar' });
  const hit = cand({ provider:'soundcloud', platform_id:'1326160078', artists:['wavysrevenge'],
    title:'TTS Castles (feat. Zukenee) (Jasper+Mp5)', version:'Jasper+Mp5', duration:126,
    url:'https://soundcloud.com/wavysrevenge/tts-castles' });
  const search = vi.fn(async () => []);
  const lookup = (base:Track, row:Track, exclude:string[] = []) =>
    findFullSong(base, { ytm:{search}, sc:{search:async()=>[row]} }, {exclude});
  expect(await lookup(song, hit)).toMatchObject({ source:'soundcloud', url:hit.url });
  expect(search).not.toHaveBeenCalled();
  for (const row of [{...hit, url:''}, {...hit, duration:141}, {...hit, version:'remix'},
    {...hit, title:hit.title+' (slowed)'}, {...hit, title:'TTS Castles (feat. Someone Else)'},
    {...hit, artists:['Other']}, {...hit, platform_id:'123'}]) {
    expect((await lookup(song, row)).source).toBe('none');
  }
  expect((await lookup({...song, platform_id:'123'}, hit)).source).toBe('none');
  expect((await lookup(song, hit, [hit.url!])).source).toBe('none');
});

it('gives an authorized background catalog one fresh attempt when the music deadline cancels search', async () => {
  vi.useFakeTimers();
  try {
    const stalled = { search: () => new Promise<Track[]>(() => {}) };
    const search = vi.fn(async (_q: string, _n: number, ctx?: unknown) => {
      expect((ctx as {token: {cancelled:boolean}}).token.cancelled).toBe(false);
      return [cand()];
    });
    const sources = {ytm:stalled, timeoutCatalog:{search}, sc:null};
    const hit = findFullSong(track(), sources, {ctx:{}});
    await vi.advanceTimersByTimeAsync(4500);
    expect(await hit).toMatchObject({source:'match',id:'abcdefghijk'});
    const skip = findFullSong(track(), sources, {ctx:{},exclude:['https://www.youtube.com/watch?v=abcdefghijk']});
    await vi.advanceTimersByTimeAsync(4500);
    expect(await skip).toMatchObject({source:'none',timedOut:true});
    expect(search).toHaveBeenCalledTimes(2);
    await findFullSong(track(), {...sources,ytm:{search:async()=>[]}});
    await findFullSong(track(), sources, {avoidYouTube:true});
    const press = findFullSong(track(), sources, {foreground:true});
    await vi.advanceTimersByTimeAsync(4500);
    await press;
    expect(search).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('a selected track can start on a verified video while the music query stalls', async () => {
  vi.useFakeTimers();
  try {
    const search = vi.fn(async () => [cand()]);
    const found = findFullSong(track(), {ytm:{search:()=>new Promise<Track[]>(()=>{})}, videos:{search},sc:null},{foreground:true});
    await vi.advanceTimersByTimeAsync(349);
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await found).toMatchObject({source:'video',id:'abcdefghijk'});
    await vi.advanceTimersByTimeAsync(5000);
    expect(search).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('searches a joined Apple credit by the lead artist and keeps the recording checks', async () => {
  const t = track({ provider: 'apple', title: 'Light', artists: ['BEYOND BORDERS, Hatsune Miku, slayr, XAMIYA & picco'], duration: 159 });
  const hit = cand({ title:'Light', artists:['BEYOND BORDERS'], duration:159 });
  const search = vi.fn(async (query:string) => query === 'BEYOND BORDERS Light' ?
    [{...hit, artists:['Someone Else'], platform_id:'wrongartist'}, {...hit, duration:240, platform_id:'wronglength'}, hit] : []);
  expect(await findFullSong(t, {ytm:{search},sc:null})).toMatchObject({id:'abcdefghijk'});
  expect(search).toHaveBeenCalledTimes(1);
});

it('reaches the final recording source before the preload deadline even after six stalls', async () => {
  vi.useFakeTimers();
  try {
    const stale: AbortSignal[] = [];
    const stalled = { search: (_q:string,_n:number,c:any) => {
      stale.push(c.token.signal);
      return new Promise<Track[]>(() => {});
    }};
    const find = findFullSong(track(), {ytm:stalled, videos:stalled, sc:stalled, bandcamp:stalled,
      audius:stalled, hearthis:stalled, archive:{search:async()=>[cand({provider:'archive',url:'https://archive.org/example'})]}}, {ctx:{}});
    await vi.advanceTimersByTimeAsync(18_001);
    expect(await find).toMatchObject({url:'https://archive.org/example'});
    expect(stale).toHaveLength(6);
    expect(stale.every(signal=>signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('treats rate limiting as transient so the next user play can find a match', async () => {
  expect(await findFullSong(track(), {ytm:{search:async()=>{throw new Error('HTTP 429 from test');}},sc:null})).toMatchObject({timedOut:true});
});

it('continues to an exact recording when the first catalogue hangs during discovery', async () => {
  vi.useFakeTimers();
  try {
    const match = findFullSong(track(), { ytm: { search: () => new Promise(() => {}) },
      sc: null, videos: { search: async () => [cand()] } });
    await vi.advanceTimersByTimeAsync(4501);
    expect(await match).toMatchObject({ id: 'abcdefghijk', source: 'video' });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('marks a deadline miss as transient instead of a cacheable no-match', async () => {
  vi.useFakeTimers();
  try {
    const lookup = findFullSong(track(), { ytm: { search: () => new Promise(() => {}) }, sc: null });
    await vi.advanceTimersByTimeAsync(4501);
    expect(await lookup).toEqual({ id: null, source: 'none', timedOut: true });
  } finally { vi.useRealTimers(); }
});

/** A source set whose YTM leg answers per-query, so widening is observable. */
function sources(o: {
  ytm?: Record<string, Track[]>;
  sc?: Record<string, Track[]>;
  videos?: Record<string, Track[]>;
  scPresent?: boolean;
}): { s: ChainSources; asked: { ytm: string[]; sc: string[]; videos: string[] } } {
  const asked = { ytm: [] as string[], sc: [] as string[], videos: [] as string[] };
  const s: ChainSources = {
    ytm: {
      search: async (q: string) => { asked.ytm.push(q); return o.ytm?.[q] ?? []; },
    },
    sc: o.scPresent === false ? null : {
      search: async (q: string) => { asked.sc.push(q); return o.sc?.[q] ?? []; },
    },
    videos: {
      search: async (q: string) => { asked.videos.push(q); return o.videos?.[q] ?? []; },
    },
  };
  return { s, asked };
}

/**
 * SOURCE-VIDEO-001 — YouTube Music's songs catalogue is not all of YouTube.
 *
 * Measured against the live InnerTube endpoint for the owner's four stuck songs: the songs-only
 * filter (ytmusicapi `EgWKAQIIAW…`) cannot see "ManePear's Official Theme Song" by Nombra101 at all,
 * while the videos filter returns it at exactly the right length (195s, 0s gap). Game soundtracks
 * and small-creator tracks are uploaded as videos, so a songs-only search makes them permanently
 * unavailable however often it is retried.
 */
describe('owner-verified sources', () => {
  it('downloads Plant Island from the owner-confirmed SoundCloud link, ahead of every search leg', async () => {
    const t = track({ title: 'Plant Island', artists: ['My Singing Monsters'], duration: 219, isrc: 'USHM81262832' });
    const { s, asked } = sources({ ytm: {}, sc: {} });
    const r = await findFullSong(t, s, {});
    expect(r).toMatchObject({ id: null, source: 'soundcloud', url: 'https://soundcloud.com/ghostmeow/my-singing-monsters-plant' });
    expect(asked.ytm).toEqual([]); // the confirmation wins before any provider is asked
    expect(asked.sc).toEqual([]);
  });
  it('leaves every other song to the normal strict search', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [cand()] } });
    expect(await findFullSong(track(), s, {})).toMatchObject({ source: 'match' });
    expect(asked.ytm.length).toBeGreaterThan(0);
  });
});

describe('YouTube beyond the songs catalogue', () => {
  it('finds a song that only exists as a YouTube video', async () => {
    const t = track({ title: "ManePear's Official Theme Song", artists: ['Nombra101'], duration: 195 });
    const { s, asked } = sources({
      ytm: {},
      videos: { "Nombra101 ManePear's Official Theme Song": [cand({ platform_id: 'videoidvid1', title: "ManePear's Official Theme Song", artists: ['Nombra101'], duration: 195 })] },
    });
    const r = await findFullSong(t, s, {});
    expect(r).toMatchObject({ id: 'videoidvid1', source: 'video' });
    expect(asked.ytm.length).toBeGreaterThan(0); // the songs catalogue is still asked first
    expect(asked.videos.length).toBeGreaterThan(0);
  });

  it('prefers the songs catalogue and never asks for videos when a song matches', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [cand()] }, videos: {} });
    const r = await findFullSong(track(), s, {});
    expect(r.source).toBe('match');
    expect(asked.videos).toEqual([]);
  });

  it('refuses a user upload that is not the same recording', async () => {
    // Real results for "Plant Island": slowed and fan-made re-uploads at the wrong length.
    const t = track({ title: 'Plant Island', artists: ['My Singing Monsters'], duration: 219 });
    const { s } = sources({
      ytm: {},
      videos: { 'My Singing Monsters Plant Island': [
        cand({ platform_id: 'slowedslowe', title: 'My Singing Monsters - Plant Island [ slowed + reverbed ]', artists: ['ela'], duration: 199 }),
        cand({ platform_id: 'fanmadefanm', title: 'Plant Island COLOSSOUL ( fanmade ) - My Singing Monsters', artists: ['Ewubbz'], duration: 250 }),
      ] },
    });
    const r = await findFullSong(t, s, {});
    expect(r.id).not.toBe('slowedslowe');
    expect(r.id).not.toBe('fanmadefanm');
  });

  it('will not offer a user upload as a near miss, only as a confident match', async () => {
    // Same artist, same title, 5s out: `matchRecordings` calls this *uncertain*. For the songs
    // catalogue that is good enough to offer as `close`; for an unverified re-upload it is not.
    const { s } = sources({
      ytm: {},
      videos: { 'Kevin MacLeod Wallpaper': [cand({ platform_id: 'uncertainup', duration: 185 })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'none' });
  });

  it('skips an excluded video link', async () => {
    const { s } = sources({
      ytm: {},
      videos: { 'Kevin MacLeod Wallpaper': [cand({ platform_id: 'deadvideoid' })] },
    });
    const r = await findFullSong(track(), s, { exclude: ['https://music.youtube.com/watch?v=deadvideoid'] });
    expect(r.id).not.toBe('deadvideoid');
  });

  it('works unchanged when the shell has no videos leg', async () => {
    const { s } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [cand()] } });
    delete (s as { videos?: unknown }).videos;
    expect(await findFullSong(track(), s, {})).toMatchObject({ source: 'match' });
  });
});

describe('search variants', () => {
  it('asks the plain artist-and-title question first, then widens', () => {
    const v = searchVariants(track({ title: 'Wallpaper (feat. Someone)', artists: ['Kevin MacLeod', 'Someone'] }));
    expect(v[0]).toBe('Kevin MacLeod Wallpaper (feat. Someone)');
    expect(v).toContain('Kevin MacLeod Wallpaper'); // the feature credit dropped
    expect(v).toContain('Wallpaper (feat. Someone)'); // title alone, for a mis-credited upload
    expect(new Set(v).size).toBe(v.length); // never asks the same question twice
  });

  it('still produces a question for a song with no artist', () => {
    expect(searchVariants(track({ artists: [] }))[0]).toBe('Wallpaper');
    expect(searchVariants(track({ artists: [] })).length).toBeGreaterThan(0);
  });
});

describe('the source chain', () => {
  it('provider-wide age failover never tries another YouTube mirror and still rejects wrong uploads', async () => {
    const asked = { ytm: 0, videos: 0, sc: 0, bandcamp: 0 };
    const s: ChainSources = {
      ytm: { search: async () => { asked.ytm++; return [cand({ platform_id: 'cached00001' })]; } },
      videos: { search: async () => { asked.videos++; return [cand({ platform_id: 'mirror00001' })]; } },
      sc: { search: async () => { asked.sc++; return [cand({ provider: 'soundcloud', url: 'https://soundcloud.com/artist/short', duration: 30 })]; } },
      bandcamp: { search: async () => { asked.bandcamp++; return [cand({ provider: 'bandcamp', url: 'https://kevinmacleod.bandcamp.com/track/wallpaper', duration: 30 })]; } },
    };
    const r = await findFullSong(track(), s, { avoidYouTube: true, exclude: ['https://music.youtube.com/watch?v=dead1234567'] });
    expect(asked.ytm).toBe(0); expect(asked.videos).toBe(0);
    expect(asked.sc).toBeGreaterThan(0); expect(asked.bandcamp).toBeGreaterThan(0);
    expect(r).toMatchObject({ id: null, source: 'none' });
  });

  it('uses an exact YouTube Music match and does not touch another source', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [cand()] } });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: 'abcdefghijk', source: 'match' });
    expect(asked.ytm).toEqual(['Kevin MacLeod Wallpaper']); // stopped at the first answer
    expect(asked.sc).toEqual([]); // no need to go further
  });

  it('finds the song on a widened query when the first question missed it', async () => {
    // The real case: the title carries a feature credit the upload does not.
    const t = track({ title: 'Wallpaper (feat. Someone)' });
    const { s, asked } = sources({
      ytm: { 'Kevin MacLeod Wallpaper': [cand({ title: 'Wallpaper (feat. Someone)' })] },
    });
    const r = await findFullSong(t, s, {});
    expect(r).toMatchObject({ id: 'abcdefghijk', source: 'match' });
    expect(asked.ytm.length).toBeGreaterThan(1); // it kept asking
    expect(asked.sc).toEqual([]);
  });

  it('falls back to SoundCloud, which both shells can download, when YouTube Music has nothing', async () => {
    const { s, asked } = sources({
      ytm: {},
      sc: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'soundcloud', platform_id: '99', url: 'https://soundcloud.com/kmacleod/wallpaper' })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r.source).toBe('soundcloud');
    expect(r.url).toBe('https://soundcloud.com/kmacleod/wallpaper');
    expect(asked.ytm.length).toBeGreaterThan(1); // exhausted YouTube Music first
    expect(asked.sc.length).toBeGreaterThan(0);
  });

  it('refuses a near miss rather than counting a different-duration upload as the full recording', async () => {
    // A title and artist alone cannot certify that a 184s upload is the target 180s recording.
    const { s } = sources({
      ytm: {
        'Kevin MacLeod Wallpaper': [cand({ platform_id: 'farfarfarfa', duration: 187 })],
        'Wallpaper': [cand({ platform_id: 'closeclosec', duration: 184 })],
      },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'none' });
    expect(r.url).toBeUndefined();
  });

  it('never returns a candidate the matcher called a different recording', async () => {
    const { s } = sources({
      ytm: { 'Kevin MacLeod Wallpaper': [cand({ platform_id: 'wrongwrongw', artists: ['Somebody Else'], duration: 300 })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'none' });
    expect(r.url).toBeUndefined();
  });

  it('reports no source without throwing when SoundCloud is unavailable', async () => {
    const { s, asked } = sources({ ytm: {}, scPresent: false });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'none' });
    expect(asked.sc).toEqual([]);
  });

  it('survives a source that throws and still tries the next one', async () => {
    const asked: string[] = [];
    const s: ChainSources = {
      ytm: { search: async () => { throw new Error('YouTube Music did not answer'); } },
      sc: { search: async (q: string) => { asked.push(q); return [cand({ provider: 'soundcloud', url: 'https://soundcloud.com/a/b' })]; } },
    };
    const r = await findFullSong(track(), s, {});
    expect(r.source).toBe('soundcloud'); // one dead provider is not the end of the search
    expect(asked.length).toBeGreaterThan(0);
  });

  // SC-NOLINK-001: DHU 2026-11-15. Sade's official SoundCloud uploads are preview-only (SNIP), so
  // SC-SNIP-001 blanks their links. The chain still accepted them and handed back a bare SoundCloud
  // id nothing can download: eight car songs (Smooth Operator, Paradise...) waited forever.
  it('skips a SoundCloud match with no downloadable link and keeps looking', async () => {
    const { s } = sources({
      ytm: {},
      sc: { 'Kevin MacLeod Wallpaper': [
        cand({ provider: 'soundcloud', platform_id: '253562905', url: '' }),
        cand({ provider: 'soundcloud', platform_id: '77', url: 'https://soundcloud.com/kmacleod/wallpaper-full' }),
      ] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ source: 'soundcloud', url: 'https://soundcloud.com/kmacleod/wallpaper-full' });
  });

  it('reports no source rather than a bare SoundCloud id when every SoundCloud match is preview-only', async () => {
    const { s } = sources({
      ytm: {},
      sc: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'soundcloud', platform_id: '253562905', url: '' })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'none' });
  });

  it('stops asking once the budget of questions is spent', async () => {
    const { s, asked } = sources({ ytm: {}, sc: {} });
    await findFullSong(track({ title: 'A (feat. B) [Remix]', artists: ['X', 'Y'] }), s, { maxQueries: 2 });
    expect(asked.ytm.length).toBeLessThanOrEqual(2);
  });
});

describe('a source that already failed', () => {
  it('skips a link the caller says will not download and offers the next best', async () => {
    const { s } = sources({
      ytm: {
        'Kevin MacLeod Wallpaper': [
          cand({ platform_id: 'deaddeaddea' }), // exact, but this link keeps failing
          cand({ platform_id: 'aliveNowOk1' }), // equally exact
        ],
      },
    });
    const r = await findFullSong(track(), s, { exclude: ['https://music.youtube.com/watch?v=deaddeaddea'] });
    expect(r.id).toBe('aliveNowOk1');
  });

  it('skips an excluded SoundCloud link too', async () => {
    const { s } = sources({
      ytm: {},
      sc: {
        'Kevin MacLeod Wallpaper': [
          cand({ provider: 'soundcloud', url: 'https://soundcloud.com/a/dead' }),
          cand({ provider: 'soundcloud', url: 'https://soundcloud.com/a/good' }),
        ],
      },
    });
    const r = await findFullSong(track(), s, { exclude: ['https://soundcloud.com/a/dead'] });
    expect(r.url).toBe('https://soundcloud.com/a/good');
  });

  it('will not fall back to an excluded near miss either', async () => {
    const { s } = sources({
      ytm: { 'Kevin MacLeod Wallpaper': [cand({ platform_id: 'nearmissnea', duration: 185 })] },
    });
    const r = await findFullSong(track(), s, { exclude: ['https://music.youtube.com/watch?v=nearmissnea'] });
    expect(r).toMatchObject({ id: null, source: 'none' }); // honest: nothing left to try
  });
});

/**
 * SOURCE-MORE-001 — two more sources that hand over whole songs.
 *
 * Bandcamp (artist-uploaded, `is_streamable` tracks) and Audius (keyless public API) both answer
 * with a real track length and both are downloadable in full by yt-dlp, verified live on
 * 2026-11-05. They are asked after YouTube and SoundCloud, so they only cost requests for the songs
 * nothing else had, and they are held to the same strict bar as a user video upload: a confident
 * match or nothing. No "close enough" substitute comes from either.
 */
describe('licensed HearThis leg', () => {
  const url = 'https://hearthis.at/kmacleod/wallpaper/';
  const candidate = (title = 'Wallpaper', duration = 180) => cand({ provider: 'hearthis', title, duration, url });
  const chain = (track: Track): ChainSources => ({
    ytm: { search: async () => [] }, sc: null,
    hearthis: { search: async () => [track] },
  });
  it('offers an exact creator-downloadable CC recording by its track page', async () => {
    expect(await findFullSong(track(), chain(candidate()), {})).toMatchObject({ id: null, source: 'hearthis', url });
  });
  it('rejects another rendition and an already failed link', async () => {
    expect(await findFullSong(track(), chain(candidate('Wallpaper (Remix)')), {})).toMatchObject({ source: 'none' });
    expect(await findFullSong(track(), chain(candidate()), { exclude: [url] })).toMatchObject({ source: 'none' });
  });
  it('bounds an unavailable HearThis search to two distinct queries', async () => {
    let calls = 0;
    const s: ChainSources = { ytm: { search: async () => [] }, sc: null,
      hearthis: { search: async () => { calls++; return []; } } };
    expect(await findFullSong(track(), s, {})).toMatchObject({ source: 'none' });
    expect(calls).toBeLessThanOrEqual(2);
  });
});

describe('licensed Internet Archive leg', () => {
  const url = 'https://archive.org/download/wallpaper-by-kevin-macleod/wallpaper-by-kevin-macleod.mp3';
  const archive = (title = 'Wallpaper', duration = 180) => cand({ provider: 'archive', title, duration, url });
  const chain = (candidate: Track): ChainSources => ({
    ytm: { search: async () => [] }, sc: null,
    archive: { search: async () => [candidate] },
  });
  it('offers the exact recording by its direct audio URL', async () => {
    expect(await findFullSong(track(), chain(archive()), {})).toMatchObject({ id: null, source: 'archive', url });
  });
  it('does not offer a different rendition or an excluded URL', async () => {
    expect(await findFullSong(track(), chain(archive('Wallpaper (Remix)')), {})).toMatchObject({ source: 'none' });
    expect(await findFullSong(track(), chain(archive('Wallpaper', 195)), {})).toMatchObject({ source: 'none' });
    expect(await findFullSong(track(), chain(archive()), { exclude: [url] })).toMatchObject({ source: 'none' });
  });
});

describe('Bandcamp and Audius legs', () => {
  const chain = (o: { bandcamp?: Record<string, Track[]>; audius?: Record<string, Track[]> }) => {
    const asked = { bandcamp: [] as string[], audius: [] as string[] };
    const s: ChainSources = {
      ytm: { search: async () => [] },
      sc: { search: async () => [] },
      videos: { search: async () => [] },
      bandcamp: { search: async (q: string) => { asked.bandcamp.push(q); return o.bandcamp?.[q] ?? []; } },
      audius: { search: async (q: string) => { asked.audius.push(q); return o.audius?.[q] ?? []; } },
    };
    return { s, asked };
  };

  it('downloads from Bandcamp by link when nothing else has the song', async () => {
    const { s, asked } = chain({
      bandcamp: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'bandcamp', platform_id: '2133171372', url: 'https://kmacleod.bandcamp.com/track/wallpaper' })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'bandcamp', url: 'https://kmacleod.bandcamp.com/track/wallpaper' });
    expect(asked.bandcamp.length).toBeGreaterThan(0);
    expect(asked.audius).toEqual([]); // stopped as soon as something was downloadable
  });

  it('downloads from Audius by link when Bandcamp has nothing either', async () => {
    const { s, asked } = chain({
      audius: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'audius', platform_id: '95wro', url: 'https://audius.co/kmacleod/wallpaper' })] },
    });
    const r = await findFullSong(track(), s, {});
    expect(r).toMatchObject({ id: null, source: 'audius', url: 'https://audius.co/kmacleod/wallpaper' });
    expect(asked.bandcamp.length).toBeGreaterThan(0); // Bandcamp was asked first
    expect(asked.audius.length).toBeGreaterThan(0);
  });

  it('never substitutes a different version from either source, even with nothing else left', async () => {
    const { s } = chain({
      bandcamp: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'bandcamp', platform_id: '1', url: 'https://x.bandcamp.com/track/a', duration: 185 })] },
      audius: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'audius', platform_id: '2', url: 'https://audius.co/x/b', title: 'Wallpaper (Remix)' })] },
    });
    expect(await findFullSong(track(), s, {})).toMatchObject({ id: null, source: 'none' });
  });

  it('skips a Bandcamp or Audius link that already failed to download', async () => {
    const { s } = chain({
      bandcamp: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'bandcamp', platform_id: '1', url: 'https://x.bandcamp.com/track/dead' })] },
      audius: { 'Kevin MacLeod Wallpaper': [cand({ provider: 'audius', platform_id: '2', url: 'https://audius.co/x/dead' })] },
    });
    const r = await findFullSong(track(), s, { exclude: ['https://x.bandcamp.com/track/dead', 'https://audius.co/x/dead'] });
    expect(r).toMatchObject({ id: null, source: 'none' });
  });

  it('works unchanged on a shell that has neither leg, and survives one that throws', async () => {
    const plain: ChainSources = { ytm: { search: async () => [cand()] }, sc: null };
    expect(await findFullSong(track(), plain, {})).toMatchObject({ source: 'match' });
    const throwing: ChainSources = {
      ytm: { search: async () => [] },
      sc: null,
      bandcamp: { search: async () => { throw new Error('Bandcamp changed its site'); } },
      audius: { search: async () => [cand({ provider: 'audius', platform_id: '95wro', url: 'https://audius.co/a/b' })] },
    };
    expect(await findFullSong(track(), throwing, {})).toMatchObject({ source: 'audius' });
  });
});

/**
 * PREVIEW-FALLBACK-001 — when no platform holds the full recording, hand back the public preview
 * clip rather than silence. The clip is never a full song and never replaces one.
 */
describe('preview fallback when no full recording exists', () => {
  const apple = (o: Partial<Track> = {}): Track => ({
    key: 'a', provider: 'apple', platform_id: '4133529121', title: 'Wallpaper', artists: ['Kevin MacLeod'],
    duration: 180, preview: 'https://audio-ssl.itunes.apple.com/p.m4a', ...o,
  } as Track);
  const bare: ChainSources = { ytm: { search: async () => [] }, sc: null };

  it('returns the same recipe when every full-song leg misses', async () => {
    const s: ChainSources = { ...bare, apple: { search: async () => [apple()] } };
    expect(await findFullSong(track(), s, {})).toEqual({
      id: null, source: 'none', preview: { url: 'https://audio-ssl.itunes.apple.com/p.m4a', provider: 'apple' },
    });
  });

  it('never offers a near-miss recording as a preview, and falls through to Deezer', async () => {
    const wrong = apple({ duration: 400 });
    const dz: Track = { key: 'z', provider: 'deezer', platform_id: '9', title: 'Wallpaper', artists: ['Kevin MacLeod'], duration: 180, preview: 'https://cdns-preview-1.dzcdn.net/p.mp3' } as Track;
    const s: ChainSources = { ...bare, apple: { search: async () => [wrong] }, deezer: { search: async () => [dz] } };
    expect(await findFullSong(track(), s, {})).toMatchObject({ source: 'none', preview: { provider: 'deezer' } });
  });

  it('still reports plain silence when there is no preview anywhere', async () => {
    expect(await findFullSong(track(), bare, {})).toEqual({ id: null, source: 'none' });
  });

  it('never lets a preview outrank a real full recording', async () => {
    const s: ChainSources = { ytm: { search: async () => [cand()] }, sc: null, apple: { search: async () => [apple()] } };
    expect(await findFullSong(track(), s, {})).toMatchObject({ source: 'match' });
  });
});

/**
 * EXPLICIT-PREFER-001 (owner, 2026-12-05): "a check box to prefer explicit version of song ... so the user can get
 * explicit version of songs if an explicit version of the song exist when enabled, its okay to fallback to non
 * explicit but only when an explict doesnt exist".
 */
/** Catalogues without a rating report null (Deezer `explicit_lyrics ?? null`); the page type only says boolean. */
const UNKNOWN = null as unknown as boolean;
describe('prefer the explicit version', () => {
  const clean = cand({ platform_id: 'cleanclean1', explicit: false });
  const dirty = cand({ platform_id: 'dirtydirty1', explicit: true });

  it('reads explicitness from the catalogue flag, else from the title', () => {
    expect(explicitness(cand({ explicit: true }))).toBe(true);
    expect(explicitness(cand({ explicit: false, title: 'Wallpaper (Explicit)' }))).toBe(false);
    expect(explicitness(cand({ explicit: UNKNOWN, title: 'Wallpaper (Explicit)' }))).toBe(true);
    expect(explicitness(cand({ explicit: UNKNOWN, title: 'Wallpaper [Dirty]' }))).toBe(true);
    expect(explicitness(cand({ explicit: UNKNOWN, title: 'Wallpaper (Uncensored)' }))).toBe(true);
    expect(explicitness(cand({ explicit: UNKNOWN, title: 'Wallpaper (Clean Version)' }))).toBe(false);
    expect(explicitness(cand({ explicit: UNKNOWN, title: 'Wallpaper (Censored)' }))).toBe(false);
    expect(explicitness(cand({ explicit: undefined, title: 'Wallpaper' }))).toBe(null);
  });

  it('off: the first matching recording wins, clean or not (unchanged)', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean, dirty] } });
    expect(await findFullSong(track(), s)).toEqual({ id: 'cleanclean1', source: 'match' });
    expect(asked.ytm).toHaveLength(1);
  });

  it('on: the explicit recording wins over a clean one listed first', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean, dirty] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'dirtydirty1', source: 'match' });
    expect(asked.ytm).toContain('Kevin MacLeod Wallpaper');
  });

  it('on: only clean found, so it asks once more for the explicit version and takes it', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean], 'Kevin MacLeod Wallpaper explicit': [clean, dirty] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'dirtydirty1', source: 'match' });
    expect([...asked.ytm].sort()).toEqual(['Kevin MacLeod Wallpaper', 'Kevin MacLeod Wallpaper explicit']);
  });

  it('on: an explicit official video counts when the songs catalogue only has the clean one', async () => {
    const video = cand({ platform_id: 'videovideo1', title: 'Wallpaper (Explicit)', explicit: UNKNOWN });
    const { s } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean] }, videos: { 'Kevin MacLeod Wallpaper explicit': [video] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'videovideo1', source: 'video' });
  });

  it('on: falls back to the clean recording only when no explicit one exists, within two extra questions', async () => {
    const { s, asked } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'cleanclean1', source: 'match' });
    expect([...asked.ytm].sort()).toEqual(['Kevin MacLeod Wallpaper', 'Kevin MacLeod Wallpaper explicit']);
    expect(asked.videos).toEqual(['Kevin MacLeod Wallpaper explicit']);
  });

  it('on: an explicit-titled upload of a different recording still never counts', async () => {
    const wrong = cand({ platform_id: 'wrongwrong1', title: 'Wallpaper (Explicit) slowed + reverb', explicit: true });
    const { s } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean], 'Kevin MacLeod Wallpaper explicit': [wrong] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'cleanclean1', source: 'match' });
  });

  it('on: an unknown-rating recording is preferred over a known clean one', async () => {
    const unknown = cand({ platform_id: 'unknownunk1', explicit: UNKNOWN });
    const { s } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean, unknown] } });
    expect(await findFullSong(track(), s, { preferExplicit: true })).toEqual({ id: 'unknownunk1', source: 'match' });
  });

  it('on: a known-clean pick of its own (the song row) is replaced only by a real explicit match', async () => {
    const { s } = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean, dirty] } });
    expect(await findFullSong(track(), s, { preferExplicit: true, explicitOnly: true })).toEqual({ id: 'dirtydirty1', source: 'match' });
    const none = sources({ ytm: { 'Kevin MacLeod Wallpaper': [clean] } });
    expect(await findFullSong(track(), none.s, { preferExplicit: true, explicitOnly: true })).toEqual({ id: null, source: 'none' });
    expect(none.asked.sc).toEqual([]);
  });

  it('on: costs no extra wait — the explicit question runs alongside the plain one', async () => {
    const slow = (rows: Record<string, Track[]>) => ({ search: async (q: string) => { await new Promise((r) => setTimeout(r, 60)); return rows[q] ?? []; } });
    const make = (): ChainSources => ({
      ytm: slow({ 'Kevin MacLeod Wallpaper': [clean], 'Kevin MacLeod Wallpaper explicit': [dirty] }), sc: null, videos: slow({}),
    });
    const t0 = performance.now(); await findFullSong(track(), make()); const off = performance.now() - t0;
    const t1 = performance.now(); const r = await findFullSong(track(), make(), { preferExplicit: true }); const on = performance.now() - t1;
    expect(r).toEqual({ id: 'dirtydirty1', source: 'match' });
    expect(on).toBeLessThan(off + 40); // one 60 ms round trip, not two
    const t2 = performance.now(); await findFullSong(track(), make(), { preferExplicit: true, explicitOnly: true }); const own = performance.now() - t2;
    expect(own).toBeLessThan(off + 40);
  });
});

it('matches Spotify via SoundCloud before requesting YouTube and rejects an alternate edit and a clip', async()=>{
  const url='https://soundcloud.com/fixture/track';
  const full=cand({provider:'soundcloud',url});
  const search=vi.fn(async()=>[cand()]);
  const sc={search:vi.fn(async()=>[{...full,duration:30,url:''},{...full,title:'Wallpaper (Remix)',url:url+'-edit'},full])};
  expect(await findFullSong(track({provider:'spotify'}),{ytm:{search},sc})).toMatchObject({source:'soundcloud',url});
  expect(search).not.toHaveBeenCalled();
  expect(sc.search).toHaveBeenCalledOnce();
  expect(await findFullSong(track({provider:'spotify'}),{ytm:{search},sc},{exclude:[url]})).toMatchObject({source:'match'});
  expect(search).toHaveBeenCalledOnce();
});

it('preserves explicit-only matching when a Spotify alternative is clean', async()=>{
  const sc={search:async()=>[cand({provider:'soundcloud',explicit:false,url:'https://soundcloud.com/fixture/clean'})]};
  expect(await findFullSong(track({provider:'spotify'}),{ytm:{search:async()=>[]},sc},
    {preferExplicit:true,explicitOnly:true})).toMatchObject({source:'none'});
});

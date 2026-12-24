/**
 * UNOFFICIAL-YT-001 (owner, 2026-12-06): "for unreleased music, leaks, remixes, mashups, and collabs can we search
 * youtube.com instead of youtube music, most of blaccmass songs are on youtube.com not youtube music and 1629 playboi
 * carti and uzi are on youtube.com not youtube music".
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { YouTubeMusic, parseYouTubeSearch } from './ytmusic';
import { isUnofficialCandidate, UNOFFICIAL_PER_QUERY } from './unofficial';
import { Job, Pipeline } from './pipeline';
import { Cancelled } from './net';

// The shape youtube.com's web client answers a search with (trimmed to what is read), as seen on 2026-12-06.
const video = (videoId: string, title: string, owner: string, length = '3:21', uc = 'UCiZGB920hGNlaG6NxayQFNg') => ({
  videoRenderer: {
    videoId, title: { runs: [{ text: title }] }, lengthText: { simpleText: length },
    ownerText: { runs: [{ text: owner, navigationEndpoint: { browseEndpoint: { browseId: uc } } }] },
    thumbnail: { thumbnails: [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }] },
  },
});
const page = {
  contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [
    { itemSectionRenderer: { contents: [
      { adSlotRenderer: {} },
      video('aaaaaaaaaa1', 'Lil Uzi Vert - 1629 ft Playboi Carti', 'Lil uzi Unreleased'),
      { shelfRenderer: { content: { verticalListRenderer: { items: [video('aaaaaaaaaa2', 'blaccmass - Obama Walk [Bossman Dlow x Jill Scott]', 'MoneyUnderseas', '2:58')] } } } },
      video('aaaaaaaaaa1', 'the same video again', 'dup'),
      video('aaaaaaaaaa3', 'LIVE now', 'Someone', 'LIVE'),
    ] } },
    { continuationItemRenderer: {} },
  ] } } } },
};

describe('youtube.com search (UNOFFICIAL-YT-001)', () => {
  it('reads every video on the page once, the channel as its artist, the length in seconds', () => {
    const rows = parseYouTubeSearch(page as never);
    expect(rows.map((r) => r.videoId)).toEqual(['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3']);
    expect(rows[0]).toMatchObject({ title: 'Lil Uzi Vert - 1629 ft Playboi Carti', artists: [{ name: 'Lil uzi Unreleased', id: 'UCiZGB920hGNlaG6NxayQFNg' }], duration_seconds: 201 });
    expect(rows[1]!.duration_seconds).toBe(178);
    expect(rows[2]!.duration_seconds).toBeNull();
  });

  it('asks www.youtube.com with the web client and the videos-only filter, and answers songs with youtube.com links', async () => {
    const getJson = vi.fn(async () => page);
    const ytm = new YouTubeMusic({ getJson } as never);
    const rows = await ytm.searchYouTube('blaccmass mashup', 2, {});
    expect(getJson).toHaveBeenCalledTimes(1);
    const [url, o] = getJson.mock.calls[0] as unknown as [string, { body: string; headers: Record<string, string> }];
    expect(url).toBe('https://www.youtube.com/youtubei/v1/search?prettyPrint=false');
    expect(o.headers['origin']).toBe('https://www.youtube.com');
    const body = JSON.parse(o.body);
    expect(body).toMatchObject({ query: 'blaccmass mashup', params: 'EgIQAQ%3D%3D', context: { client: { clientName: 'WEB' } } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ provider: 'ytmusic', kind: 'song', title: 'Lil Uzi Vert - 1629 ft Playboi Carti', artists: ['Lil uzi Unreleased'], url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1' });
    // The same id as a YouTube Music song's, so the shells download and play it the same way.
    expect(rows[0]!.platform_id).toBe('aaaaaaaaaa1');
  });

  it('routes both variant searches through the provider policy while preserving channel and full-song fallbacks', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/engine/pipeline.ts'), 'utf8');
    const block = src.slice(src.indexOf('if (opts.includeUnofficial)'), src.indexOf("add('ytmusic-mashup-channel'"));
    expect(block.match(/this\.searchVariants\(job, (?:q|ask\.query), c\)/g)).toHaveLength(2);
    expect(block).not.toMatch(/this\.ytm\.searchVideos\(/);
    expect(src).toMatch(/this\.ytm\.channelUploads\(ch\.id, c\)/);
    const api = readFileSync(resolve(process.cwd(), 'src/engine/local-api.ts'), 'utf8');
    expect(api.match(/this\.ytm\.searchVideos\(/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('routes native variants to YouTube and bounds public metadata supplements on catalog-only clients', async () => {
    const tracks = [{platform_id:'aaaaaaaaaa1',title:'Catalog version'}];
    const searchYouTube = vi.fn().mockResolvedValue(tracks);
    const search = vi.fn().mockResolvedValue([tracks[0]]);
    const valid = {id:'aaaaaaaaaa2',title:'Example remix',channelId:'UCiZGB920hGNlaG6NxayQFNg',
      channelTitle:'Artist',publishedAt:'2025-02-01',duration:210,thumbnail:''};
    const supplement = vi.fn().mockResolvedValue([valid,{...valid,id:'aaaaaaaaaa1'},
      {...valid,id:'invalid'},{...valid,id:'aaaaaaaaaa3',duration:0}]);
    const pipeline = (catalogOnly:boolean) => new Pipeline(null!,null!,null!,{searchYouTube,search} as unknown as YouTubeMusic,
      null!,null!,null,null,catalogOnly,supplement);
    const job = new Job('variants'), context = {} as Parameters<Pipeline['searchVariants']>[2];
    const query = 'Example remix';
    expect(await pipeline(false).searchVariants(job,query,context)).toEqual(tracks);
    expect(searchYouTube).toHaveBeenCalledExactlyOnceWith(query,UNOFFICIAL_PER_QUERY,context);
    expect(search).not.toHaveBeenCalled();
    expect(supplement).not.toHaveBeenCalled();
    const catalog = pipeline(true);
    const ids = async (q:string) => (await catalog.searchVariants(job,q,context)).map(track=>track.platform_id);
    expect(await ids('Example acoustic')).toEqual(['aaaaaaaaaa1']);
    expect(supplement).not.toHaveBeenCalled();
    expect(await ids(query)).toEqual(['aaaaaaaaaa1','aaaaaaaaaa2']);
    expect(await ids(query)).toEqual(['aaaaaaaaaa1','aaaaaaaaaa2']);
    expect(search).toHaveBeenCalledWith(query,UNOFFICIAL_PER_QUERY,context);
    expect(supplement).toHaveBeenCalledExactlyOnceWith(query,UNOFFICIAL_PER_QUERY);
    for (let i=1;i<=3;i++) await ids('Example '+i+' mashup');
    expect(await ids('Over budget remix')).toEqual(['aaaaaaaaaa1']);
    expect(supplement).toHaveBeenCalledTimes(4);
    expect(searchYouTube).toHaveBeenCalledOnce();
    job.token.cancel();
    await expect(ids(query)).rejects.toBeInstanceOf(Cancelled);
    expect(search).toHaveBeenCalledTimes(7);
  });
});

describe('an official upload of a starting song is that song, not an unofficial find (UNOFFICIAL-YT-001)', () => {
  const seeds = [{ title: 'Just Wanna Rock', artists: ['Lil Uzi Vert'], version: null }];
  const up = (title: string, artist = 'LIL UZI VERT') => ({ title, artists: [artist], version: null, duration: 145 });
  it('drops the official video and audio from the artist’s own channel', () => {
    expect(isUnofficialCandidate(up('Lil Uzi Vert - Just Wanna Rock [Official Music Video]'), seeds)).toBe(false);
    expect(isUnofficialCandidate(up('Lil Uzi Vert - Just Wanna Rock (Official Audio)'), seeds)).toBe(false);
    expect(isUnofficialCandidate(up('Lil Uzi Vert - Just Wanna Rock (Official Visualizer)'), seeds)).toBe(false);
  });
  it('keeps an official-looking title that still carries a marker, and every plain remix or mashup', () => {
    expect(isUnofficialCandidate(up('Lil Uzi Vert - Just Wanna Rock (Official Remix) ft. Someone', 'DJ Someone'), seeds)).toBe(true);
    expect(isUnofficialCandidate(up('Lil Uzi Vert - Just Wanna Rock (Jersey Club Remix)', 'DJ Someone'), seeds)).toBe(true);
    expect(isUnofficialCandidate(up('Just Wanna Rock x Sky (mashup)', 'blaccmass'), seeds)).toBe(true);
  });
});


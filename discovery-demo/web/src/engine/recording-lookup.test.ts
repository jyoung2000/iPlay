import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Track } from '../api';

const search = vi.fn(), hub = vi.fn();
vi.mock('../api', () => ({ api:{ search } }));
vi.mock('./downloads', () => ({ hubRequest:hub }));

const song: Track = { id:'dz:1', key:'dz:1', provider:'deezer', platform_id:'1',
  title:'Downstream', artist:'River', duration:149 };
const target = { ...song, title:'#FreePretti', artist:'prettifun' };
const video = { id:'abcdefghijk', channelId:'UC' + 'a'.repeat(22), channelTitle:'River - Topic',
  title:'River - Downstream (Official Audio)', duration:149 };
let lookup: typeof import('./recording-lookup').lookupRecording;
const shell = { docker:true, hubMode:'guest' };

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal('window', { AirwaveNative:shell });
  shell.hubMode = 'guest';
  shell.docker = true;
  search.mockReset().mockResolvedValue({results:[]});
  hub.mockReset().mockResolvedValue({items:[]});
  lookup = (await import('./recording-lookup')).lookupRecording;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('checks both catalogs even for a known ID and rejects a different upload', async () => {
  search.mockResolvedValue({results:[{ ...target, provider:'ytmusic', platform_id:'abcdefghijk' }]});
  const result = await lookup(target);
  expect(search).toHaveBeenCalledWith('prettifun #FreePretti', expect.any(AbortSignal), ['ytmusic']);
  expect(hub).toHaveBeenCalledWith('youtube-public', {query:'prettifun #FreePretti',limit:8});
  expect(result).toEqual({ matched:false, music:'https://music.youtube.com/watch?v=dH7sgGK9gdM',
    youtube:'https://www.youtube.com/watch?v=dH7sgGK9gdM' });
  hub.mockResolvedValue({items:[{ ...video, id:'dH7sgGK9gdM', title:target.title, channelTitle:'prettifun' }]});
  shell.hubMode = 'web';
  expect(await lookup(target)).toEqual({ ...result, matched:true, preferYouTube:true });
});

it('uses verified public metadata when Music times out, and never returns a supplied URL', async () => {
  search.mockReturnValue(new Promise(() => {}));
  hub.mockResolvedValue({items:[{ ...video, url:'https://invalid.example/file' }]});
  expect(await lookup(song)).toEqual({ matched:true, preferYouTube:true, music:'https://music.youtube.com/watch?v=abcdefghijk',
    youtube:'https://www.youtube.com/watch?v=abcdefghijk' });
  expect(search.mock.calls[0]![1].aborted).toBe(true);
});

it('prefers the public YouTube result on a Music refusal and never treats a blocked lookup as a match', async () => {
  search.mockResolvedValue({results:[],sources:{ytmusic:{state:'failed',detail:'Error: HTTP 403 from music.youtube.com'}}});
  hub.mockResolvedValueOnce({items:[{ ...video, id:'dH7sgGK9gdM', title:target.title, channelTitle:'prettifun' }]});
  expect(await lookup(target)).toEqual({ matched:true, preferYouTube:true, music:'https://music.youtube.com/watch?v=dH7sgGK9gdM',
    youtube:'https://www.youtube.com/watch?v=dH7sgGK9gdM' });
  expect(await lookup(song)).toMatchObject({ matched:false, preferYouTube:true });
  search.mockRejectedValueOnce(Error('HTTP 403'));
  expect(await lookup({ ...song, title:'Alternate' })).toMatchObject({ matched:false, preferYouTube:true });
});

it('backs off Docker Music searches for one minute after a denial without retrying or forwarding a playable source', async () => {
  const { YouTubeMusic } = await import('./ytmusic');
  const { Http } = await import('./net');
  const request = vi.fn().mockResolvedValueOnce({status:403,headers:{},body:new Uint8Array()})
    .mockResolvedValue({status:200,headers:{},body:new TextEncoder().encode('{}')});
  const http = new Http({request, delay:async () => {}});
  const client = new YouTubeMusic(http, undefined, true);
  const probe = new YouTubeMusic(http, undefined, true);
  await expect(client.search('denied')).rejects.toThrow(/HTTP 403/);
  expect(request).toHaveBeenCalledOnce();
  await expect(probe.search('another')).rejects.toThrow(/HTTP 403/);
  await vi.advanceTimersByTimeAsync(59_999);
  await expect(client.searchVideos('third')).rejects.toThrow(/HTTP 403/);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(await client.search('recovered')).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

it('recovers search results on both Docker hosts without retrying the denied provider', async () => {
  const { LocalApi } = await import('./local-api');
  const { Store, MemoryBackend } = await import('./store');
  for (const worker of [false, true]) {
    shell.docker = !worker;
    const request = vi.fn().mockResolvedValue({status:403,headers:{},body:new Uint8Array()});
    const publicYouTube = vi.fn(async (query:string) => query.endsWith('Downstream') ? [{...video,thumbnail:'',publishedAt:'2023-01-01'}] : []);
    const local = new LocalApi({ store:await Store.open(new MemoryBackend()), encoder:null,
      port:{request,delay:async () => {}}, catalogVariantsOnly:worker, publicYouTube });
    for (const word of ['Downstream', 'Elsewhere']) {
      const response = await local.handle('GET','/api/search?sources=ytmusic&q=River%20'+word);
      if(word==='Downstream') expect(response).toMatchObject({status:200,body:{
        results:[{platform_id:video.id,url:'https://music.youtube.com/watch?v='+video.id}],
        sources:{ytmusic:{state:'ok',count:1}},
      }});
      else expect(response).toMatchObject({ status:200, body:{results:[],sources:{
        ytmusic:{state:'failed',detail:expect.stringContaining('HTTP 403')},
      }} });
    }
    expect(publicYouTube).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
  }
});

it('keeps searching Music when public access fails, ignores different versions, durations and artists', async () => {
  hub.mockRejectedValue(Error('disabled'));
  const row = { ...song, provider:'ytmusic', platform_id:'abcdefghijk', url:'https://invalid.example/file' };
  search.mockResolvedValue({results:[{ ...row, title:'Downstream (Remix)' }, { ...row, duration:127 },
    { ...row, artist:'Other' }, { ...row, platform_id:'not-an-id' }, { ...row, platform_id:'01234567890' }]});
  expect(await lookup(song)).toEqual({ matched:true, music:'https://music.youtube.com/watch?v=01234567890',
    youtube:'https://www.youtube.com/watch?v=01234567890' });
});

it('coalesces concurrent misses, bounds skips, and retries when cache expires', async () => {
  await Promise.all([lookup(song),lookup(song)]);
  expect((await lookup(song)).matched).toBe(false);
  expect(hub).toHaveBeenCalledTimes(1);
  for (let i=0;i<15;i++) await lookup({ ...song, title:'Other '+i });
  expect(search).toHaveBeenCalledTimes(6);
  expect(hub).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(15*60_000);
  await lookup(song);
  expect(hub).toHaveBeenCalledTimes(7);
});

it('abandons stale and hung lookups, and leaves private and non-Docker tracks alone', async () => {
  await lookup({ ...song, provider:'radio' });
  await lookup({ ...song, title:'https://example.com/test' });
  shell.docker = false;
  await lookup(song);
  expect(search).not.toHaveBeenCalled();
  expect(hub).not.toHaveBeenCalled();
  shell.docker = true;
  hub.mockResolvedValueOnce({items:[video]});
  const stale = lookup(song);
  shell.hubMode = 'web';
  expect((await stale).matched).toBe(false);
  hub.mockReturnValue(new Promise(() => {}));
  search.mockReturnValue(new Promise(() => {}));
  const pending = lookup(song);
  await vi.advanceTimersByTimeAsync(8000);
  expect((await pending).matched).toBe(false);
  expect(hub).toHaveBeenCalledTimes(2);
});

it('idle navigation leaves Spotify and SoundCloud alone and only asks the background catalog on a miss',async()=>{
  await lookup({...song,provider:'spotify',url:'https://open.spotify.com/track/A123456789012345678901'},true);
  await lookup({...song,provider:'soundcloud',url:'https://soundcloud.com/river/downstream'},true);
  expect(search).not.toHaveBeenCalled();
  search.mockResolvedValueOnce({results:[{...song,provider:'ytmusic',platform_id:'abcdefghijk'}]});
  expect((await lookup(song,true)).matched).toBe(true);
  expect(hub).not.toHaveBeenCalled();
  await lookup({...song,title:'Elsewhere'},true);
  expect(hub).toHaveBeenCalledWith('youtube-public',{query:'River Elsewhere',limit:8,background:true});
  expect(search).toHaveBeenCalledWith('River Elsewhere',expect.any(AbortSignal),['ytmusic'],undefined,true);
  await lookup({...song,title:'Elsewhere'});
  expect(hub).toHaveBeenLastCalledWith('youtube-public',{query:'River Elsewhere',limit:8});
  await lookup(song);
  expect(hub).toHaveBeenCalledTimes(2);
});

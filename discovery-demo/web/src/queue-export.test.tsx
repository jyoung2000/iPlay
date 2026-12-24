// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RecItem, Track } from './api';
import { ListDownloadButton } from './ListDownloadBar';
import { Results } from './Results';
import { dl } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { downloadMp3, exportQueueAudio } from './engine/queue-export';

const song = (key:string) => ({key,title:'Song ' + key,artists:['Artist'],provider:'deezer'} as Track);
const url = 'https://music.youtube.com/watch?v=abcdefghijk';
const download = '/hub/queue-zip/' + 'a'.repeat(43);
function browser() {
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'guest',downloads:vi.fn()});
  const links:{href:string;name:string}[]=[];
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){
    links.push({href:this.getAttribute('href')!,name:this.download});
  });
  return links;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()});

it('exports every ready queue row in displayed order, with one ticket and no ZIP blob', async()=>{
  const links=browser();
  const tracks=[song('c'),song('b'),song('a')];
  vi.spyOn(queueAudio,'snapshotFor').mockReturnValue({total:3,ready:3} as never);
  vi.spyOn(queueAudio,'sourceHint').mockReturnValue(url);
  const start=vi.spyOn(queueAudio,'downloadAll').mockImplementation(()=>{});
  const reply=Response.json({download,total:3,available:3});
  const blob=vi.spyOn(reply,'blob');
  const send=vi.fn(async(_path:string,_init:RequestInit)=>reply);
  vi.stubGlobal('fetch',send);
  render(<ListDownloadButton tracks={tracks} label="now playing queue" onZip={async()=>{await exportQueueAudio(tracks,true)}}/>);
  fireEvent.click(screen.getByRole('button',{name:/Download now playing queue as ZIP/}));
  await waitFor(()=>expect(links).toEqual([{href:download,name:'jPlay-now-playing.zip'}]));
  expect(send).toHaveBeenCalledTimes(1);
  const [path,init]=send.mock.calls[0]!;
  expect(path).toBe('/hub/queue-zip');
  expect(init).toMatchObject({method:'POST',credentials:'same-origin',redirect:'error',headers:{'X-jPlay':'guest'}});
  expect(JSON.parse(String(init.body)).tracks.map((t:Track)=>t.key)).toEqual(['c','b','a']);
  expect(blob).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('counts gaps without sending signed links, private metadata, file paths or imported names',async()=>{
  browser();
  vi.spyOn(queueAudio,'sourceHint').mockReturnValue(url+'&token=PRIVATE');
  const send=vi.fn(async(_path:string,_init:RequestInit)=>Response.json({download,total:3,available:1}));
  vi.stubGlobal('fetch',send);
  const tracks = [song('a'),{...song('b'),key:'https://PRIVATE',url:'https://soundcloud.com/a/b/s-PRIVATE',provider:'soundcloud'},
    {...song('PRIVATE'),url:'imported:PRIVATE',provider:'imported'}] as Track[];
  expect(await exportQueueAudio(tracks,true)).toContain('2 skipped');
  const body=String(send.mock.calls[0]![1].body);
  expect(body).not.toContain('PRIVATE');
  expect(JSON.parse(body).tracks[0]).toMatchObject({key:'a',url:null});
});

it('rejects forged ticket locations, false totals, empty caches and oversized queues',async()=>{
  const links=browser();
  const send=vi.fn().mockResolvedValueOnce(Response.json({download:'https://other.invalid/'+download,total:1,available:1}))
    .mockResolvedValueOnce(Response.json({download,total:99,available:1}))
    .mockResolvedValueOnce(new Response(null,{status:404}));
  vi.stubGlobal('fetch',send);
  for(const error of [/ZIP/,/ZIP/,/preload/]) await expect(exportQueueAudio([song('a')],true)).rejects.toThrow(error);
  await expect(exportQueueAudio(Array(10001).fill(song('a')),true)).rejects.toThrow(/10,000/);
  expect(send).toHaveBeenCalledTimes(3);
  expect(links).toEqual([]);
});

it('a Docker row saves one MP3 using its track key even when the local URL hint is missing', async()=>{
  const links=browser();
  vi.spyOn(queueAudio,'sourceHint').mockReturnValue(null);
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:fixture');
  const send=vi.fn(async(_path:string,_init:RequestInit)=>new Response('fixture bytes',{headers:{'Content-Type':'audio/mpeg'}}));
  vi.stubGlobal('fetch',send);
  const track=song('a');
  const item={track,rank:1,reasons:[],playback:{preview:null,embed:null,open:[]},characteristics:{},tier:'related',evidence:'thin'} as unknown as RecItem;
  const play=vi.fn();
  render(<Results seeds={[]} onRemoveSeed={vi.fn()} onEmphasis={vi.fn()} items={[item]} focusKey={null} playingKey={null}
    flags={{}} onFocus={vi.fn()} onPlay={play} onPlayTrack={vi.fn()} onFeedback={vi.fn()} onDownload={downloadMp3}/>);
  fireEvent.click(screen.getByRole('button',{name:'Download Song a as MP3'}));
  await waitFor(()=>expect(links).toEqual([{href:'blob:fixture',name:'Song a — Artist.mp3'}]));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toBe('/hub/mp3');
  expect(JSON.parse(String(send.mock.calls[0]![1].body))).toEqual({key:'a',url:null,label:'Song a — Artist'});
  expect(play).not.toHaveBeenCalled();
});

it('keeps native offline actions separate and sends only local references with original positions',async()=>{
  vi.stubGlobal('AirwaveNative',{downloads:vi.fn(),exportAudioAvailable:()=>true});
  const tracks=[song('a'),song('b')];
  vi.spyOn(queueAudio,'snapshotFor').mockReturnValue({total:2,ready:1} as never);
  vi.spyOn(queueAudio,'readyUrl').mockImplementation(t=>t.key==='b'?url:null);
  const start=vi.spyOn(queueAudio,'downloadAll').mockImplementation(()=>{});
  const save=vi.spyOn(dl,'exportAudio').mockResolvedValue({total:2,saved:1});
  const message=vi.fn();
  render(<ListDownloadButton tracks={tracks} onZip={async()=>message(await exportQueueAudio(tracks,true))}/>);
  fireEvent.click(screen.getByRole('button',{name:/as ZIP/}));
  await waitFor(()=>expect(message).toHaveBeenCalledWith(expect.stringContaining('1 of 2')));
  expect(save).toHaveBeenCalledWith(true,[{url,n:2,title:'Song b',artist:'Artist'}],2);
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Keep missing queue songs offline'}));
  expect(start).toHaveBeenCalledWith([tracks[0]]);
  await expect(exportQueueAudio([tracks[0]!],false)).rejects.toThrow(/offline/);
  save.mockResolvedValue({cancelled:true,saved:0,total:1});
  expect(await exportQueueAudio([tracks[1]!],false)).toContain('cancelled');
  expect(save).toHaveBeenLastCalledWith(false,[{url,n:1,title:'Song b',artist:'Artist'}],1);
});

it('keeps an MP3 export available on saved native songs and an offline action on other rows',async()=>{
  const track=song('a');
  const item={track,rank:1,reasons:[],playback:{preview:null,embed:null,open:[]},characteristics:{},tier:'related',evidence:'thin'} as unknown as RecItem;
  const keep=vi.fn(),mp3=vi.fn(),play=vi.fn();
  render(<Results seeds={[song('b')]} onRemoveSeed={vi.fn()} onEmphasis={vi.fn()} items={[item]} focusKey={null} playingKey={null}
    flags={{}} onFocus={vi.fn()} onPlay={play} onPlayTrack={vi.fn()} onFeedback={vi.fn()} onDownload={keep} onMp3={mp3}
    cacheOf={key=>key==='a'?{state:'ready',kept:true} as never:null}/>);
  const button=screen.getByRole('button',{name:'Download Song a as MP3'}) as HTMLButtonElement;
  fireEvent.click(button);
  await waitFor(()=>expect(button.disabled).toBe(false));
  expect(mp3).toHaveBeenCalledWith(track);
  expect(screen.queryByRole('button',{name:'Keep Song a offline'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Keep Song b offline'}));
  expect(keep).toHaveBeenCalledWith(song('b'));
  expect(play).not.toHaveBeenCalled();
});

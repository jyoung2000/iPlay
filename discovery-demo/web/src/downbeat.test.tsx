// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Track } from './api';
import { Downbeat } from './Downbeat';
import { dl } from './engine/downloads';
import { downbeatUrl } from './engine/downbeat';
import { downloadMp3, exportQueueAudio, saveDownbeat } from './engine/queue-export';
import { queueAudio } from './engine/queue-audio';

const id = 'Ab_123456-7';
const music = 'https://music.youtube.com/watch?v=' + id;
const watch = music.replace('music.', 'www.');
const absent = {file:null, running:false};
const held = {file:{name:'Artist - Example.opus',bytes:101},running:false};
function queueRow(i:number): Track {
  const provider = i%2 === 0 ? 'youtube' : 'ytmusic';
  const platform_id = 'row'+String(i).padStart(8,'0');
  return {provider,platform_id,key:provider+':'+platform_id,title:'Row '+i,artists:[]} as unknown as Track;
}
beforeEach(() => { vi.spyOn(dl,'localBatch').mockResolvedValue({items:{}}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['Android','Windows','Docker'])('%s downloads every cold Discover ID past the first 50 and preserves both positions of a duplicate',async platform=>{
  const docker=platform==='Docker';
  vi.stubGlobal('AirwaveNative',{docker,hubMode:'guest',downloads:vi.fn(),hubAvailable:()=>platform==='Android'});
  const rows=Array.from({length:64},(_,i)=>queueRow(i));
  rows.push({...rows[0]!,provider:'ytmusic',key:'ytmusic:'+rows[0]!.platform_id});
  const expected=rows.map(row=>row.platform_id);
  const ready=new Set<string>();
  vi.spyOn(queueAudio,'sourceHint').mockReturnValue(music);
  vi.spyOn(dl,'local').mockImplementation(async u=>ready.has(u)?held:absent);
  const start=vi.spyOn(dl,'downbeat').mockImplementation(async u=>{ready.add(u);return {job:null};});
  const save=vi.spyOn(dl,'exportAudio').mockResolvedValue({saved:65,total:65});
  const send=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({total:65,available:65,download:'/hub/queue-zip/'+'a'.repeat(43)}));
  vi.stubGlobal('fetch',send);
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const progress=vi.fn();
  await expect(exportQueueAudio(rows,true,{progress})).resolves.toContain('ZIP');
  expect(start.mock.calls.map(([u])=>u.slice(-11))).toEqual(expected.slice(0,64));
  expect(progress).toHaveBeenLastCalledWith(65,65);
  if(docker){
    expect(save).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    const sent=JSON.parse(String(send.mock.calls[0]![1].body)).tracks;
    expect(sent.map((r:{url:string})=>r.url.slice(-11))).toEqual(expected);
    expect(sent.every((r:{source:string})=>r.source==='downbeat')).toBe(true);
  }else{
    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![1].map(r=>[r.n,r.url.slice(-11)])).toEqual(expected.map((k,i)=>[i+1,k]));
  }
});

it('retains the exact public URL on URL-only, key-only and matched Discover rows and never substitutes a failed row',async()=>{
  vi.stubGlobal('AirwaveNative',{downloads:vi.fn()});
  vi.spyOn(queueAudio,'sourceHint').mockReturnValue(music);
  const rows = [{...queueRow(0),key:'youtube:other',platform_id:'',url:'https://youtu.be/row00000000?si=hidden'},
    {...queueRow(1),platform_id:''},{...queueRow(2),provider:'deezer',key:'deezer:1'}] as Track[];
  vi.spyOn(dl,'local').mockResolvedValue(held);
  const start=vi.spyOn(dl,'downbeat').mockRejectedValueOnce(Error('private video')).mockResolvedValue({job:null});
  const save=vi.spyOn(dl,'exportAudio').mockResolvedValue({saved:2,total:3});
  const unavailable=vi.fn();
  await exportQueueAudio(rows,true,{unavailable});
  expect(start.mock.calls.map(([u])=>u)).toEqual(['https://www.youtube.com/watch?v=row00000000','https://music.youtube.com/watch?v=row00000001',music]);
  expect(save.mock.calls[0]![1].map(r=>r.n)).toEqual([2,3]);
  expect(unavailable).toHaveBeenCalledWith([expect.stringMatching(/1\. Row 0.*requires access/)]);
});

it('stops new starts on a cooldown, still exports a later local alias, and avoids a stale queue hint',async()=>{
  vi.stubGlobal('AirwaveNative',{downloads:vi.fn()});
  const rows=[queueRow(0),queueRow(1),{...queueRow(2),platform_id:id}];
  vi.mocked(dl.localBatch).mockImplementation(async urls=>({items:urls.includes(music)?{[music]:{kept:true,cached:false}}:{}}));
  const start=vi.spyOn(dl,'downbeat').mockRejectedValue(Error('HTTP 429'));
  vi.spyOn(dl,'local').mockResolvedValue(held);
  const save=vi.spyOn(dl,'exportAudio').mockResolvedValue({saved:1,total:3});
  const unavailable=vi.fn();
  await exportQueueAudio(rows,true,{unavailable});
  expect(start).toHaveBeenCalledOnce();
  expect(unavailable.mock.calls[0]![0]).toHaveLength(2);
  expect(save.mock.calls[0]![1]).toEqual([expect.objectContaining({url:music,n:3})]);
});

it.each(['abort','switch'])('stops a running queue on %s before opening a picker or starting the next song',async action=>{
  const bridge={downloads:vi.fn(),localMusicScope:'one'};
  vi.stubGlobal('AirwaveNative',bridge);
  const control=new AbortController();
  const start=vi.spyOn(dl,'downbeat').mockResolvedValue({job:null});
  vi.spyOn(dl,'local').mockImplementation(async()=>{
    if(action==='abort')control.abort();else bridge.localMusicScope='two';
    return held;
  });
  const save=vi.spyOn(dl,'exportAudio');
  await expect(exportQueueAudio([queueRow(1),queueRow(2)],true,{signal:control.signal})).rejects.toThrow(/abort|library/i);
  expect(start).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it('the native Discover MP3 button can fetch a missing video without preloading it',async()=>{
  vi.stubGlobal('AirwaveNative',{downloads:vi.fn()});
  const start=vi.spyOn(dl,'downbeat').mockResolvedValue({job:null});
  vi.spyOn(dl,'local').mockResolvedValue(held);
  const save=vi.spyOn(dl,'exportAudio').mockResolvedValue({saved:1,total:1});
  await expect(exportQueueAudio([queueRow(0)],false)).resolves.toContain('MP3 saved');
  expect(start).toHaveBeenCalledWith('https://www.youtube.com/watch?v=row00000000','Row 0');
  expect(save).toHaveBeenCalledWith(false,[expect.objectContaining({url:'https://www.youtube.com/watch?v=row00000000'})],1,'downbeat');
});

it('sends only a single public video ID, stripping playlist, tracking and time parameters', () => {
  expect(downbeatUrl(music+'&list=abc&si=private')).toBe(music);
  expect(downbeatUrl('https://youtu.be/'+id+'?t=12')).toBe(watch);
  expect(downbeatUrl('https://m.youtube.com/shorts/'+id)).toBe(watch);
  for (const bad of [music+'&v='+id, music.replace('music.', 'user@'), music.replace('.com', '.com.evil'),
    music.replace('.com', '.com:9090'), music.slice(0,-1), 'https://www.youtube.com/playlist?list='+id,
    'https://soundcloud.com/a/b', watch+' --exec=x']) expect(downbeatUrl(bad)).toBeNull();
});

it('native link form reuses the exact held alias, opens the MP3 save dialog and handles cancellation', async () => {
  vi.stubGlobal('AirwaveNative',{downloads:vi.fn()});
  vi.mocked(dl.localBatch).mockResolvedValue({items:{[music]:{kept:false,cached:true}}});
  vi.spyOn(dl,'local').mockImplementation(async url=>url===music ? held : absent);
  const start = vi.spyOn(dl,'downbeat');
  const save = vi.spyOn(dl,'exportAudio').mockResolvedValue({saved:0,total:1,cancelled:true});
  render(<Downbeat/>);
  const field = screen.getByRole('textbox',{name:'YouTube or YouTube Music link'});
  fireEvent.change(field,{target:{value:'https://youtu.be/'+id}});
  fireEvent.click(screen.getByRole('button',{name:'Download MP3'}));
  await screen.findByText('Download cancelled.');
  expect(start).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith(false,[{url:music,title:'Artist - Example',artist:'',n:1}],1,'downbeat');
});

it('a cold guest song button starts one public recording, waits for bytes and exports only that ID', async () => {
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'guest',downloads:vi.fn()});
  let ready = false;
  vi.spyOn(dl,'local').mockImplementation(async () => ready ? held : absent);
  const start = vi.spyOn(dl,'downbeat').mockImplementation(async()=>{ ready = true; return {job:null}; });
  const post = vi.fn().mockResolvedValue(new Response('mp3',{headers:{'Content-Type':'audio/mpeg'}}));
  vi.stubGlobal('fetch',post);
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:fixture');
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const result = await downloadMp3({key:'ytmusic:'+id,title:'Example',provider:'ytmusic',platform_id:id} as Track);
  expect(result).toBe('sent');
  expect(start).toHaveBeenCalledExactlyOnceWith(music,'Example');
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.parse(post.mock.calls[0]![1].body)).toEqual({url:music,label:'Example',source:'downbeat'});
});

it('stops on a provider cooldown and never offers an empty or substitute file', async () => {
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'guest',downloads:vi.fn()});
  vi.spyOn(dl,'local').mockResolvedValue(absent);
  const start = vi.spyOn(dl,'downbeat').mockRejectedValue(Object.assign(Error('deferred'),{retryAt:Date.now()+60000}));
  const post = vi.fn(); vi.stubGlobal('fetch',post);
  await expect(saveDownbeat(music)).rejects.toThrow(/paused/);
  expect(start).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
});

it('does not hand a pending save to a different library', async () => {
  const bridge = {docker:true,hubMode:'guest',downloads:vi.fn(),changingSession:false};
  vi.stubGlobal('AirwaveNative',bridge);
  vi.mocked(dl.localBatch).mockResolvedValue({items:{[watch]:{kept:false,cached:true}}});
  vi.spyOn(dl,'local').mockImplementation(async()=>{bridge.changingSession=true;return held;});
  const post = vi.fn(); vi.stubGlobal('fetch',post);
  await expect(saveDownbeat(watch)).rejects.toThrow(/library/i);
  expect(post).not.toHaveBeenCalled();
});

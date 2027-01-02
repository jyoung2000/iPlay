// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Track } from './api';
import { Downbeat } from './Downbeat';
import { dl } from './engine/downloads';
import { downbeatUrl } from './engine/downbeat';
import { downloadMp3, saveDownbeat } from './engine/queue-export';

const id = 'Ab_123456-7';
const music = 'https://music.youtube.com/watch?v=' + id;
const watch = music.replace('music.', 'www.');
const absent = {file:null, running:false};
const held = {file:{name:'Artist - Example.opus',bytes:101},running:false};
beforeEach(() => { vi.spyOn(dl,'localBatch').mockResolvedValue({items:{}}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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

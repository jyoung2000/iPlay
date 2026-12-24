import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { recordingUrls } from '../../../../docker-container/recording-id.js';
import { dl } from './downloads';
import { LocalLibrary, localLibrary } from './local-audio';
import { ReadyMemo } from './ready-memo';
import { cachedRecordingUrl, probeCachedRecording } from './queue-audio';
import { QueuePreloader } from './queue-preload';

const track: Track = {key:'dz:1', id:'dz:1', provider:'deezer', platform_id:'1', title:'#FreePretti', artist:'prettifun'};
const music = 'https://music.youtube.com/watch?v=dH7sgGK9gdM';
const www = 'https://www.youtube.com/watch?v=dH7sgGK9gdM';
const response = (urls:string[],file:string) => ({items:Object.fromEntries(urls.map(url=>[url,{cached:url===file,kept:false}]))});

beforeEach(()=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{AirwaveNative:{docker:true,hubMode:'guest'}});
});
afterEach(()=>{
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('checks the head before background work and rechecks a miss on Play before scanning the rest',async()=>{
  let file='';
  const batch=vi.spyOn(dl,'localBatch').mockImplementation(async urls=>response(urls,file));
  const resolve=vi.fn(async()=>null);
  const loader=new QueuePreloader({library:localLibrary,resolve,configure:async()=>undefined,
    aliases:recordingUrls,heldCopy:cachedRecordingUrl,probeCopy:probeCachedRecording});
  try{
    const queue=[track,...Array.from({length:300},(_,index)=>({...track,key:'other:'+index,title:'Other '+index}))];
    loader.update(queue);
    expect(batch).toHaveBeenCalledOnce();
    expect(batch).toHaveBeenCalledWith(expect.arrayContaining([music,www]));
    await probeCachedRecording(track);
    expect(loader.readyUrl(track)).toBeNull();
    file=www;
    await loader.look(queue);
    expect(loader.readyUrl(track)).toBe(www);
    expect(resolve).not.toHaveBeenCalled();
    file='';
    await localLibrary.checkHeld([www]);
  } finally {loader.dispose();}
});

it('a cold queue finds a watch copy through one read-only batch before considering a catalog lookup',async()=>{
  let file=www;
  const batch=vi.spyOn(dl,'localBatch').mockImplementation(async urls=>response(urls,file));
  const start=vi.spyOn(dl,'start').mockRejectedValue(Error('Unexpected start'));
  const resolve=vi.fn(async()=>null);
  const loader=new QueuePreloader({library:localLibrary,resolve,configure:async()=>undefined,
    aliases:recordingUrls,heldCopy:cachedRecordingUrl,probeCopy:probeCachedRecording});
  try{
    loader.update([track]);
    await vi.advanceTimersByTimeAsync(30);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith(expect.arrayContaining([music,www]));
    expect(loader.readyUrl(track)).toBe(www);
    expect(loader.cardOf(track.key,{kept:false,percent:null}).state).toBe('ready');
    expect(loader.snapshot().ready).toBe(1);
    expect(resolve).not.toHaveBeenCalled();
    file='';
    await localLibrary.checkHeld([www]);
    expect(loader.readyUrl(track)).toBeNull();
    expect(loader.sourceHint(track)).toBeNull();
    expect(await probeCachedRecording(track)).toBeNull();
    expect(start).not.toHaveBeenCalled();
  }finally{loader.dispose()}
});

it('a file memo from another session cannot make an alias playable before verification',async()=>{
  const memo=new ReadyMemo();
  memo.remember(music);
  const library=new LocalLibrary({local:async()=>({file:null,running:false}),start:vi.fn(),
    localBatch:async urls=>response(urls,'')},memo,true);
  expect(library.verified(music)).toBe(false);
  await library.checkHeld([music]);
  expect(library.verified(music)).toBe(false);
});

it('a late reply from a guest library cannot publish readiness after sign-in',async()=>{
  const library=new LocalLibrary({local:async()=>({file:null,running:false}),start:vi.fn(),
    localBatch:async urls=>response(urls,music)},new ReadyMemo(),true);
  const check=library.checkHeld([music]);
  vi.stubGlobal('window',{AirwaveNative:{docker:true,hubMode:'account-changed'}});
  await check;
  expect(library.verified(music)).toBe(false);
});

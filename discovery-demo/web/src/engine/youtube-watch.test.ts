// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getWatch, setWatch, syncListens, syncMusic, watchMusic } from './youtube-watch';

const {hub,phone,batch,history}=vi.hoisted(()=>({hub:vi.fn(),phone:vi.fn(),batch:vi.fn(),history:vi.fn()}));
vi.mock('./downloads',()=>({hubRequest:hub,dl:{musicListens:phone}}));
vi.mock('../api',()=>({api:{importYouTubeBatch:batch,importHistory:history}}));
const config={library:'mine',connectionId:'grant',ids:['PLone'],likes:false,saveLikes:false};
const song={id:'fixture0001',title:'Song',artist:'Artist'};
let library:string,grant:string;
beforeEach(()=>{
  library='mine';grant='grant';
  vi.stubGlobal('AirwaveNative',{docker:true});
  hub.mockImplementation(async(route,q)=>{
    if(route==='info')return {library,connected:true};
    if(q.action==='watch-status')return {deviceOwner:true};
    if(q.action==='status')return {connected:true,connectionId:grant};
    if(q.action==='playlist')return {id:q.playlistId,name:'Road',count:1};
    if(q.action==='items'||q.action==='likes')return {songs:[song]};
    throw Error();
  });
  batch.mockResolvedValue({playlists:1,songs:1,signals:0});
});
afterEach(()=>{vi.useRealTimers();localStorage.clear();vi.resetAllMocks();vi.unstubAllGlobals()});

it('polls even with the dialog closed, then cancels when disabled',async()=>{
  vi.useFakeTimers();
  setWatch(config);
  const changed=vi.fn();
  const stop=watchMusic(changed);
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(batch).toHaveBeenCalledWith({type:'playlist',id:'PLone',mirror:true,name:'Road',songs:[song]});
    await vi.advanceTimersByTimeAsync(300000);
    expect(changed).toHaveBeenCalledTimes(2);
    setWatch();
    expect(getWatch()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(600000);
    expect(batch).toHaveBeenCalledTimes(2);
  } finally {stop()}
});

it('rejects a switched Google account and a switched jPlay library',async()=>{
  grant='other';
  const signal=new AbortController().signal;
  expect((await syncMusic(config,signal,vi.fn())).failed).toBe(1);
  library='other';
  await expect(syncMusic(config,signal,vi.fn())).rejects.toThrow();
  expect(batch).not.toHaveBeenCalled();
});

it('keeps the last playlist when a page fails and backs off',async()=>{
  vi.useFakeTimers();
  setWatch(config);
  hub.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'));
  const stop=watchMusic(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(300001);
    expect(batch).not.toHaveBeenCalled();
    expect(hub).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300000);
    expect(batch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300000);
    expect(batch).toHaveBeenCalledTimes(1);
  } finally {stop()}
});

it('acknowledges only after a durable import and accepts duplicate delivery',async()=>{
  const row={id:'event',artist:'Artist',title:'Song',ts:1234};
  phone.mockResolvedValue({enabled:true,rows:[row]});
  const signal=new AbortController().signal;
  history.mockRejectedValueOnce(Error('write failed'));
  await expect(syncListens('mine',signal)).rejects.toThrow();
  expect(phone).toHaveBeenCalledTimes(1);
  history.mockResolvedValue({recorded:0,duplicates:1});
  expect(await syncListens('mine',signal)).toBe(0);
  expect(history).toHaveBeenCalledWith([expect.objectContaining({event_id:'imp-yt-live-event',kind:'qualified',ts:1234})]);
  expect(phone).toHaveBeenLastCalledWith('mine','ack','event');
});

it('acknowledges opted-out listens alongside a saved listen but never a partial write',async()=>{
  const row={id:'yt',artist:'Artist',title:'Song',ts:1234};
  phone.mockResolvedValue({enabled:true,rows:[row,{...row,id:'sp',source:'spotify'}]});
  const signal=new AbortController().signal;
  history.mockResolvedValueOnce({recorded:0,duplicates:0,paused:1});
  await expect(syncListens('mine',signal)).rejects.toThrow('Incomplete history write');
  expect(phone).toHaveBeenCalledTimes(1);
  history.mockResolvedValueOnce({recorded:1,duplicates:0,paused:1});
  expect(await syncListens('mine',signal)).toBe(1);
  expect(phone).toHaveBeenLastCalledWith('mine','ack','sp');
});

it('does not run a competing poll on a timeout and atomically adopts an old selection',async()=>{
  const signal=new AbortController().signal;
  setWatch(config);
  hub.mockResolvedValueOnce({connected:true,library}).mockRejectedValueOnce(Error('timeout'));
  await expect(syncMusic(config,signal,vi.fn())).rejects.toThrow();
  expect(batch).not.toHaveBeenCalled();
  hub.mockResolvedValueOnce({connected:true,library}).mockResolvedValueOnce({watching:false}).mockResolvedValueOnce({watching:true});
  await syncMusic(config,signal,vi.fn());
  expect(hub).toHaveBeenLastCalledWith('youtube',{...config,action:'watch-adopt'});
  expect(getWatch()).toBeUndefined();
  expect(batch).not.toHaveBeenCalled();
});

// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { syncHub } from './hub-sync';
import { MemoryBackend, Store } from './store';
vi.mock('./radio-library',()=>({beginRadioSync:async()=>undefined}));
import { PhoneQueueAudio, phoneQueueAudio, preferLocal } from './phone-queue-audio';
import { requestSources, receiveSources } from './hub-sources';
import { localLibrary } from './local-audio';
import { readySources } from './ready-source';
import * as downloads from './downloads';

const plan={enabled:true,songs:1000};
const song=(i:number)=>({key:'track'+i,provider:'ytmusic',platform_id:String(i).padStart(11,'0')} as Track);
const url=(i:number)=>'https://music.youtube.com/watch?v='+song(i).platform_id;
afterEach(()=>{phoneQueueAudio.reset();vi.useRealTimers();localStorage.clear();requestSources('');vi.restoreAllMocks();vi.unstubAllGlobals();});
function setup(){
  requestSources('lib');
  const send=vi.spyOn(downloads,'hubRequest').mockResolvedValue({queued:true});
  vi.spyOn(readySources,'get').mockReturnValue(null);
  vi.spyOn(localLibrary,'status').mockReturnValue('ready');
  return {send,transfer:new PhoneQueueAudio()};
}

it('offers only missing public queue matches and leaves readiness to the next server response',async()=>{
  const {send,transfer}=setup();
  receiveSources('lib',{sourceVersion:'one',cachedSources:[['track1',url(1)]]});
  vi.mocked(localLibrary.status).mockImplementation(s=>s===url(4)?'missing':'ready');
  vi.mocked(readySources.get).mockImplementation(k=>k==='catalog'?url(9):null);
  const rows=()=>[song(1),song(2),song(2),{...song(3),provider:'imported'} as unknown as Track,song(4),
    {key:'catalog',provider:'deezer'} as Track,{key:'untrusted',url:'https://example.com/token'} as Track];
  transfer.update('lib',plan,rows,100);
  expect(send).toHaveBeenCalledWith('queue-audio',{library:'lib',pairs:[['track2',url(2)],['catalog',url(9)]]});
  await Promise.resolve();await Promise.resolve();
  expect(send).toHaveBeenCalledOnce();
  expect(transfer.priority('track2',110)).toBe('wait');
  expect(transfer.priority('track3',110)).toBeUndefined();
  expect(transfer.priority('track2',47000)).toBe('backup');
  expect(transfer.priority('track2',76000)).toBeUndefined();
  transfer.update('lib',plan,rows,77000);
  expect(transfer.priority('track2',77000)).toBe('wait');
  requestSources('new');
  expect(transfer.priority('track2',77000)).toBeUndefined();
});

it('rotates a bounded offer in queue order and does not block metadata on a failed transfer',async()=>{
  const {send,transfer}=setup();
  send.mockRejectedValueOnce(new Error('Unmetered connection required'));
  const rows=()=>Array.from({length:150},(_,i)=>song(i));
  transfer.update('lib',plan,rows,1);
  await Promise.resolve();await Promise.resolve();
  transfer.update('lib',plan,rows,15000);
  expect(send).toHaveBeenCalledOnce();
  transfer.update('lib',plan,rows,20001);
  const batch=(call:number)=>(send.mock.calls[call]![1] as {pairs:string[][]}).pairs;
  expect(batch(0)).toHaveLength(100);
  expect(batch(1)[0]).toEqual(['track100',url(100)]);
  expect(batch(1)).toHaveLength(50);
  transfer.update('lib',undefined,rows,20002);
  expect(transfer.priority('track2',20003)).toBeUndefined();
});

it('never reads the queue for an old server, disabled transfer, or a different library',()=>{
  const {send,transfer}=setup();
  const rows=vi.fn(()=>[song(1)]);
  transfer.update('lib',undefined,rows);
  transfer.update('lib',{...plan,enabled:false},rows);
  transfer.update('lib',{...plan,songs:0},rows);
  transfer.update('other',plan,rows);
  expect(rows).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('offers freshly landed files and continues through the queue without another metadata sync',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  const {send,transfer}=setup();
  let changed=()=>{};
  let ready=false;
  const unsubscribe=vi.fn();
  vi.spyOn(localLibrary,'subscribe').mockImplementation(fn=>{changed=fn;return unsubscribe});
  vi.spyOn(localLibrary,'observe').mockImplementation(()=>{});
  vi.mocked(localLibrary.status).mockImplementation(()=>ready?'ready':'missing');
  send.mockResolvedValueOnce({queued:true,copied:10}).mockResolvedValueOnce({queued:true,copied:0});
  const rows = Array.from({length:113},(_,i)=>song(i));
  transfer.update('lib',plan,()=>rows);
  expect(send).not.toHaveBeenCalled();
  ready=true;
  changed(); changed();
  await vi.advanceTimersByTimeAsync(300);
  expect(send).toHaveBeenCalledOnce();
  receiveSources('lib',{sourceVersion:'next',cachedSources:rows.slice(0,10).map(t=>[t.key,url(Number(t.platform_id))])});
  await vi.advanceTimersByTimeAsync(1500);
  expect(send).toHaveBeenCalledTimes(2);
  const batch=(call:number)=>(send.mock.calls[call]![1] as {pairs:string[][]}).pairs;
  expect(batch(1)[0]).toEqual(['track10',url(10)]);
  await vi.advanceTimersByTimeAsync(1500);
  expect(batch(2).map(x=>x[0])).toEqual(['track110','track111','track112']);
  localStorage.setItem('jplay.auto-sync.lib','off');
  await vi.advanceTimersByTimeAsync(30000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('does not let stale completions, re-pairs, or overlapping sync ticks dispatch more files',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  const {send,transfer}=setup();
  vi.spyOn(localLibrary,'subscribe').mockReturnValue(()=>{});
  vi.spyOn(localLibrary,'observe').mockImplementation(()=>{});
  let resolve!:(reply:unknown)=>void;
  send.mockReturnValueOnce(new Promise(done=>{resolve=done}));
  const rows=()=>[song(1),song(2)];
  transfer.update('lib',plan,rows);
  await vi.advanceTimersByTimeAsync(25000);
  transfer.update('lib',plan,rows);
  expect(send).toHaveBeenCalledOnce();
  transfer.update('',undefined,rows);
  requestSources('new');
  resolve({queued:true,copied:1});
  await vi.advanceTimersByTimeAsync(80000);
  expect(send).toHaveBeenCalledOnce();
});

it('negotiates the transfer only on a confirmed automatic Android sync and stops on opt-out',async()=>{
  const {send}=setup();
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  const info={connected:true,library:'lib',automatic:true,preload:true};
  const reply={rev:1,records:{},feedback:[],deleted:[],conflicts:[],queueAudio:plan};
  send.mockImplementation(async action=>action==='info'?info:reply);
  const store=await Store.open(new MemoryBackend());
  const rows=vi.fn(()=>[song(1)]);
  const sync=()=>syncHub(store,undefined,false,undefined,undefined,undefined,rows);
  const status=await sync();
  expect(status.committedQueue).toEqual({count:1,order:expect.stringMatching(/^[0-9a-f]{8}$/)});
  expect(send).toHaveBeenCalledWith('sync',expect.objectContaining({wantAllSources:true,wantSources:true}));
  expect(send).toHaveBeenLastCalledWith('queue-audio',{library:'lib',pairs:[['track1',url(1)]]});
  expect(phoneQueueAudio.priority('track1',Date.now())).toBe('wait');
  localStorage.setItem('jplay.auto-sync.lib','off');
  await sync();
  expect(phoneQueueAudio.priority('track1',Date.now())).toBeUndefined();
  expect(rows).toHaveBeenCalledOnce();
});

it('lets Docker finish an advancing queue, then gives a stalled queue one backup lane', () => {
  const {transfer} = setup();
  const rows = () => [song(1), song(2), song(3)];
  receiveSources('lib',{sourceVersion:'empty',cachedSources:[]});
  transfer.update('lib',plan,rows,100);
  receiveSources('lib',{sourceVersion:'playing',cachedSources:[['track1',url(1)]]});
  transfer.update('lib',plan,rows,39000);
  expect(transfer.priority('track2',47000)).toBe('wait');
  transfer.update('lib',plan,rows,64000);
  expect(transfer.priority('track2',85000)).toBe('backup');
  transfer.reset();
  expect(transfer.priority('track2',85001)).toBeUndefined();
});

it('prefers Docker on close or unknown link speeds',()=>{
  const host={mbps:1000,waiting:false,songs:100};
  for(const rate of [undefined,0,-1,NaN,Infinity,250,1000,1200])expect(preferLocal(rate,host)).toBe(false);
  expect(preferLocal(2500,host)).toBe(true);
  expect(preferLocal(2500,{...host,mbps:-1})).toBe(false);
  expect(preferLocal(100,{...host,waiting:true})).toBe(true);
  expect(preferLocal(undefined,{...host,waiting:true})).toBe(false);
});

it.each(['windows','phone'])('gives a faster %s one early lane until a network change',async platform=>{
  const {send}=setup();
  vi.stubGlobal('AirwaveNative',platform==='windows'?{desktopHub:true}:{hubAvailable:()=>true});
  const info={connected:true,library:'lib',automatic:true,preload:true,web:platform==='windows',viewer:false,linkMbps:2500};
  const reply={rev:1,records:{},feedback:[],deleted:[],conflicts:[],queueAudio:platform==='phone'?plan:undefined,
    preloadNetwork:{mbps:1000,waiting:false,songs:1000}};
  send.mockImplementation(async action=>action==='info'?info:reply);
  const store=await Store.open(new MemoryBackend());
  const sync=()=>syncHub(store,undefined,false,undefined,undefined,undefined,()=>[song(1)]);
  await sync();
  expect(phoneQueueAudio.priority('track1',Date.now())).toBe('wait');
  expect(phoneQueueAudio.priority('track1',Date.now()+2000)).toBe('backup');
  info.linkMbps=80;
  await sync();
  expect(phoneQueueAudio.priority('track1',Date.now()+2000)).toBe('wait');
  expect(phoneQueueAudio.priority('track1',Date.now()+76000)).toBeUndefined();
  if(platform==='windows')expect(send.mock.calls.some(([op])=>op==='queue-audio')).toBe(false);
});

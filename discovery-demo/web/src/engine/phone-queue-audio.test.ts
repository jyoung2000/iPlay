// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { syncHub } from './hub-sync';
import { MemoryBackend, Store } from './store';
vi.mock('./radio-library',()=>({beginRadioSync:async()=>undefined}));
import { PhoneQueueAudio, phoneQueueAudio } from './phone-queue-audio';
import { requestSources, receiveSources } from './hub-sources';
import { localLibrary } from './local-audio';
import { readySources } from './ready-source';
import * as downloads from './downloads';

const plan={enabled:true,songs:1000};
const song=(i:number)=>({key:'track'+i,provider:'ytmusic',platform_id:String(i).padStart(11,'0')} as Track);
const url=(i:number)=>'https://music.youtube.com/watch?v='+song(i).platform_id;
afterEach(()=>{phoneQueueAudio.reset();localStorage.clear();requestSources('');vi.restoreAllMocks();vi.unstubAllGlobals();});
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

it('negotiates the transfer only on a confirmed automatic Android sync and stops on opt-out',async()=>{
  const {send}=setup();
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  const info={connected:true,library:'lib',automatic:true,preload:true};
  const reply={rev:1,records:{},feedback:[],deleted:[],conflicts:[],queueAudio:plan};
  send.mockImplementation(async action=>action==='info'?info:reply);
  const store=await Store.open(new MemoryBackend());
  const rows=vi.fn(()=>[song(1)]);
  const sync=()=>syncHub(store,undefined,false,undefined,undefined,undefined,rows);
  await sync();
  expect(send).toHaveBeenLastCalledWith('queue-audio',{library:'lib',pairs:[['track1',url(1)]]});
  expect(phoneQueueAudio.priority('track1',Date.now())).toBe('wait');
  localStorage.setItem('jplay.auto-sync.lib','off');
  await sync();
  expect(phoneQueueAudio.priority('track1',Date.now())).toBeUndefined();
  expect(rows).toHaveBeenCalledOnce();
});

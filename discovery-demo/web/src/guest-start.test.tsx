// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import type {RecResult,Track} from './api';
import {QuickPicks} from './QuickPicks';
import {guestOffer,guestPicks,installGuestStart} from './engine/guest-start';
import {MemoryBackend,Store} from './engine/store';
import {queueAudio} from './engine/queue-audio';
import {requestSources} from './engine/hub-sources';
import {readyMemo} from './engine/ready-memo';
import {LocalLibrary} from './engine/local-audio';
import {ReadyMemo} from './engine/ready-memo';
import {favArtistsStore} from './fav-artists-store';

const song=(n:number):Track=>({key:'dz:'+n,title:'Music '+n,artist:'Artist '+n,provider:'deezer',platform_id:String(n),id:String(n)});
const songs=(start:number,n:number)=>Array.from({length:n},(_,i)=>song(start+i));
const source=(t:Track)=>'https://soundcloud.com/artist/song-'+t.id;
const offer=(n=24)=>{
  const queue=songs(1,n),quick=songs(n+1,9),artists=songs(n+10,9);
  const sources=[...queue,...quick,...artists].map(t=>[t.key,source(t)] as [string,string]);
  return {queue,quick,artists,sources};
};
const guest={docker:true,linked:false,hubMode:'guest'};
beforeEach(()=>vi.stubGlobal('AirwaveNative',guest));
afterEach(()=>{
  cleanup();requestSources('');readyMemo.clear();localStorage.clear();
  favArtistsStore.reset();vi.restoreAllMocks();vi.unstubAllGlobals();
});

it('starts both grids and the queue with server-verified songs before a tap, without a lookup',async()=>{
  const first=await Store.open(new MemoryBackend());
  const data=offer(1000);
  await installGuestStart(first,data);
  const queue=first.get<RecResult>('last_result')!.items;
  expect(queue.map(x=>x.track.key)).toEqual(data.queue.map(t=>t.key));
  expect(first.seeds()).toEqual([]);
  expect(first.feedback()).toEqual([]);
  expect([...data.queue,...data.quick,...data.artists].every(t=>queueAudio.readyUrl(t)===source(t))).toBe(true);
  const onPick=vi.fn();
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={queue}
    heard={new Set()} blocked={new Set()} onPick={onPick} playingKey={null}/>);
  const quick=within(screen.getByRole('region',{name:'Quick picks'}));
  const artists=within(screen.getByRole('region',{name:'New from favorite artists'}));
  expect(quick.getAllByRole('button',{name:/^Play /})).toHaveLength(9);
  expect(artists.getAllByRole('button',{name:/^Play /})).toHaveLength(9);
  fireEvent.click(quick.getAllByRole('button',{name:/^Play /})[0]!);
  fireEvent.click(artists.getAllByRole('button',{name:/^Play /})[0]!);
  expect(onPick.mock.calls).toEqual([[data.quick[0]],[data.artists[0]]]);
});

it('fills missing tiles from ready queue rows and excludes invalid or unconfirmed sources',async()=>{
  const store=await Store.open(new MemoryBackend());
  const data=offer();
  data.sources=data.sources.slice(0,22);
  data.sources[0]![1]='file:///private';
  await installGuestStart(store,data);
  const tracks=store.get<RecResult>('last_result')!.items;
  expect(tracks).toHaveLength(21);
  expect(tracks[0]?.track.key).toBe('dz:2');
  const {quick,artists}=guestPicks()!;
  expect(quick).toHaveLength(9);
  expect(artists).toHaveLength(9);
  expect(new Set([...quick,...artists].map(t=>t.key)).size).toBe(18);
});

it('rescues a zero-loaded automatic guest queue without adding taste or losing earlier rows',async()=>{
  const db=new MemoryBackend(),store=await Store.open(db);
  await store.put('last_result',{items:[{track:song(99)}],phase:'final'});
  const old=vi.spyOn(readyMemo,'size').mockReturnValue(0);
  try { await installGuestStart(store,offer()); } finally { old.mockRestore(); }
  expect(store.get<RecResult>('last_result')!.items.at(-1)?.track.key).toBe('dz:99');
  expect(guestPicks()?.artists).toHaveLength(9);
  expect(store.feedback()).toEqual([]);
  expect(store.peek('favourite_artists')).toBeUndefined();
  expect(store.peek('mood_manual')).toBeUndefined();
  await store.flush();
  await installGuestStart(await Store.open(db),offer());
  expect(guestPicks()?.quick).toHaveLength(9);
});
it('repairs an iPad visit recorded before the offer arrived, without auto-clearing the fresh result',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('guest_start_seen',true);
  await store.put('last_result',{items:[{track:song(9999)}],phase:'final'});
  localStorage.setItem('airwave.audioStoppedAt',String(Date.now()-7_200_000));
  await installGuestStart(store,offer(115));
  const rows=store.get<RecResult>('last_result')!.items;
  expect(rows.at(-1)?.track.key).toBe('dz:9999');
  expect(rows.filter(r=>queueAudio.isReady(r.track))).toHaveLength(115);
  expect(localStorage.getItem('airwave.audioStoppedAt')).toBeNull();
  await store.put('last_result',{items:[{track:song(9999)}],phase:'final'});
  await installGuestStart(store,offer(115));
  expect(store.get<RecResult>('last_result')!.items).toHaveLength(1);
});

it('does not reorder a zero-loaded guest queue that contains a manual pick',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('guest_start_seen',true);
  const previous={items:[{track:song(9999),added:true}],phase:'final'};
  await store.put('last_result',previous);
  await installGuestStart(store,offer());
  expect(store.get('last_result')).toEqual(previous);
});

it('never replaces a returning guest queue, including one deliberately cleared',async()=>{
  const db=new MemoryBackend(),first=await Store.open(db);
  await first.put('last_result',{items:[{track:song(77)}]});
  await installGuestStart(first,offer());
  expect(first.get<RecResult>('last_result')!.items.map(x=>x.track.key)).toEqual(['dz:77']);
  expect(guestPicks()).toBeUndefined();
  first.drop('last_result');
  await first.flush();
  const second=await Store.open(db);
  await installGuestStart(second,offer());
  expect(second.peek('last_result')).toBeUndefined();
});

it('preserves guest taste, mood, saved playlists and settings on subsequent visits',async()=>{
  const db=new MemoryBackend(),first=await Store.open(db);
  await installGuestStart(first,offer(21));
  await first.put('settings',{popularity:0.29,newness:0.8});
  await first.put('playlists',[{id:'mine',name:'My songs'}]);
  await first.put('mood_manual',{locked:true});
  await first.addFeedback('my-event','dz:1','like','artist',{...song(1)},null);
  await first.flush();
  const second=await Store.open(db);
  await installGuestStart(second,offer(3));
  expect(second.get<RecResult>('last_result')!.items).toHaveLength(21);
  expect(second.get('settings')).toEqual({popularity:0.29,newness:0.8});
  expect(second.get('playlists')).toEqual([{id:'mine',name:'My songs'}]);
  expect(second.get('mood_manual')).toEqual({locked:true});
  expect(second.feedback()).toEqual(first.feedback());
});

it('skips signed-in sessions, existing seeds and first visits without an offer',async()=>{
  const store=await Store.open(new MemoryBackend());
  vi.stubGlobal('AirwaveNative',{...guest,linked:true,hubMode:'account-test'});
  await installGuestStart(store,offer());
  expect(store.peek('last_result')).toBeUndefined();
  vi.stubGlobal('AirwaveNative',guest);
  await store.setSeeds([{...song(21)}]);
  await installGuestStart(store,offer());
  expect(store.peek('last_result')).toBeUndefined();
  const empty=await Store.open(new MemoryBackend());
  await installGuestStart(empty);
  await installGuestStart(empty,offer());
  expect(empty.peek('last_result')).toBeUndefined();
});

it('rechecks previous guest files when the grant changed and trusts only new confirmations',()=>{
  const memo=new ReadyMemo();
  memo.remember(source(song(1)));
  memo.remember(source(song(2)));
  memo.save();
  const lib=new LocalLibrary({local:vi.fn(),start:vi.fn()},memo,true);
  expect(lib.status(source(song(1)))).toBe('unknown');
  expect(lib.status(source(song(2)))).toBe('unknown');
  lib.acceptGuestFiles([source(song(2))]);
  expect(lib.status(source(song(1)))).toBe('unknown');
  expect(lib.status(source(song(2)))).toBe('ready');
});

it('excludes local songs and personal metadata from the admin request',()=>{
  const t={...song(1),url:'file:///private',artwork:'https://example.org/art?private=1',personal:'private'};
  const payload=guestOffer({queue:[t,{...song(2),provider:'imported'} as unknown as Track],quick:[song(3)],artists:[song(4)]},
    track=>track.key===t.key?'https://example.org/private':source(track));
  expect(JSON.stringify(payload)).not.toContain('private');
  expect(payload.queue).toHaveLength(1);
  expect(payload.sources).toEqual([['dz:3',source(song(3))],['dz:4',source(song(4))]]);
});

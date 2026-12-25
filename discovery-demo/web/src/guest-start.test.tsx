// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import type {RecResult,Track} from './api';
import {QuickPicks} from './QuickPicks';
import {guestOffer,guestPicks,guestQueueReady,guestQueueItems,guestDiscoveryRequested,installGuestStart,temporaryGuest} from './engine/guest-start';
import * as idb from './engine/idb';
import { openLocalStore } from './engine/runtime';
import { LocalApi } from './engine/local-api';
import {MemoryBackend,Store} from './engine/store';
import {queueAudio} from './engine/queue-audio';
import {requestSources} from './engine/hub-sources';
import {readyMemo} from './engine/ready-memo';
import {localLibrary,LocalLibrary} from './engine/local-audio';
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

it('keeps a sparse guest on confirmed music without asking the catalog to fill the gaps',async()=>{
  const store=await Store.open(new MemoryBackend());
  const quick=songs(400,5);
  await installGuestStart(store,{queue:[],quick,artists:[],sources:quick.map(t=>[t.key,source(t)])});
  const queue=store.get<RecResult>('last_result')!.items;
  expect(queue.map(r=>r.track.key)).toEqual(quick.map(t=>t.key));
  expect(guestQueueReady()).toBe(true);
  expect(guestPicks()?.quick).toHaveLength(3);
  expect(guestPicks()?.artists).toHaveLength(2);
  const onPick=vi.fn();
  const artist=vi.spyOn((await import('./api')).api,'artist');
  const unknown={...queue[0]!,track:song(8001)};
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={[unknown,...queue]}
    heard={new Set()} blocked={new Set(['dz:402'])} onPick={onPick} playingKey={null}/>);
  fireEvent.click(screen.getByRole('button',{name:'Refresh Quick picks'}));
  fireEvent.click(screen.getByRole('button',{name:'Refresh New from favorite artists'}));
  const buttons=screen.getAllByRole('button',{name:/^Play /});
  expect(buttons).toHaveLength(4);
  for(const b of buttons)fireEvent.click(b);
  expect(new Set(onPick.mock.calls.map(([t])=>t.key))).toEqual(new Set(['dz:400','dz:401','dz:403','dz:404']));
  expect(artist).not.toHaveBeenCalled();
  vi.spyOn(localLibrary,'verified').mockReturnValue(false);
  expect(guestQueueReady()).toBe(false);
  await installGuestStart(store);
  expect(guestQueueReady()).toBe(false);
});

it('rotates verified guest picks without changing the other shelf or the Discover queue',async()=>{
  const db=new MemoryBackend(),store=await Store.open(db),data=offer(24);
  await installGuestStart(store,data);
  const queue=store.get<RecResult>('last_result')!.items;
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={queue}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null}/>);
  fireEvent.click(screen.getByRole('button',{name:'Refresh Quick picks'}));
  expect(guestPicks()?.quick).toEqual(data.queue.slice(0,9));
  expect(guestPicks()?.artists).toEqual(data.artists);
  await store.flush();
  const reopened=await Store.open(db);
  await installGuestStart(reopened,data);
  expect(guestPicks()?.quick).toEqual(data.queue.slice(0,9));
  expect(guestPicks()?.artists).toEqual(data.artists);
  expect(reopened.peek<RecResult>('last_result')?.items).toEqual(queue);
});

it('projects a legacy 372-song guest queue to verified rows without rewriting retained choices',async()=>{
  const store=await Store.open(new MemoryBackend());
  const automatic=songs(1,372).map((track,i)=>({track,rank:i+1}));
  const rows=[...automatic.slice(200),...automatic.slice(0,200)];
  await store.put('guest_start_seen','installed');
  await store.put('last_result',{phase:'final',items:rows});
  const data=offer(115);
  await installGuestStart(store,{...data,quick:[],artists:[],sources:data.sources.slice(0,115)});
  const current=store.peek<RecResult>('last_result')!.items;
  expect(current).toEqual(rows);
  const visible=guestQueueItems(current);
  expect(visible.map(r=>r.track.key)).toEqual(data.queue.map(t=>t.key));
  expect(visible.map(r=>r.rank)).toEqual(visible.map((_,i)=>i+1));
  expect(guestQueueReady()).toBe(true);
  expect(guestQueueReady(new Set(data.queue.slice(1).map(t=>t.key)),'dz:1')).toBe(false);
  const manual=[{...current[1]!,added:true},{...current[2]!,found:'custom' as const},current[3]!,
    {...current[4]!,queuedAfter:current[3]!.track.key},{...current[5]!,pickedFirst:true}];
  const newPick={...current[0]!,track:song(9001)};
  guestDiscoveryRequested();
  expect(guestQueueReady()).toBe(false);
  expect(guestQueueItems([...manual,...current.slice(5),newPick]).map(r=>r.track.key))
    .toEqual([...manual,...visible,newPick].map(r=>r.track.key));
  expect(store.peek<RecResult>('last_result')!.items).toEqual(rows);
});

it('accepts a disjoint replacement once but does not restore a removal from the same offer',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('guest_start_seen','installed');
  await store.put('guest_start_grids',{quick:['dz:9901'],artists:['dz:9902']});
  await store.put('last_result',{phase:'final',items:[{track:song(9901)}]});
  const data=offer(3);
  await installGuestStart(store,data);
  const current=store.peek<RecResult>('last_result')!.items;
  expect(guestQueueItems(current).map(r=>r.track.key)).toEqual(['dz:1','dz:2','dz:3']);
  const removed={phase:'final',items:[{track:song(9901)}]};
  await store.put('last_result',removed);
  await installGuestStart(store,data);
  expect(store.peek('last_result')).toEqual(removed);
  expect(guestQueueReady()).toBe(false);
});

it.each(['kept','cleared','playlist','linked'])('leaves returning %s guest queues unchanged',async mode=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('guest_start_seen',mode==='kept'||mode==='cleared'?mode:'installed');
  if(mode==='playlist')await store.put('queue_playlist',{id:'mine'});
  if(mode==='linked')await store.put('hub_cursor_v1',{library:'mine'});
  await store.put('last_result',{phase:'final',items:[{track:song(9900)},{track:song(1)}]});
  await installGuestStart(store,offer());
  const old=store.peek<RecResult>('last_result')!.items;
  expect(guestQueueItems(old)).toBe(old);
  expect(guestQueueReady()).toBe(false);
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

it('skips signed-in sessions and existing seeds, and retries a previously empty guest offer',async()=>{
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
  expect(empty.peek('last_result')).toBeUndefined();
  await installGuestStart(empty,{queue:[],quick:[],artists:[],sources:[]});
  expect(empty.peek('guest_start_seen')).toBeUndefined();
  await installGuestStart(empty,offer());
  expect(empty.peek<RecResult>('last_result')?.items).toHaveLength(24);
});

it('restores a previously blank Safari guest and ignores unrelated hints from an expired cookie',async()=>{
  for (const previous of [false,true]) {
    const store=await Store.open(new MemoryBackend());
    await store.put('guest_start_seen',true);
    await store.put('playlists',[]);
    if (previous) await store.put('last_result',{items:[{track:song(9988)}],phase:'final'});
    readyMemo.remember(source(song(9999)));
    readyMemo.save();
    await installGuestStart(store,offer(115));
    const rows=store.get<RecResult>('last_result')!.items;
    expect(rows.slice(0,115).every(row=>queueAudio.isReady(row.track))).toBe(true);
    expect(rows.length).toBe(previous?116:115);
    expect(store.feedback()).toHaveLength(0);
  }
});

it('never repopulates a guest who explicitly cleared a queue before sharing became available',async()=>{
  const db=new MemoryBackend(),store=await Store.open(db);
  await store.put('last_result',{items:[{track:song(9001)}],phase:'final'});
  const api=new LocalApi({store,encoder:null,port:{request:async()=>{throw Error('No network')}}});
  expect((await api.handle('POST','/api/queue/clear',{})).status).toBe(200);
  await store.flush();
  const reopened=await Store.open(db);
  await installGuestStart(reopened,offer());
  expect(reopened.peek('last_result')).toBeUndefined();
});

it('expands an older 103-row guest queue with four shared matches to all 115 ready songs once',async()=>{
  const db=new MemoryBackend(),store=await Store.open(db);
  const rows=[...songs(1,4),...songs(9001,99)].map((track,i)=>({track,added:i===1,rank:i+1}));
  await store.put('last_result',{items:rows,phase:'final'});
  await store.put('guest_start_seen',true);
  await store.put('guest_start_grids',{quick:['dz:1'],artists:null});
  await store.put('settings',{newness:0.2});
  await store.addFeedback('like','dz:1','like','Artist 1',{...song(1)},null);
  await installGuestStart(store,offer(115));
  const loaded=store.get<RecResult>('last_result')!.items;
  expect(loaded.slice(0,103)).toEqual(rows);
  expect(loaded).toHaveLength(214);
  expect(loaded.filter(r=>queueAudio.isReady(r.track))).toHaveLength(115);
  expect(guestPicks()?.artists).toEqual([]);
  expect(store.peek('settings')).toEqual({newness:0.2});
  expect(store.feedback()).toHaveLength(1);
  await store.put('last_result',{items:loaded.slice(0,-1),phase:'final'});
  await store.flush();
  const reopened=await Store.open(db);
  await installGuestStart(reopened,offer(115));
  expect(reopened.get<RecResult>('last_result')!.items).toHaveLength(213);
});

it('leaves overlapping automatic rows in place while adding the other ready songs and both grids',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('guest_start_seen',true);
  await store.put('last_result',{phase:'final',items:[{track:song(7)},{track:song(2)}]});
  await installGuestStart(store,offer());
  const items=store.get<RecResult>('last_result')!.items;
  expect(items).toHaveLength(24);
  expect(items.slice(0,2).map(r=>r.track.key)).toEqual(['dz:7','dz:2']);
  expect(guestPicks()?.quick).toHaveLength(9);
  expect(guestPicks()?.artists).toHaveLength(9);
});

it('keeps guest removals excluded and does not append starter rows to a selected playlist',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.addFeedback('dislike','dz:1','dislike','Artist 1',{...song(1)},null);
  await store.addFeedback('hide','dz:2','hide','Artist 2',{...song(2)},null);
  await store.put('last_result',{items:[{track:song(991)}],phase:'final'});
  await store.put('queue_playlist',{id:'my-list'});
  await installGuestStart(store,offer(4));
  expect(store.get<RecResult>('last_result')!.items).toHaveLength(1);
  store.drop('queue_playlist');
  await installGuestStart(store,offer(4));
  expect(store.get<RecResult>('last_result')!.items.map(r=>r.track.key)).toEqual(['dz:991','dz:3','dz:4']);
});

it('runs the private guest queue in memory if IndexedDB is denied without replacing persistent storage',async()=>{
  const open=vi.spyOn(idb,'openIdbBackend').mockRejectedValue(new Error('Storage denied'));
  const session=await openLocalStore();
  expect(temporaryGuest).toBe(true);
  await installGuestStart(session,offer());
  expect(session.peek<RecResult>('last_result')?.items).toHaveLength(24);
  expect(open).toHaveBeenCalledTimes(1);
  vi.stubGlobal('AirwaveNative',{docker:false,linked:false});
  await expect(openLocalStore()).rejects.toThrow('Storage denied');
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

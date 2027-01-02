// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryBackend, Store } from './store';
import { exchange, syncHub } from './hub-sync';
import { readOrder } from './linked-order';
import { plannedTracks, playbackHistory, committedRows, publishWindow, sharedWindow, validWindow, windowKeys } from './shared-preload';
import { requestSources } from './hub-sources';
import { LocalApi } from './local-api';
import { carQueueSnapshot } from './service-sync';
import { songFromTrack } from './media-native';
import { rememberStarted } from './shuffle-order';
import type { HttpPort } from './net';
import * as downloads from './downloads';

vi.mock('./radio-library',()=>({beginRadioSync:async()=>undefined}));
const {State}=createRequire(import.meta.url)('../../../../docker-container/state.cjs');
const blank={feedback:[],deleted:[],conflicts:[],records:{}};
const result=(...keys:string[])=>({items:keys.map((key,i)=>({rank:i+1,track:{key,title:key,artist:'fixture'}}))});
const queue=(...keys:string[])=>({seeds:[],result:result(...keys),playlist:null});
const order=(s:Store)=>s.get<ReturnType<typeof result>>('last_result')?.items.map(row=>row.track.key);
const open=()=>Store.open(new MemoryBackend());
afterEach(()=>{requestSources('');vi.restoreAllMocks();localStorage.clear()});

it('discards a sync response that lands after a library switch',async()=>{
  const store=await open();
  vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>{
    if(action==='info')return {connected:true,web:true,library:'old'};
    requestSources('new');
    return {...blank,rev:2,queueRev:2,records:{queue:queue('from-old-library')},
      preloadWindow:{keys:['from-old-library'],current:null,target:1,ready:1,orderVersion:0,queueRev:2}};
  });
  await expect(syncHub(store)).rejects.toThrow('Music server link changed');
  expect(order(store)).toBeUndefined();
  expect(sharedWindow('old')).toBeNull();
});

it('commits the same ordered window to three clients with different cache contents and a changed playhead',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-window-'));
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const {queueSources}=createRequire(import.meta.url)('../../../../docker-container/queue-sources.cjs');
  const keys=Array.from({length:85},(_,i)=>'song-'+i);
  const tracks=keys.map((key,i)=>({key,title:'Recording '+i,artist:'Fixture',provider:'deezer',platform_id:String(i)}));
  const [phone,desktop,browser]=await Promise.all([open(),open(),open()]);
  await phone.put('last_result',{items:tracks.map((track,i)=>({track,rank:i+1}))});
  await phone.put('settings',{preload_target:'count',preload_count:55});
  const serverFiles=new Map(keys.slice(1,15).map((key,i)=>[key,'https://soundcloud.com/fixture/song-'+i]));
  vi.spyOn(downloads,'hubRequest').mockImplementation(async (action,data)=>{
    if(action==='info')return {connected:true,web:true,library:server.library,preload:true};
    if(action!=='sync')throw Error('Unexpected request');
    const reply=server.sync(data);
    return queueSources(server,data,reply,()=>true,[...serverFiles],{windowLimit:80});
  });
  const sync=async(s:Store)=>{
    requestSources('');
    const status=await syncHub(s);
    const plan=sharedWindow(server.library);
    expect(plan).toBeTruthy();
    expect(validWindow(plan!,status.queueRev,readOrder(server.library).version)).toBe(true);
    expect(plannedTracks(plan,[...tracks].reverse())?.map(t=>t.key)).toEqual(windowKeys(plan!));
    expect(plannedTracks(plan,[],null)).toBeNull();
    expect(plannedTracks(plan,tracks,'new-selection')).toBeNull();
    return plan!;
  };
  for(const device of [phone,desktop,browser]){
    const plan=await sync(device);
    expect(order(device)).toEqual(keys);
    expect(windowKeys(plan)).toEqual(keys.slice(0,55));
    expect(plan).toMatchObject({target:55,ready:14});
  }
  server.db.prepare("INSERT OR REPLACE INTO meta(id,value) VALUES('listening_handoff_v1',?)")
    .run(JSON.stringify({key:keys[17],positionMs:700,updatedAt:Date.now(),playing:false,heard:keys.slice(0,17)}));
  for(const device of [browser,phone,desktop]){
    const plan=await sync(device);
    expect(windowKeys(plan)).toEqual(keys.slice(17,72));
    expect(plan.ready).toBe(0);
    expect(sharedWindow('other-library')).toBeNull();
  }
});

it('projects the shared window before slicing a 2020-row Android Auto queue, without changing the stored order',()=>{
  requestSources('bridge');
  const tracks=Array.from({length:2020},(_,n)=>({key:'row'+n,title:'Fixture',artist:'Test'}));
  const keys=tracks.slice(250).reverse().map(t=>t.key);
  publishWindow('bridge',{current:null,keys,target:1770,ready:1713,queueRev:3,orderVersion:0});
  const snapshot=(discover:boolean)=>carQueueSnapshot('bridge',tracks as never,t=>songFromTrack(t,false),new Set(),false,discover);
  expect(snapshot(true).linkedQueue.map(s=>s.id)).toEqual(keys.slice(0,500));
  expect(snapshot(false).linkedQueue.map(s=>s.id)).toEqual(tracks.slice(0,500).map(t=>t.key));
  expect(tracks[0]!.key).toBe('row0');
  publishWindow('bridge',{current:'row900',keys:['row901','row902'],target:3,ready:0,queueRev:3,orderVersion:0});
  expect(snapshot(true).linkedQueue.slice(0,3).map(s=>s.id)).toEqual(['row900','row901','row902']);
});

it('keeps queue Play, cue order and background delivery together despite stale device starts',()=>{
  const rows=result('old','second','first','third','fourth').items;
  const heard=new Set(['old','first','second','third']);
  const keys=['first','second','third'];
  const history=playbackHistory(heard,keys);
  const delivery=committedRows(rows,keys);
  expect(delivery.filter(r=>!history.has(r.track.key)).map(r=>r.track.key)).toEqual([...keys,'fourth']);
  expect([...playbackHistory(heard,keys,new Set(['second']))]).toEqual(['old','second']);
  expect([...heard]).toEqual(['old','first','second','third']);
  expect(rows[0]?.track.key).toBe('old');
  expect(committedRows(rows,['first','absent'])).toBe(rows);
  expect(committedRows(rows,[])).toBe(rows);
});

it('does not let old phone starts reorder an acknowledged Discover window on Android Auto',()=>{
  requestSources('bridge');
  const tracks=result('first','second','third','past').items.map(row=>row.track);
  const feedback=new Set(['first','second','past']);
  rememberStarted('third');
  const bridge=()=>carQueueSnapshot('bridge',tracks as never,t=>songFromTrack(t,false),feedback,false,true);
  const plan={current:null,keys:['first','second','third'],target:3,ready:1,queueRev:4,orderVersion:0};
  publishWindow('bridge',plan);
  expect(bridge().linkedQueue.filter(s=>!s.heard).map(s=>s.id)).toEqual(plan.keys);
  expect(bridge().linkedQueue.find(s=>s.id==='past')?.heard).toBe(true);
  expect([...feedback]).toEqual(['first','second','past']);
  // With an incomplete projection the phone still enforces its own history.
  publishWindow('bridge',{...plan,keys:['first','second','absent']});
  expect(bridge().linkedQueue.every(s=>s.heard)).toBe(true);
});

it('keeps the same 50 unheard recordings across phone, Windows and web after offline listening and refill',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-unheard-'));
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const {queuePlan,queueUnheard}=createRequire(import.meta.url)('../../../../docker-container/linked-queue.cjs');
  const backend=new MemoryBackend();
  const phone=await Store.open(backend), windows=await open(), web=await open();
  const sync=(s:Store)=>exchange(s,server.library,async d=>server.sync(d));
  const songs=Array.from({length:53},(_,i)=>({
    track:{key:'dz:'+i,title:'Song '+i,artists:['Artist'],provider:'deezer',platform_id:String(i)},
    playback:{preview:'https://cdn.example/'+i+'.mp3',embed:null,open:[]},
  }));
  await phone.put('last_result',{items:songs.slice(0,52)});
  for(const s of [phone,windows,web])await sync(s);
  // All three started on the same queue. Two listeners wrote independently
  // while the phone was offline. A reconnect must retain all three events.
  const listen=(s:Store,i:number,kind:string)=>s.addFeedback('event-'+i,'dz:'+i,kind,'Artist',songs[i]!.track,20);
  await listen(phone,0,'partial');
  await listen(windows,1,'complete');
  await listen(web,2,'skip');
  await sync(windows);
  await sync(web);
  const reopened=await Store.open(backend);
  await sync(reopened);
  expect(queueUnheard(server.db,queuePlan(server.db,Date.now()))).toBe(49);
  await sync(windows);
  await windows.put('last_result',{items:songs});
  const revision=(await sync(windows)).queueRev;
  const expected=songs.slice(3).map(r=>r.track.key);
  for(const store of [reopened,windows,web]){
    expect(await sync(store)).toMatchObject({queueRev:revision,conflicts:[]});
    const api=new LocalApi({store,port:{} as HttpPort,encoder:null});
    const heard=api.heardQueueKeys();
    expect(api.unheardQueueCount()).toBe(50);
    expect(order(store)?.filter(k=>!heard.has(k))).toEqual(expected);
  }
  expect(queueUnheard(server.db,queuePlan(server.db,Date.now()))).toBe(50);
});

it('reconciles a 326-song Docker shuffle after a lost reply, then restores it for Android Auto',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-car-'));
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const backend=new MemoryBackend();
  const phone=await Store.open(backend);
  const keys=Array.from({length:326},(_,i)=>'track-'+i);
  await phone.put('last_result',result(...keys));
  const initial=await exchange(phone,server.library,async d=>server.sync(d));
  const shuffled=[...keys].reverse();
  const send=vi.spyOn(downloads,'hubRequest').mockImplementation(async (action,data)=>{
    if(action==='info')return {connected:true,library:server.library};
    return server.sync(data);
  });
  server.sync({library:server.library,since:initial.rev,queueBaseRev:initial.queueRev,
    changes:{},events:[],queueOrder:{version:0,keys:shuffled}});
  await phone.put('last_result',result(...keys,'tap'));
  await expect(exchange(phone,server.library,async d=>{
    server.sync(d);
    throw Error('timeout');
  })).rejects.toThrow('timeout');
  const store=await Store.open(backend);
  const local=new LocalApi({store,port:{request:async()=>{throw Error('Offline')}} as HttpPort,encoder:null});
  await syncHub(store);
  expect(send).toHaveBeenCalledWith('sync',expect.objectContaining({queueBaseRev:initial.queueRev}));
  await store.addFeedback('a','track-4','skip','artist',null,0);
  await store.addFeedback('b','track-5','complete','artist',null,60);
  rememberStarted('track-6');
  localStorage.setItem('airwave.session-cleared', JSON.stringify(['track-5'])); // stale pre-upgrade reset
  const tracks=local.linkedQueueTracks(readOrder(server.library).keys);
  const snapshot=carQueueSnapshot(server.library,tracks,t=>songFromTrack(t,false),local.heardQueueKeys(),false);
  expect(snapshot.linkedShuffle).toBe(true);
  expect(snapshot.linkedQueue.map(t=>t.id)).toEqual([...shuffled,'tap']);
  expect(snapshot.linkedQueue.filter(t=>t.heard).map(t=>t.id)).toEqual(['track-6','track-5','track-4']);
});

it('marks history for ordered Discover even with shuffle off',()=>{
  localStorage.setItem('jplay.queue-order.one',JSON.stringify({version:2,keys:[]}));
  const tracks=result('heard','new').items.map(r=>r.track);
  const snapshot=carQueueSnapshot('one',tracks as never,t=>songFromTrack(t,false),new Set(['heard']),false,true);
  expect(snapshot.linkedDiscover).toBe(true);
  expect(snapshot.linkedShuffle).toBe(false);
  expect(snapshot.linkedQueue.filter(t=>!t.heard).map(t=>t.id)).toEqual(['new']);
});

it('keeps fresh rows reachable beyond 500 played rows on Android Auto',()=>{
  const keys=Array.from({length:520},(_,i)=>'k'+i);
  localStorage.setItem('jplay.queue-order.one',JSON.stringify({version:2,keys:keys.slice(0,500)}));
  const tracks=result(...keys).items.map(r=>r.track);
  const snapshot=carQueueSnapshot('one',tracks as never,t=>songFromTrack(t,false),new Set(keys.slice(0,500)),false);
  expect(snapshot.linkedQueue).toHaveLength(500);
  expect(snapshot.linkedQueue.map(s=>s.id)).toEqual(keys.slice(20));
  expect(snapshot.linkedQueue.filter(s=>!s.heard).map(s=>s.id)).toEqual(keys.slice(500));
});

it('stages a seed-only shared playlist and distinguishes an unset order from shuffle off',async()=>{
  const store=await open();
  const local=new LocalApi({store,port:{} as HttpPort,encoder:null});
  await store.setSeeds([{key:'a',title:'A'},{key:'b',title:'B'}]);
  await store.put('queue_playlist',{id:'fixture',name:'List'});
  const snapshot=()=>carQueueSnapshot('one',local.linkedQueueTracks([]),t=>songFromTrack(t,false),new Set(['a']),false);
  expect(snapshot().linkedQueue.map(s=>s.id)).toEqual(['a','b']);
  expect(snapshot()).not.toHaveProperty('linkedShuffle');
  localStorage.setItem('jplay.queue-order.one',JSON.stringify({version:2,keys:[]}));
  expect(snapshot().linkedShuffle).toBe(false);
  expect(snapshot().linkedQueue.some(t=>t.heard)).toBe(false);
});

it('inserts a phone tap into the queue Docker just changed during the device storage check',async()=>{
  let hold=false, release!:()=>void;
  const paused=new Promise<void>(r=>{release=r});
  const store=await Store.open(new MemoryBackend(),{freeFloor:1,freeBytes:async()=>{
    if(hold){hold=false;await paused}
    return 1e9;
  }});
  const api=new LocalApi({store,port:{} as HttpPort,encoder:null});
  await store.put('last_result',result('old','anchor'));
  hold=true;
  const tap=api.handle('POST','/api/queue/add',{item:result('tap').items[0],after:'anchor'});
  await store.applyLinkedQueue(queue('anchor','docker'),'one',()=>true);
  release();
  expect((await tap).status).toBe(200);
  expect(order(store)).toEqual(['anchor','tap','docker']);
});

it('links to a blank server then keeps queue changes moving both directions across a mood conflict and a restart',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-reconcile-'));
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const backend=new MemoryBackend();
  const phone=await open(), browser=await Store.open(backend);
  const sync=(s:Store)=>exchange(s,server.library,async d=>server.sync(d));
  await phone.put('last_result',result('a','b','c'));
  await phone.put('mood_manual',{names:['initial']});
  const initial=await sync(phone);
  expect(initial.queueRev).toBeGreaterThan(0);
  await sync(browser);
  expect(order(browser)).toEqual(['a','b','c']);
  await phone.put('mood_manual',{names:['phone']});
  await browser.put('mood_manual',{names:['browser']});
  await phone.put('last_result',result('a','x','b','c'));
  await browser.put('last_result',result('a','c','y'));
  await sync(phone);
  const merged=await sync(browser);
  expect(merged).toMatchObject({conflicts:['mood_manual'],queueChanged:true,changed:true});
  expect(merged.queueRev).toBeGreaterThan(merged.rev);
  expect(order(browser)).toEqual(['a','x','c','y']);
  const again=await Store.open(backend);
  await exchange(again,server.library,async d=>{
    expect(d.since).toBe(initial.rev);
    expect(d.queueBaseRev).toBe(merged.queueRev);
    expect(d.changes).toEqual({mood_manual:{names:['browser']}});
    return server.sync(d);
  });
  await again.put('last_result',result('x','a','c','y'));
  expect((await sync(again)).conflicts).toEqual(['mood_manual']);
  await sync(phone);
  expect(order(phone)).toEqual(['x','a','c','y']);
  expect(phone.get('mood_manual')).toEqual({names:['phone']});
  expect(again.get('mood_manual')).toEqual({names:['browser']});
});

it('upgrades a .145 cursor, discards a stale snapshot and never borrows a base from another pairing',async()=>{
  const store=await open();
  await store.put('last_result',result('old'));
  await exchange(store,'one',async()=>({...blank,rev:4}));
  await exchange(store,'one',async d=>{
    expect(d).toMatchObject({since:4,queueBaseRev:0,changes:{}});
    return {...blank,rev:8,queueRev:6,records:{queue:queue('correct')}};
  });
  expect(order(store)).toEqual(['correct']);
  await expect(exchange(store,'one',async()=>({...blank,rev:10,queueRev:5,records:{queue:queue('old')}}))).rejects.toThrow('Invalid queue revision');
  expect(order(store)).toEqual(['correct']);
  await exchange(store,'two',async d=>{
    expect(d).toMatchObject({since:0,queueBaseRev:0,changes:{queue:queue('correct')}});
    return {...blank,rev:2,queueRev:2};
  });
});

it('keeps a newer server queue when an old clear was rejected without another reset',async()=>{
  const store=await open();
  await store.put('hub_queue_clear',{library:'one'});
  await store.put('hub_queue_empty','one');
  await exchange(store,'one',async d=>{
    expect(d.queueCleared).toBe(true);
    return {...blank,rev:9,queueRev:9,queueClearRejected:true,records:{queue:queue('newer')}};
  });
  expect(order(store)).toEqual(['newer']);
  expect(store.peek('hub_queue_clear')).toBeUndefined();
  expect(store.peek('hub_queue_empty')).toBeUndefined();
  await exchange(store,'one',async d=>{
    expect(d).toMatchObject({queueCleared:false,queueBaseRev:9,changes:{}});
    return {...blank,rev:9,queueRev:9};
  });
});

it('retries an edit during a remote update from the original acknowledged base without dropping the tap',async()=>{
  const store=await open();
  await exchange(store,'one',async()=>({...blank,rev:3,queueRev:3,records:{queue:queue('a')}}));
  let count=0;
  vi.spyOn(downloads,'hubRequest').mockImplementation(async(action,data)=>{
    if(action==='info')return {connected:true,library:'one'};
    expect(data).toMatchObject({queueBaseRev:3});
    if(!count++){
      await store.put('last_result',result('a','tap'));
      return {...blank,rev:4,queueRev:4,records:{queue:queue('a','peer')}};
    }
    expect(data).toMatchObject({changes:{queue:queue('a','tap')}});
    return {...blank,rev:5,queueRev:5,records:{queue:queue('a','tap','peer')}};
  });
  expect(await syncHub(store)).toMatchObject({changed:true,queueRev:5,conflicts:[]});
  expect(count).toBe(2);
  expect(order(store)).toEqual(['a','tap','peer']);
});

it('applies shuffle and playlist seeds to the Android cache even when a separate field conflicts',async()=>{
  const store=await open();
  const api=new LocalApi({store,port:{request:async()=>{throw Error('Network disabled')}} as HttpPort,encoder:null});
  const committed:string[][]=[];
  api.onQueueCommit=tracks=>committed.push(tracks.map(t=>t.key));
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  try {
    vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>action==='info'?{connected:true,library:'one'}:{
      ...blank,rev:6,queueRev:4,conflicts:['playlist:test'],queueOrder:{version:2,keys:['second','seed','first']},
      records:{queue:{...queue('first','second'),seeds:[{key:'seed',title:'seed title',artist:'fixture',emphasis:1}],playlist:{id:'pl',name:'fixture'}}},
    });
    expect(await api.handle('POST','/api/hub/sync')).toMatchObject({status:200,body:{queueChanged:true,queueRev:4,conflicts:['playlist:test']}});
    expect(readOrder('one').version).toBe(2);
    expect(committed).toEqual([['second','seed','first']]);
  } finally {vi.unstubAllGlobals()}
});

it('retains diagnostics across a network failure only for the same pairing',async()=>{
  const store=await open();
  let online=false,library='one';
  const hub=vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>{
    if(action==='info')return {connected:true,library};
    if(!online)throw Error('Offline');
    return {...blank,rev:4,queueRev:0};
  });
  const events=['2026-12-24T14:00:00.000Z playback paused'];
  await expect(syncHub(store,undefined,false,{library,events})).rejects.toThrow('Offline');
  online=true;
  await syncHub(store);
  expect(hub.mock.calls.at(-1)?.[1]).toMatchObject({diagnostics:events});
  await syncHub(store);
  expect(hub.mock.calls.at(-1)?.[1]).not.toHaveProperty('diagnostics');
  online=false;
  await expect(syncHub(store,undefined,false,{library,events})).rejects.toThrow('Offline');
  library='two';online=true;
  await syncHub(store);
  expect(hub.mock.calls.at(-1)?.[1]).not.toHaveProperty('diagnostics');
});

it('projects the optional visible queue probe to a count and eight hex digits only',async()=>{
  const store=await open();
  const api=new LocalApi({store,port:{request:async()=>{throw Error('Network disabled')}} as HttpPort,encoder:null});
  const hub=vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>action==='info'?{connected:true,library:'one'}:{
    ...blank,rev:1,queueRev:0,
  });
  const send=(queueProbe:unknown)=>api.handle('POST','/api/hub/sync',{queueProbe});
  expect((await send({count:3,order:'1234ABCD',private:'do not relay'})).status).toBe(200);
  expect(hub.mock.calls.at(-1)?.[1]).toHaveProperty('queueProbe',{count:3,order:'1234abcd'});
  for(const probe of [{count:-1,order:'1234abcd'},{count:1.5,order:'1234abcd'},{count:3,order:'song-title'}]){
    expect((await send(probe)).status).toBe(200);
    expect(hub.mock.calls.at(-1)?.[1]).not.toHaveProperty('queueProbe');
  }
});

it('does not let a newer queue write persist ahead of a flush in progress',async()=>{
  const backend=new MemoryBackend();
  const store=await Store.open(backend);
  let release!:()=>void;
  const pause=new Promise<void>(r=>{release=r});
  const put=backend.put.bind(backend);
  vi.spyOn(backend,'put').mockImplementationOnce(async(...args)=>{await pause;await put(...args)});
  await store.put('last_result',result('old'));
  const first=store.flush();
  await store.put('last_result',result('new'));
  const second=store.flush();
  await Promise.resolve();
  release();
  await Promise.all([first,second]);
  expect(order(await Store.open(backend))).toEqual(['new']);
});

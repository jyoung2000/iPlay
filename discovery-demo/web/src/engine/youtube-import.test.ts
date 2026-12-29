import { BUILT_IN_ALGORITHM, createFrom } from './algorithms';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { buildFeedback2 } from './engine';
import { exchange } from './hub-sync';
import { recordingKey } from './identity';
import { LocalApi } from './local-api';
import { parsePlaylists } from './playlists';
import { MemoryBackend, Store } from './store';
import { importYouTubeMusic, type YouTubeBatch, type YouTubeCounts } from './youtube-import';

const song = {id:'abcDEF123_-', artist:'Example Artist - Topic', title:'First song', duration:123};
const next = {...song,id:'abcDEF123_2',title:'Second song'};
const key = recordingKey(song.title,['Example Artist']);
const list = {id:'PL_fixture-1',name:'Road trip',songs:[song,next,song]};
const empty = {playlists:0,songs:0,signals:0};
const route = '/api/import/youtube-music';
const time = new Date(Date.now()-3600_000).toISOString();
const local = (store:Store) => new LocalApi({store,encoder:null,port:{request:async()=>{throw Error('No network')}}});
afterEach(()=>vi.restoreAllMocks());

for(const playlists of [false,true])it('forgets one source across devices '+(playlists?'including playlists':'keeping playlists'),async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-forget-'));
  const {State}=createRequire(import.meta.url)('../../../../docker-container/state.cjs');
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const store=await Store.open(new MemoryBackend()),peer=await Store.open(new MemoryBackend());
  const engine=local(store);
  const sync=async()=>{for(const client of [store,peer])await exchange(client,server.library,async delta=>server.sync(delta))};
  const saved={id:'mine',name:'Road trip',created:10,entries:[{key,added:10}]};
  await store.put('playlists',[saved]);
  await engine.handle('POST',route,{type:'playlist',...list,mirror:true});
  await engine.handle('POST',route,{type:'history',songs:[{...song,time}]});
  await engine.handle('POST',route,{type:'likes',songs:[next]});
  await store.addFeedback('jplay',key,'star','example',null,0);
  await store.addFeedback('imp-sp-live-example',key,'qualified','example',null,30,undefined,{origin:'import:spotify'});
  await sync();
  expect(peer.feedback()).toHaveLength(4);
  const second=recordingKey(next.title,['Example Artist']);
  for(const copy of [store,peer])await copy.put('import_meta',{[key]:song,[second]:next});
  const remove='/api/import/remove';
  expect((await engine.handle('POST',remove,{source:'invalid',playlists:true})).status).toBe(400);
  expect((await engine.handle('POST',remove,{source:'youtube',playlists})).body)
    .toMatchObject({signals:2,playlists:Number(playlists)});
  await sync();
  for(const copy of [store,peer]){
    expect(copy.feedback().map(e=>e.event_id)).toEqual(['jplay','imp-sp-live-example']);
    expect(Object.keys(copy.get<Record<string,unknown>>('import_meta')!)).toEqual(playlists?[key]:[key,second]);
    expect(copy.get('settings')).toMatchObject({listening_targets:{youtube:[]},import_pauses:{youtube:playlists?'all':'history'}});
    expect(parsePlaylists(copy.get('playlists'))).toHaveLength(playlists?1:2);
    expect(parsePlaylists(copy.get('playlists'))).toContainEqual(saved);
    const held=copy.get<Record<string,unknown>>('list_tracks')!;
    expect(held[key]).toBeTruthy();
    expect(Object.keys(held)).toHaveLength(playlists?1:2);
  }
  expect((await local(peer).handle('POST',route,{type:'likes',songs:[song]})).status).toBe(409);
  expect((await local(peer).handle('POST',route,{type:'playlist',...list})).status).toBe(playlists?409:200);
  const listen={event_id:'imp-yt-live-late',key,kind:'qualified',ts:1234,origin:'import:youtube-music'};
  expect((await local(peer).handle('POST','/api/import/history',{events:[listen]})).body)
    .toMatchObject({recorded:0,duplicates:0,skipped:0,paused:1});
});

it('imports real preferences once with original history time and no current session, completion or star',async()=>{
  const backend = new MemoryBackend();
  const store = await Store.open(backend);
  const engine = local(store);
  const queue = {items:[{track:{key,title:song.title,artists:['Example Artist'],bpm:135,
    tags:[{name:'dance',label:'Dance',source:'Deezer',scope:'track',confidence:0.9}]}}]};
  await store.put('last_result',queue);
  const batch = vi.spyOn(api,'importYouTubeBatch').mockImplementation(async data=>{
    const response = await engine.handle('POST',route,data);
    expect(response.status).toBe(200);
    return response.body as YouTubeCounts;
  });
  const input = {history:[{...song,time},{...song,time}],likes:[song,song],playlists:[list]};
  expect(await importYouTubeMusic(input)).toEqual({playlists:1,songs:2,signals:2});
  expect(batch).toHaveBeenCalledTimes(3);
  expect(await importYouTubeMusic(input)).toEqual(empty);
  expect(store.get('last_result')).toEqual(queue);
  expect(store.seeds()).toEqual([]);
  expect(engine.heardQueueKeys().size).toBe(0);
  const reopened = await Store.open(backend);
  expect((await engine.handle('GET','/api/history/youtube-music')).body).toMatchObject({
    plays:[{id:key,title:song.title,artist:'Example Artist',at:Math.floor(Date.parse(time)/1000)*1000,
      imported:true,artwork:'https://i.ytimg.com/vi/'+song.id+'/hqdefault.jpg'}],
  });
  expect(reopened.feedback()).toMatchObject([
    {kind:'qualified',ts:Math.floor(Date.parse(time)/1000),key,origin:'import:youtube-music',listened:null,session:null,confidence:0.5},
    {kind:'keep',key,origin:'import:youtube-music',listened:null,session:null,confidence:0.8},
  ]);
  expect(local(reopened).tasteEvidenceForTest().informative).toBeGreaterThan(0);
  const feedback = buildFeedback2(reopened.feedback(),Date.now()/1000);
  expect(feedback.track[key]).toBeGreaterThan(0);
  expect(feedback.artist['example artist']).toBeGreaterThan(0);
});

it('keeps a namesake local playlist, saved file source, edits and removals on reimport',async()=>{
  const store = await Store.open(new MemoryBackend());
  const engine = local(store);
  const saved = {id:'local',name:'Road trip',created:10,entries:[{key,added:10}]};
  const file = {key,title:song.title,provider:'imported',url:'imported:local'};
  await store.putBatch([['playlists',[saved]],['list_tracks',{[key]:file}]]);
  const batch = {type:'playlist',...list};
  const added = await engine.handle('POST',route,batch);
  expect(added.body).toEqual({...empty,playlists:1,songs:2});
  const lists = parsePlaylists(store.get('playlists'));
  expect(lists[0]).toEqual(saved);
  expect(lists[1]!.id).toMatch(/^ytm-[0-9a-f]{64}$/);
  expect(lists[1]!.name).toBe('Road trip (YouTube Music)');
  expect(lists[1]!.entries.map(row=>row.key)).toEqual([key,recordingKey(next.title,['Example Artist'])]);
  expect(store.get<Record<string,unknown>>('list_tracks')![key]).toEqual(file);
  lists[1]!.name = 'Renamed';
  lists[1]!.entries.shift();
  await store.put('playlists',lists);
  expect((await engine.handle('POST',route,batch)).body).toEqual(empty);
  expect(store.get('playlists')).toEqual(lists);
});

it('shares saved playlist order, recording identity and listening signals with another device via Docker',async({onTestFinished})=>{
  const dir = mkdtempSync(join(tmpdir(),'jplay-yt-import-'));
  const {State} = createRequire(import.meta.url)('../../../../docker-container/state.cjs');
  const server = new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const source = await Store.open(new MemoryBackend());
  const peer = await Store.open(new MemoryBackend());
  const engine = local(source);
  await engine.handle('POST',route,{type:'playlist',...list});
  await engine.handle('POST',route,{type:'history',songs:[{...song,time}]});
  for (const client of [source,peer]) await exchange(client,server.library,async delta=>server.sync(delta));
  expect(peer.get('playlists')).toEqual(source.get('playlists'));
  expect(peer.get('list_tracks')).toEqual(source.get('list_tracks'));
  expect(peer.feedback()).toHaveLength(1);
  expect(peer.get('last_result')).toBeUndefined();
  expect((await local(peer).handle('POST',route,{type:'playlist',...list})).body).toEqual(empty);
  expect((await local(peer).handle('POST',route,{type:'history',songs:[{...song,time}]})).body).toEqual(empty);
  const event={event_id:'imp-yt-live-device',key,title:song.title,artist:'Example Artist',ts:Math.floor(Date.now()/1000),
    listened:30,kind:'qualified',origin:'import:youtube-music',confidence:0.7};
  const post=()=>engine.handle('POST','/api/import/history',{events:[event]});
  expect((await post()).body).toMatchObject({recorded:1});
  expect((await post()).body).toMatchObject({duplicates:1});
  await engine.handle('POST',route,{type:'playlist',...list,mirror:true});
  for (const client of [source,peer]) await exchange(client,server.library,async delta=>server.sync(delta));
  expect(peer.feedback()).toHaveLength(2);
  expect((await local(peer).handle('GET','/api/history/youtube-music')).body).toMatchObject({
    plays:[{id:key},{id:key,title:song.title,at:event.ts*1000}],
  });
  await engine.handle('POST',route,{type:'playlist',...list,mirror:true,songs:[next]});
  for (const client of [source,peer]) await exchange(client,server.library,async delta=>server.sync(delta));
  expect(parsePlaylists(peer.get('playlists'))[1]!.entries).toHaveLength(1);
});

it('validates untrusted metadata and cannot create invented listens or overwrite local hides',async()=>{
  const store = await Store.open(new MemoryBackend());
  const engine = local(store);
  const fake = {...song,url:'file:///bad',key:'fake',kind:'complete',origin:'queue',confidence:1};
  await store.addFeedback('hide',key,'hide','example artist',null,null);
  await engine.handle('POST',route,{type:'history',songs:[fake,{...fake,time:'invalid'},{...fake,time,id:'file:///bad'}]});
  expect(store.feedback()).toHaveLength(1);
  await engine.handle('POST',route,{type:'likes',songs:[fake]});
  expect(store.feedback()[1]).toMatchObject({kind:'keep',key,track:{provider:'ytmusic',url:'https://music.youtube.com/watch?v='+song.id}});
  expect(buildFeedback2(store.feedback(),Date.now()/1000).hidden.has(key)).toBe(true);
  expect((await engine.handle('POST',route,{type:'playlist',...list,id:'../bad'})).status).toBe(400);
  expect((await engine.handle('POST',route,{type:'likes',songs:Array(501).fill(song)})).status).toBe(400);
});

it('limits service messages and rejects a large playlist before sending a partial import',async()=>{
  const calls:YouTubeBatch[] = [];
  vi.spyOn(api,'importYouTubeBatch').mockImplementation(async batch=>{calls.push(batch);return empty});
  await expect(importYouTubeMusic({history:[],likes:[],playlists:[list,{...list,songs:Array(501).fill(song)}]})).rejects.toThrow('500');
  expect(calls).toHaveLength(0);
  await importYouTubeMusic({history:Array(2000).fill({...song,time}),likes:[],playlists:[]});
  expect(calls.map(batch=>batch.songs.length)).toEqual([500,500,500,500]);
});

it('mirrors reorder, removal and rename without modifying a manual import',async()=>{
  const store=await Store.open(new MemoryBackend());
  const engine=local(store);
  const write=(songs:typeof list.songs,name:string,mirror=true)=>engine.handle('POST',route,{type:'playlist',...list,songs,name,mirror});
  await write([song],'Manual',false);
  await write([song,next],'Road');
  await write([next,song],'Renamed');
  const lists=()=>parsePlaylists(store.get('playlists'));
  expect(lists()).toHaveLength(2);
  expect(lists()[0]?.name).toBe('Manual');
  expect(lists()[1]?.name).toBe('Renamed');
  expect(lists()[1]?.entries[1]?.key).toBe(key);
  expect((await write([next,song],'Renamed')).body).toEqual(empty);
  await write([],'Renamed');
  expect(lists()[1]?.entries).toEqual([]);
});

it('syncs opted-in live listening and the algorithm selection without losing either history',async({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-live-'));
  const require=createRequire(import.meta.url);
  const {State}=require('../../../../docker-container/state.cjs');
  const {phoneListens}=require('../../../../docker-container/youtube-watch.cjs');
  const server=new State(dir);
  onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
  const source=await Store.open(new MemoryBackend()),peer=await Store.open(new MemoryBackend());
  const ts=Math.floor(Date.now()/1000);
  const rows=['spotify','ytmusic'].map((source,index)=>({source,artist:'Example',title:'Song '+index,ts,
    id:'10000000-0000-4000-8000-00000000000'+index}));
  const submit=()=>phoneListens(server,{library:server.library,rows});
  submit();submit();
  const alt=createFrom(BUILT_IN_ALGORITHM,'Second','second');
  const targets={spotify:[alt.id],youtube:[BUILT_IN_ALGORITHM.id]};
  expect((await local(source).handle('PUT','/api/settings',{algorithms:[alt],listening_targets:targets})).status).toBe(200);
  for(const client of [source,peer]) await exchange(client,server.library,async delta=>server.sync(delta));
  expect(peer.get('settings')).toMatchObject({listening_targets:targets});
  const engine=local(peer);
  expect(peer.feedback()).toHaveLength(2);
  expect(engine.tasteRowsForTest().map(r=>r.key)).toEqual([recordingKey('Song 1',['Example'])]);
  expect((await engine.handle('PUT','/api/settings',{active_algorithm:alt.id})).status).toBe(200);
  expect(engine.tasteRowsForTest().map(r=>r.key)).toEqual([recordingKey('Song 0',['Example'])]);
  expect((await engine.handle('GET','/api/history/youtube-music')).body).toMatchObject({plays:expect.arrayContaining([
    expect.objectContaining({title:'Song 0'}),expect.objectContaining({title:'Song 1'})])});
});

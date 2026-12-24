import {expect,it} from 'vitest';
import {latestPicks, moodPicks, pickLibrary, fillPicks} from './quick-picks';
import {mergeServerBatch,searchInput} from './server-discovery';
import {Store,MemoryBackend} from './store';
import type {Track} from '../api';
const song=(key:string,artist='River')=>({key,title:key,artist,artists:[artist],provider:'deezer'} as Track);
const tracks=Array.from({length:32},(_,i)=>song('song'+i));
it('fills the entire grid without a mood or saved playlist, avoids repeats and excludes duplicates',async()=>{
  const first=await moodPicks([],[],false,0,[...tracks,...tracks]);
  expect(new Set(first.map(t=>t.key)).size).toBe(9);
  const second=await moodPicks([],first,false,1,tracks);
  expect(second).toHaveLength(9);
  expect(second.some(t=>first.includes(t))).toBe(false);
  const sparse=await moodPicks(tracks.slice(0,2),[],false,0,tracks.slice(2));
  expect(sparse).toHaveLength(9);
});
it('uses search choices and saved tracks outside playlists without allowing hidden tracks',()=>{
  const recent=song('manual','Sky');
  expect(pickLibrary([], [{track:song('saved')}] as never,[recent,song('hide')],new Set(['hide'])).map(t=>t.key)).toEqual(['manual','saved']);
  expect(fillPicks([],[],[...tracks,song('another','Sky')],[],0,[recent])[0]?.key).toBe('another');
});
it('varies starred releases by session while remaining stable within it',()=>{
  const draw=(session:string)=>latestPicks(tracks,[],new Set(['song3']),1,session);
  expect(draw('one')).toEqual(draw('one'));
  expect(draw('one')).not.toEqual(draw('two'));
  expect(draw('one').map(t=>t.key)).not.toContain('song3');
});
it('merges server results without dropping a manual queue addition or restoring a removed song',()=>{
  const row=(key:string)=>({track:song(key)});
  const received=new Set(['removed']);
  expect(mergeServerBatch([row('manual')],[row('removed'),row('new'),row('blocked')],received,t=>t.key==='blocked').map(x=>x.track.key)).toEqual(['manual','new']);
});
it('excludes provider credentials and imported files from temporary server search inputs',async()=>{
  const store=await Store.open(new MemoryBackend());
  await store.put('settings',{adventurous:.5,newness:0,popularity:1,mood_plan:'v1',similar_percent:83,request_mb:6,apiKey:'private'});
  await store.put('last_result',{items:[{track:{provider:'imported',key:'private'}}]});
  expect(searchInput(store,{},new Set()).fields.settings).toEqual({adventurous:.5,newness:0,popularity:1,mood_plan:'v1',similar_percent:83,request_mb:6});
  expect(JSON.stringify(searchInput(store,{},new Set()))).not.toContain('private');
});

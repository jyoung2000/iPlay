'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {youtubeLookupCache}=require('./youtube-lookup-cache.cjs');

test('public pages are bounded even within one clock tick and corrupt entries become misses',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let time=100;
  const cache=youtubeLookupCache(db,()=>time);
  const item={id:'abcdefghijk',channelId:'UC'+'x'.repeat(22),channelTitle:'Band',title:'One',publishedAt:'',duration:200};
  for(let i=0;i<1026;i++)cache.put(String(i),{status:'ok',items:[item]});
  const count=()=>db.prepare('SELECT count(*) AS n FROM youtube_lookup_cache').get().n;
  assert.equal(count(),1024);
  assert.equal(cache.get('1'),undefined);
  assert.equal(cache.get('2').items[0].id,item.id);
  assert.equal(cache.get('1025',true),undefined);
  db.exec("UPDATE youtube_lookup_cache SET page='invalid' WHERE digest='2'");
  assert.equal(cache.get('2'),undefined);
  assert.equal(count(),1023);
  time+=7*86400000;
  assert.equal(cache.get('1025'),undefined);
  youtubeLookupCache(db,()=>time);
  assert.equal(count(),0);
});

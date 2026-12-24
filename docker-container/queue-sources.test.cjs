'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {queueSources}=require('./queue-sources.cjs');

function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT); CREATE TABLE records(id TEXT PRIMARY KEY,body TEXT)');
  return {db};
}
const direct='https://music.youtube.com/watch?v=fixture0001';
const saved='https://soundcloud.com/fixture/saved';
test('a cold linked client sees its own ready queue and saved files and loses evictions without an unrelated queue edit',t=>{
  const state=fixture(t);
  const items=[{track:{key:'song',provider:'ytmusic',platform_id:'fixture0001'}},
    {track:{key:'imported',provider:'imported',url:direct}},
    {track:{key:'private',url:direct+'&token=secret'}}];
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify({result:{items}}));
  const ready=new Set([direct,saved]);
  const lookup=(version=true)=>queueSources(state,{wantSources:version},{rev:7,conflicts:[]},u=>ready.has(u),[['saved',saved]]);
  const first=lookup();
  assert.deepEqual(first.cachedSources,[['song',direct],['saved',saved]]);
  assert.equal(lookup(first.sourceVersion).cachedSources,undefined);
  ready.clear();
  const empty=lookup(first.sourceVersion);
  assert.deepEqual(empty.cachedSources,[]);
  assert.notEqual(first.sourceVersion,empty.sourceVersion);
  assert.equal(empty.rev,7);
});
test('a broken cache probe or stale metadata does not abort library sync or publish another account’s hint',t=>{
  const state=fixture(t);
  state.db.prepare("INSERT INTO meta VALUES('cachedSources',?)").run('broken');
  const reply={rev:5,conflicts:[],records:{preferences:{mix:12}}};
  const request={wantSources:true,cachedSources:[['private',saved],['queued',direct]]};
  const answer=queueSources(state,request,reply,url=>{if(url===saved)throw Error('unmounted');return true});
  assert.deepEqual(answer.cachedSources,[['queued',direct]]);
  assert.deepEqual(answer.records,reply.records);
  assert.deepEqual(queueSources(fixture(t),{wantSources:true},{conflicts:[]},()=>true).cachedSources,[]);
  const next=queueSources(state,{wantSources:true},{conflicts:['queue']},()=>false);
  assert.deepEqual(next.cachedSources,[]);
});

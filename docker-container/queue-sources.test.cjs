'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {queueSources,queueProbe}=require('./queue-sources.cjs');

function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT); CREATE TABLE records(id TEXT PRIMARY KEY,body TEXT)');
  return {db};
}
const direct='https://music.youtube.com/watch?v=fixture0001';
const saved='https://soundcloud.com/fixture/saved';
test('a second sync rechecks the playback window but shares verified tail hits only inside the same worker',t=>{
  const state=fixture(t), urls=Array.from({length:100},(_,i)=>'https://soundcloud.com/fixture/file-'+i);
  const rows=urls.map((url,i)=>({track:{provider:'soundcloud',key:'row-'+i,url}}));
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify({result:{items:rows}}));
  const local=new Set(urls),checked=[];
  let now=0;
  const probe=queueProbe(url=>{checked.push(url);return local.has(url)},()=>now);
  const sync=()=>queueSources(state,{wantSources:true},{conflicts:[]},probe.fresh,[],{tail:probe.recent}).cachedSources;
  assert.equal(sync().length,100);
  checked.length=0;
  assert.equal(sync().length,100);
  assert.deepEqual(checked,urls.slice(0,51));
  assert.equal(queueProbe(()=>false).recent(urls[60]),false);
  local.delete(urls[60]);
  probe.invalidate('evicted',urls[60]);
  assert.equal(sync().length,99);
  local.add(urls[60]);
  assert.equal(sync().length,100,'misses never conceal a newly supplied copy');
  local.delete(urls[75]);
  state.db.prepare("INSERT INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify({key:'row-70',updatedAt:Date.now(),playing:false}));
  assert.equal(sync().length,99,'the new successors are checked on the very next handoff');
  local.delete(urls[95]);
  now+=13000;
  assert.equal(sync().length,98,'external changes expire even without a cache event');
  local.clear();
  probe.invalidate('cleared');
  assert.equal(sync().length,0);
});
test('a restored phone rechecks a distant repair before the playhead catches up, preserving actual order',t=>{
  const state=fixture(t);
  const rows=Array.from({length:150},(_,i)=>({track:{key:'r'+i,url:'https://soundcloud.com/fixture/song-'+i}}));
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify({result:{items:rows}}));
  const files=new Set(rows.map(r=>r.track.url)),checked=[];
  const probe=queueProbe(url=>{checked.push(url);return files.has(url)},()=>10);
  const get=(focus,wantSources=true)=>queueSources(state,{wantSources},{conflicts:[]},probe.fresh,[],
    {tail:probe.recent,focus});
  const before=get();
  const lost=rows[100].track;
  files.delete(lost.url);
  checked.length=0;
  const answer=get(new Set([lost.key,'r101','not-listed']),before.sourceVersion);
  assert.ok(checked.includes(lost.url));
  assert.deepEqual(checked.slice(0,51),rows.slice(0,51).map(row=>row.track.url));
  assert.equal(checked.length,53);
  assert.deepEqual(answer.cachedSources,before.cachedSources.filter(([key])=>key!==lost.key));
  assert.equal(state.db.prepare("SELECT value FROM meta WHERE id='listening_handoff_v1'").get(),undefined);
});

test('exact recording hints are local to a library, prefer a held watch alias and disappear on eviction',t=>{
  const state=fixture(t);
  const known={key:'dz:1',title:'#FreePretti',artist:'prettifun',provider:'deezer'};
  const items=[known,{...known,key:'other',artist:'Someone else'},{...known,key:'remix',versions:['remix']},
    {...known,key:'imported:1',provider:'imported'},{key:'different',provider:'ytmusic',platform_id:'fixture0001'}]
    .map(track=>({track}));
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify({result:{items}}));
  const www='https://www.youtube.com/watch?v=dH7sgGK9gdM';
  const other='https://www.youtube.com/watch?v=fixture0001';
  const music='https://music.youtube.com/watch?v=dH7sgGK9gdM';
  const lookup=files=>queueSources(state,{wantSources:true},{conflicts:[]},u=>files.includes(u),[[known.key,saved]]);
  assert.deepEqual(lookup([www,other,saved]).cachedSources,[[known.key,www],['different',other]]);
  assert.deepEqual(lookup([music]).cachedSources,[[known.key,music]]);
  assert.deepEqual(lookup([saved]).cachedSources,[[known.key,saved]]);
  assert.deepEqual(lookup([]).cachedSources,[]);
  assert.equal(state.db.prepare("SELECT value FROM meta WHERE id='cachedSources'").get(),undefined);
});
test('a linked queue uses another provider’s existing library copy without mixing edits, previews or accounts',t=>{
  const state=fixture(t);
  const track={key:'album:1',artist:'Fixture',title:'One',duration:181,explicit:true,isrc:'US-ABC-23-12345'};
  const list={'album:1':track};
  const queue=[
    {...track,key:'a',title:'Localized name',isrc:'USABC2312345'},
    {...track,key:'b',isrc:null,duration:179},
    {...track,key:'c',isrc:'USABC2312346'},
    {...track,key:'d',duration:30},
    {...track,key:'e',explicit:false},
    {...track,key:'f',version:'remix',isrc:null},
    {...track,key:'g',artist:'Different',isrc:null},
    {...track,key:'h',title:'#One',isrc:null},
    {...track,key:'i',title:'#One',isrc:null,version:'live'},
  ];
  const save=state.db.prepare('INSERT INTO records VALUES(?,?)');
  save.run('queue',JSON.stringify({result:{items:queue.map(track=>({track}))}}));
  save.run('list_tracks',JSON.stringify(list));
  const ask=held=>queueSources(state,{wantSources:true},{conflicts:[]},held,[[track.key,saved]]).cachedSources;
  assert.deepEqual(ask(u=>u===saved),[['a',saved],['b',saved],['h',saved],[track.key,saved]]);
  assert.deepEqual(ask(()=>false),[]);
});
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

test('source hints persist beyond one sync window and prioritize the current song and upcoming shuffle order',t=>{
  const state=fixture(t);
  const pairs=Array.from({length:1221},(_,i)=>['t'+i,'https://soundcloud.com/fixture/song-'+i]);
  const queue={result:{items:pairs.map(([key])=>({track:{key}}))}};
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify(queue));
  for(let i=0;i<pairs.length;i+=1000)
    queueSources(state,{cachedSources:pairs.slice(i,i+1000)},{conflicts:[]},()=>true);
  const get=()=>queueSources(state,{wantSources:true},{conflicts:[]},()=>true).cachedSources;
  assert.equal(get().length,1000);
  assert.deepEqual(get()[0],pairs[0]);
  const head={key:'t1220',order:['t1200','t1220','t1210'],heard:['t1200']};
  state.db.prepare("INSERT INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify(head));
  assert.deepEqual(get().slice(0,3),[pairs[1220],pairs[1210],pairs[0]]);
});

test('an opted-in sync reconciles a complete 10,000-row map and notices an eviction beyond the old window',t=>{
  const state=fixture(t);
  const pairs=Array.from({length:10000},(_,i)=>['track-'+i,'https://soundcloud.com/fixture/song-'+i]);
  const queue={result:{items:pairs.map(([key])=>({track:{key}}))}};
  state.db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify(queue));
  const earlier=[pairs[8000],pairs[6000],pairs[1234]].map(([key])=>key);
  const order=[...earlier,pairs[9999][0],pairs[4][0]];
  state.db.prepare("INSERT INTO meta VALUES('queue_order_v1',?)").run(JSON.stringify({keys:order,version:2}));
  state.db.prepare("INSERT INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify({key:pairs[9999][0],heard:earlier}));
  const gone=new Set(),held=u=>!gone.has(u);
  const get=(wantSources=true,extra={})=>queueSources(state,{wantAllSources:true,wantSources,...extra},{conflicts:[]},held);
  const full=get(true,{cachedSources:pairs});
  assert.equal(full.cachedSources.length,10000);
  assert.deepEqual(full.cachedSources.slice(0,2),[pairs[9999],pairs[4]]);
  assert.deepEqual(full.cachedSources.slice(-3),[pairs[8000],pairs[6000],pairs[1234]]);
  assert.equal(get(full.sourceVersion).cachedSources,undefined);
  const legacy=queueSources(state,{wantSources:full.sourceVersion},{conflicts:[]},held);
  assert.equal(legacy.cachedSources.length,1000);
  gone.add(pairs[1234][1]);
  const update=get(full.sourceVersion);
  assert.equal(update.cachedSources.length,9999);
  assert.notEqual(update.sourceVersion,full.sourceVersion);
  assert.equal(update.cachedSources.some(([k])=>k===pairs[1234][0]),false);
  assert.equal(get(update.sourceVersion).cachedSources,undefined);
});

test('song switches reuse only revision-matched library metadata and still probe the current files',t=>{
  const {db}=fixture(t);
  db.exec('ALTER TABLE records ADD COLUMN rev INTEGER');
  const state={db,library:'synthetic-queue-1'};
  const track={artist:'Fixture',title:'Recording',duration:180};
  const put=db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)');
  const queue=key=>JSON.stringify({result:{items:[{track:{key:'direct',url:direct}},{track:{...track,key}}]}});
  put.run('queue',queue('match'),1);
  put.run('list_tracks',JSON.stringify({saved:{...track,key:'saved'}}),2);
  const read=db.prepare.bind(db);
  let fullReads=0;
  db.prepare=sql=>{if(sql.startsWith('SELECT body FROM records'))fullReads++;return read(sql)};
  const ask=(held=()=>true,scope=state,url=saved)=>queueSources(scope,{wantSources:true},{conflicts:[]},held,[['saved',url]]).cachedSources;
  assert.deepEqual(ask(),[['direct',direct],['match',saved],['saved',saved]]);
  assert.equal(fullReads,2);
  db.prepare("INSERT INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify({key:'match'}));
  assert.deepEqual(ask()[0],['match',saved]);
  assert.deepEqual(ask(u=>u===direct),[['direct',direct]]);
  assert.deepEqual(ask(()=>false),[]);
  assert.equal(fullReads,2,'no queue or saved-track JSON reads during switches');
  const second='https://soundcloud.com/fixture/second';
  assert.deepEqual(ask(()=>true,state,second)[0],['match',second]);
  put.run('queue',queue('changed'),3);
  assert.deepEqual(ask()[1],['changed',saved]);
  put.run('list_tracks','{}',4);
  assert.deepEqual(ask(),[['direct',direct],['saved',saved]]);
  const peer=fixture(t);
  peer.db.exec('ALTER TABLE records ADD COLUMN rev INTEGER');
  peer.db.prepare('INSERT INTO records VALUES(?,?,?)').run('queue',queue('other'),3);
  peer.db.prepare('INSERT INTO records VALUES(?,?,?)').run('list_tracks',JSON.stringify({saved:{...track,key:'saved'}}),4);
  assert.deepEqual(ask(()=>true,{...peer,library:'synthetic-queue-2'})[1],['other',saved]);
});

test('linked warmups keep a selected SoundCloud upload ahead of its watch mirror',()=>{
 const {directSources}=require('./queue-sources.cjs');
 const links={ytmusic:{id:'fixture0001'},soundcloud:{url:saved}};
 for(const provider of ['soundcloud','spotify'])
   assert.deepEqual(directSources({provider,links}),[saved,direct]);
 assert.deepEqual(directSources({provider:'ytmusic',links}),[direct,saved]);
});

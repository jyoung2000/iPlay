'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {discoveryStorage}=require('./discovery-storage.cjs');
const url='https://music.youtube.com/watch?v=fixture0004';
const start={op:'start',tool:'yt-dlp',format:'original',background:true,cache:true,url,label:'Private playlist'};
function fake(name){
  const files=new Set(),released=new Set(),starts=[];
  const localFile=u=>files.has(u)?name:null;
  const health=()=>({cache_bytes:files.size,cache_limit_bytes:123});
  const queueProbe=require('./queue-sources.cjs').queueProbe(u=>files.has(u));
  let active=[];
  return {files,released,starts,localFile,hasLocal:u=>files.has(u),health,queueProbe,
    setQueueOrder:(urls,n)=>{active=urls.slice(0,n)},inPlaybackWindow:u=>active.includes(u),
    updateReleases(drop,keep){
      for(const u of drop)released.add(u);
      for(const u of keep)released.delete(u);
    },
    knownUrls:()=>files.values(),hold:u=>released.delete(u),
    handle(p){
      if(p.op==='start'){
        starts.push(p);files.add(p.url);
        return {job:{id:'synthetic',state:'done',label:p.label,path:'private-file'}};
      }
      if(p.op==='local')return {file:localFile(p.url)};
      if(p.op==='local-batch')return {items:Object.fromEntries(p.urls.map(u=>[u,{cached:files.has(u)}]))};
      if(p.op==='health')return health();
      if(p.op==='evict'){
        if(p.ifNeeded)released.add(p.url);
        else files.delete(p.url);
        return {removed:!p.ifNeeded};
      }
      return {};
    }};
}
function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT);CREATE TABLE accounts(id TEXT PRIMARY KEY);INSERT INTO accounts VALUES('member')");
  const pool=fake('pool');
  const open=()=>discoveryStorage(db,()=>pool,()=>10);
  return {pool,open,storage:open()};
}

test('private defaults, quota overrides and the sharing policy survive reopening',t=>{
  const {open,storage}=fixture(t);
  assert.equal(storage.config().sharedDiscovery,false);
  assert.equal(storage.config().autoAllocate,true);
  assert.throws(()=>storage.configure({autoAllocate:1}));
  storage.configure({autoAllocate:false});
  assert.equal(open().config().autoAllocate,false);
  storage.configure({autoAllocate:true});
  assert.equal(storage.allowance(null,false),1);
  assert.equal(storage.allowance('member',false),10);
  storage.configure({sharedDiscovery:true,guestGb:2,personalGb:8});
  storage.setQuota('member',3);
  const restored=open();
  assert.equal(restored.config().sharedDiscovery,true);
  assert.equal(restored.allowance(null,false),2);
  assert.equal(restored.allowance('member',false),3);
  assert.equal(restored.allowance('member',true),3);
  assert.equal(restored.users([{id:'member'}])[0].queueGb,3);
  restored.setQuota('member',null);
  assert.equal(restored.allowance('member',false),8);
  restored.configure({guestGb:100,personalGb:100});
  assert.equal(restored.allowance(null,false),100);
  restored.setQuota('member',100);
  assert.equal(restored.allowance('member',false),100);
  for(const gb of [0,-1,0.3,300.25,'5',Infinity]){
    assert.throws(()=>storage.setQuota('member',gb));
    assert.throws(()=>storage.configure({guestGb:gb}));
  }
  assert.throws(()=>storage.configure({sharedDiscovery:'yes'}));
  assert.throws(()=>storage.setQuota('unknown',2));
});

test('fast setup lifts the old account ceiling once and keeps guest and individual quotas',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT);CREATE TABLE accounts(id TEXT PRIMARY KEY);INSERT INTO accounts VALUES('member')");
  db.prepare('INSERT INTO meta VALUES(?,?)').run('discovery_storage',JSON.stringify({guestGb:3,personalGb:50}));
  const open=()=>discoveryStorage(db,()=>fake('pool'),()=>100,true);
  let storage=open();
  assert.equal(storage.allowance('user',false),100);
  assert.equal(storage.allowance(null,false),3);
  storage.setQuota('member',5);
  storage.configure({personalGb:50});
  storage=open();
  assert.equal(storage.allowance('user',false),50);
  assert.equal(storage.allowance('member',false),5);
  assert.equal(storage.allowance(null,false),3);
});

test('shared mode deduplicates only requested public discovery songs and keeps admin and private content separate',async t=>{
  const {open,storage,pool}=fixture(t);
  storage.configure({sharedDiscovery:true});
  const privateA=fake('A'),a=storage.view(privateA,'A',false,2);
  const b=storage.view(fake('B'),'B',false,2);
  const admin=storage.view(fake('admin'),'admin',true,10);
  const signed=url+'&secret=private';
  await a.handle({...start,url:signed});
  assert.equal(pool.starts.length,0);
  assert.equal(b.localFile(signed),null);
  privateA.files.add(url);
  assert.equal((await a.handle(start)).cached,true);
  assert.equal(pool.starts.length,0,'local saved/queue bytes are not copied to the pool');
  privateA.files.delete(url);
  await a.handle(start);
  assert.equal(pool.starts.length,1);
  assert.equal(pool.starts[0].label,undefined);
  assert.equal(a.localFile(url),'pool');
  assert.equal(b.localFile(url),null);
  assert.deepEqual([...b.knownUrls()],[]);
  assert.equal((await b.handle({op:'local-batch',urls:[url]})).items[url].cached,false);
  await b.handle(start);
  assert.equal(pool.starts.length,1);
  assert.equal(b.localFile(url),'pool');
  assert.equal(admin.localFile(url),null);
  await admin.handle(start);
  assert.equal(admin.localFile(url),'admin');
  assert.equal(open().view(fake('new'),'A',false,2).localFile(url),'pool');
  await a.handle({op:'evict',url,ifNeeded:true});
  assert.equal(pool.released.has(url),false,'another listener still needs this song');
  await b.handle({op:'evict',url,ifNeeded:true});
  assert.equal(pool.released.has(url),true);
  await b.handle(start);
  assert.equal(pool.released.has(url),false);
  await a.handle({op:'evict',url});
  assert.equal(a.localFile(url),null);
  assert.equal(b.localFile(url),'pool');
  await b.handle({op:'evict',url});
  assert.equal(pool.files.size,0);
  assert.equal(admin.localFile(url),'admin');
});

test('linked source probes include granted pool files without leaking cached hits after revocation',async t=>{
  const {storage,pool}=fixture(t);
  storage.configure({sharedDiscovery:true});
  const a=storage.view(fake('phone'),'A',false,2);
  const b=storage.view(fake('desktop'),'B',false,2);
  await a.handle(start);
  assert.equal(a.queueProbe.fresh(url),true);
  assert.equal(a.queueProbe.recent(url),true);
  assert.equal(b.queueProbe.recent(url),false);
  await b.handle(start);
  await a.handle({op:'evict',url});
  assert.ok(pool.files.has(url));
  assert.equal(a.queueProbe.recent(url),false);
  assert.equal(b.queueProbe.fresh(url),true);
});

test('batched releases respect other accounts and do not grant access to unrequested files',async t=>{
  const {storage,pool}=fixture(t);
  storage.configure({sharedDiscovery:true});
  const a=storage.view(fake('A'),'A',false,2),b=storage.view(fake('B'),'B',false,2);
  await a.handle(start);
  b.updateReleases([],[url]);
  assert.equal(b.localFile(url),null);
  await b.handle(start);
  a.updateReleases([url],[]);
  assert.equal(pool.released.has(url),false);
  b.updateReleases([url],[]);
  assert.equal(pool.released.has(url),true);
  a.updateReleases([],[url]);
  assert.equal(pool.released.has(url),false);
});

test('a sleeping device cannot release the shared file another linked player is using',async t=>{
  const {storage,pool}=fixture(t);
  storage.configure({sharedDiscovery:true});
  const worker=fake('listener');
  const player=storage.view(worker,'A',false,2),peer=storage.view(worker,'A',false,2);
  await player.handle(start);
  const played={op:'evict',url,ifNeeded:true};
  await peer.handle(played);
  assert.ok(pool.released.has(url));
  player.setQueueOrder([url],11);
  await peer.handle(played);
  assert.equal(pool.released.has(url),false);
  player.setQueueOrder([]);
  await peer.handle(played);
  assert.ok(pool.released.has(url));
});

test('only leaving and rejoining the wanted queue restores a shared hold after playback',async t=>{
  const {open,storage,pool}=fixture(t);
  storage.configure({sharedDiscovery:true});
  const first=storage.view(fake('a'),'A',false,2);
  const config={op:'cache-config',wanted:[url]};
  await first.handle(start);
  await first.handle(config);
  await first.handle({op:'evict',url,ifNeeded:true});
  await first.handle(config);
  assert.ok(pool.released.has(url));
  const reopened=open().view(fake('a'),'A',false,2);
  await reopened.handle(config);
  assert.ok(pool.released.has(url));
  await reopened.handle({...config,wanted:[]});
  assert.ok(pool.released.has(url));
  await open().view(fake('a'),'A',false,2).handle(config);
  assert.equal(pool.released.has(url),false);
});

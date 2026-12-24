'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {State,hash}=require('./state.cjs');
const {accounts}=require('./accounts.cjs');
const {guestStart}=require('./guest-start.cjs');

const source=n=>'https://music.youtube.com/watch?v='+String(n).padStart(11,'0');
const track=n=>({key:'dz:'+n,id:String(n),provider:'deezer',platform_id:String(n),title:'Track '+n,artist:'Artist'});
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-guest-test-'));
  const state=new State(root),auth=accounts(state,root);
  t.after(()=>{state.db.close();fs.rmSync(root,{recursive:true,force:true})});
  const owner=auth.privateBrowser('Owner');
  const id=()=>hash(state.pair(null,'guest').secret);
  const files=new Map();
  for(let i=0;i<=4;i++){
    const file=path.join(root,i+'.mp3');
    fs.writeFileSync(file,i?Buffer.alloc(128,i):Buffer.alloc(0));
    files.set(source(i),file);
  }
  const worker={localFile:url=>files.get(url)};
  const open=()=>guestStart(state.db,user=>{
    assert.equal(user.id,owner.id);
    return worker;
  });
  const service=open();
  const publish=(input,matches=new Map())=>service.publish(owner.id,input,worker,matches);
  return {id,open,state,service,publish,files,owner,auth};
}
test('guest start is opt-in and only projects published ready rows to guest sessions',t=>{
  const {id,service,publish,files,owner}=fixture(t);
  const first=id(),second=id();
  assert.deepEqual(service.status(),{guestStart:false,guestCount:0});
  assert.deepEqual(service.start(first),{queue:[],quick:[],artists:[],sources:[]});
  const one={...track(1),reasons:['private'],artwork:'https://cdn-images.dzcdn.net/art.jpg?token=private',
    profile:'private',preview:'private',personal:{name:'private'},release:{date:'2026',source:'private'}};
  const two={...track(2),artwork:'https://example.test/private'};
  const three={...track(3),url:source(3),year:2025};
  const input={queue:[track(0),one,two,track(5),one,{...track(4),provider:'imported'}],
    quick:[two],artists:[three],sources:[0,1,4,5].map(n=>['dz:'+n,source(n)])};
  assert.deepEqual(publish(input,new Map([['dz:2',source(2)]])),{guestStart:true,guestCount:3});
  assert.equal(service.lookup(first)(source(1)),undefined);
  const view=service.start(first);
  assert.deepEqual(view.queue.map(t=>t.key),['dz:1','dz:2']);
  assert.deepEqual(view.quick.map(t=>t.key),['dz:2']);
  assert.deepEqual(view.artists.map(t=>t.key),['dz:3']);
  assert.equal(view.artists[0].release.date,'2025');
  assert.deepEqual(view.sources,[1,2,3].map(i=>['dz:'+i,source(i)]));
  assert.doesNotMatch(JSON.stringify(view),/private|example\.test/);
  assert.equal(view.queue[0].artwork,'https://cdn-images.dzcdn.net/art.jpg');
  assert.equal(service.lookup(first)(source(1)).file,files.get(source(1)));
  assert.equal(service.lookup(second)(source(1)),undefined);
  assert.equal(service.lookup(first)(source(4)),undefined);
  assert.equal(service.start(hash(owner.secret)).queue.length,0);
});
test('guest playback is revoked on republish, disable, suspension, file replacement, or logout',t=>{
  const {id,open,state,service,publish,files,owner,auth}=fixture(t);
  const guest=id(),payload=n=>({queue:[track(n)],sources:[['dz:'+n,source(n)]]});
  assert.equal(publish(payload(0)),null);
  publish(payload(1));service.start(guest);
  const old=service.lookup(guest);
  assert.equal(old(source(1)).size,128);
  assert.equal(publish(payload(99)),null);
  assert.equal(old(source(1)).size,128);
  publish(payload(2));
  assert.equal(old(source(1)),undefined);
  assert.equal(service.lookup(guest)(source(2)),undefined);
  service.start(guest);
  const restarted=open();
  assert.equal(restarted.lookup(guest)(source(2)).size,128);
  fs.writeFileSync(files.get(source(2)),Buffer.alloc(129));
  assert.equal(restarted.lookup(guest)(source(2)),undefined);
  assert.equal(restarted.start(guest).queue.length,0);
  publish(payload(3));
  auth.manage(owner.id,'suspend');
  assert.equal(service.start(guest).queue.length,0);
  auth.manage(owner.id,'enable');
  assert.equal(service.start(guest).queue.length,1);
  state.db.prepare('DELETE FROM devices WHERE id=?').run(guest);
  assert.equal(service.lookup(guest)(source(3)),undefined);
  const another=id();service.start(another);
  service.disable();
  assert.equal(service.lookup(another)(source(3)),undefined);
  assert.equal(open().status().guestStart,false);
});

// Run in a disposable image with --network none, a fresh /data tmpfs,
// and this test mounted read-only under /app. No real audio or credentials.
if(process.env.JPLAY_GUEST_SMOKE==='1')test('guest HTTP startup, range playback and withdrawal',{timeout:15000},async t=>{
  assert.match(fs.readFileSync('/proc/self/mounts','utf8'),/ \/data tmpfs /);
  assert.equal(fs.existsSync('/data/jplay.db'),false);
  const state=new State('/data'),auth=accounts(state,'/data');
  const owner=auth.privateBrowser('Owner');
  owner.mode='account-'+owner.id;
  const guest={...state.pair(null,'guest'),mode:'guest'};
  const other={...state.pair(null,'guest'),mode:'guest'};
  const visitors=Array.from({length:11},()=>({...state.pair(null,'guest'),mode:'guest'}));
  const cache='/data/Guests/'+hash(guest.secret)+'/Cache';
  fs.mkdirSync(cache,{recursive:true});
  const urls=Array.from({length:53},(_,i)=>source(i+10));
  const entries=urls.map((url,i)=>{
    const name=require('node:crypto').randomUUID()+'.mp3';
    fs.writeFileSync(path.join(cache,name),Buffer.alloc(128,i+10));
    return [url,{name,bytes:128}];
  });
  fs.writeFileSync(path.join(cache,'index.json'),JSON.stringify(Object.fromEntries(entries)));
  const library='/data/Accounts/'+owner.id+'/Audio';
  const saved=require('./saved-audio.cjs').savedAudio(state.db,'/data',()=>({savedGb:1,savedBytes:0}));
  const worker=saved.attach({localFile:()=>null},library);
  for(const n of [1,2,3,4]){
    const file='/data/'+n+'.mp3';
    fs.writeFileSync(file,Buffer.alloc(128,n));
    assert.deepEqual(worker.saveUpload('dz:'+n,source(n),file).saved,['dz:'+n]);
  }
  state.db.close();
  const password=require('node:crypto').randomBytes(24).toString('hex');
  const child=require('node:child_process').spawn(process.execPath,['server.cjs'],{
    stdio:'inherit',env:{...process.env,JPLAY_ADMIN_PASSWORD:password},
  });
  t.after(()=>child.kill());
  const base='http://127.0.0.1:4546';
  for(let i=0;i<50;i++){
    if(await fetch(base+'/healthz').then(r=>r.ok,()=>false))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  async function post(session,route,body={},code=200){
    const response=await fetch(base+'/hub/'+route,{method:'POST',headers:{
      origin:base,'X-jPlay':session.mode,cookie:'jp='+session.secret,'content-type':'application/json',
    },body:JSON.stringify(body)});
    assert.equal(response.status,code,route+' '+response.status);
    return response.json();
  }
  const range=(session,n)=>fetch(base+'/local-audio?u='+encodeURIComponent(source(n)),{
    headers:{cookie:'jp='+session.secret,range:'bytes=4-11'},
  });
  const action='guest-start';
  assert.equal((await post(guest,action)).queue.length,0);
  assert.equal((await post(guest,'request',{probe:'network'})).status,204);
  assert.equal((await post(guest,'discovery',{action:'status',id:'old'})).missing,true);
  const ordinary=await post(guest,'downloads',{op:'local-batch',urls});
  for(const [i,url] of urls.entries()){
    assert.equal(ordinary.items[url].cached,true);
    const file=await range(guest,i+10);
    assert.equal(file.status,206);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.alloc(8,i+10));
  }
  assert.equal((await range(other,10)).status,404);
  await post(guest,'admin',{action,enabled:true},403);
  assert.equal((await post(owner,'admin',{action:'unlock',password})).admin,true);
  const offer=await post(owner,'admin',{action,enabled:true,queue:[track(1),track(5)],
    quick:[track(2)],artists:[track(3)],sources:[],padding:'x'.repeat(4096)});
  assert.equal(offer.guestCount,3);
  assert.equal((await range(guest,1)).status,404);
  const response=await post(guest,action);
  assert.deepEqual(response.sources,[1,2,3].map(n=>['dz:'+n,source(n)]));
  assert.equal((await range(other,1)).status,404);
  assert.equal((await range(guest,4)).status,404);
  const probe=await post(guest,'downloads',{op:'local-batch',urls:[source(1),source(4)]});
  assert.equal(probe.items[source(1)].cached,true);
  assert.equal(probe.items[source(4)].cached,false);
  for(const n of [1,2,3]){
    assert.equal((await post(guest,'downloads',{op:'local',url:source(n)})).file.bytes,128);
    assert.equal((await post(guest,'downloads',{op:'start',url:source(n),tool:'yt-dlp'})).job,null);
    const result=await range(guest,n);
    assert.equal(result.status,206);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),Buffer.alloc(8,n));
  }
  // Three workers already exist. Occupy all nine remaining slots with
  // distinct sessions, then play as a new guest without a downloader.
  for(const visitor of visitors.slice(0,9))await post(visitor,'downloads',{op:'local',url:source(4)});
  const fresh=visitors.at(-1);
  await post(fresh,'downloads',{op:'local',url:source(4)},429);
  assert.equal((await post(fresh,action)).sources.length,3);
  const batch=await post(fresh,'downloads',{op:'local-batch',urls:[source(1),source(2)]});
  assert.equal(batch.items[source(1)].cached,true);
  assert.equal((await post(fresh,'downloads',{op:'local',url:source(2)})).file.bytes,128);
  const chunk=await range(fresh,1);
  assert.equal(chunk.status,206);
  assert.deepEqual(Buffer.from(await chunk.arrayBuffer()),Buffer.alloc(8,1));
  await post(owner,'admin',{action,enabled:false});
  assert.notEqual((await range(fresh,1)).status,206);
  assert.equal((await range(guest,1)).status,404);
  assert.equal((await range(guest,62)).status,206);
  assert.equal((await range(owner,1)).status,206);
});

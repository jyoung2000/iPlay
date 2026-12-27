'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {fixture}=require('./linked-audio.test.cjs');
const {State,hash}=require('./state.cjs');
const {savedAudio}=require('./saved-audio.cjs');
const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
const pairs=[['saved-key',url]];

test('saved storage uses existing local bytes only, survives queue eviction, and respects the combined allowance',t=>{
  const root=fs.mkdtempSync(path.join(tmpdir(),'jplay-saved-'));
  const state=new State(root);
  t.after(()=>{state.db.close();fs.rmSync(root,{recursive:true,force:true})});
  const settings={savedGb:0.25,savedBytes:0.25*1024**3-5};
  const storage=savedAudio(state.db,root,()=>settings);
  const dir=path.join(root,'Guests','test'),source=path.join(dir,'fixture.opus');
  fs.mkdirSync(dir,{recursive:true});
  const worker=storage.attach({localFile:u=>u===url&&fs.existsSync(source)?source:null},dir);
  assert.equal(storage.allowed(),false);
  assert.deepEqual(worker.retainSaved(pairs,true).saved,[]);
  assert.throws(()=>worker.retainSaved([['bad','file:///tmp/source']],true));
  assert.throws(()=>worker.retainSaved(Array(101).fill(pairs[0]),true));
  fs.writeFileSync(source,'sample');
  assert.deepEqual(worker.retainSaved(pairs,true),{saved:[],full:true});
  settings.savedBytes=0;
  assert.deepEqual(worker.retainSaved(pairs,true).saved,['saved-key']);
  assert.deepEqual(worker.retainSaved(pairs,true).saved,['saved-key']);
  assert.equal(storage.status().savedBytes,6);
  fs.unlinkSync(source);
  assert.equal(fs.readFileSync(worker.localFile(url),'utf8'),'sample');
  assert.deepEqual(worker.savedSources(),pairs);
  settings.savedBytes=0.25*1024**3;
  assert.ok(worker.hasLocal(url));
  assert.equal(storage.fits(1),false);
  fs.truncateSync(worker.localFile(url),2);
  assert.equal(worker.hasLocal(url),false);
  assert.equal(worker.localFile(url),null);
  assert.deepEqual(worker.savedSources(true),[]);
  storage.forgetGuest(dir);
  assert.equal(storage.status().savedBytes,settings.savedBytes);
});

function clients(address){
  async function browser(){
    const page=await fetch(address());
    await page.text();
    return {'X-jPlay':'guest',cookie:page.headers.get('set-cookie').split(';')[0]};
  }
  async function post(headers,action,body={},status=200){
    const base=address();
    const response=await fetch(base+'/hub/'+action,{method:'POST',headers:{...headers,...(headers.cookie?{origin:base}:{})},body:JSON.stringify(body)});
    assert.equal(response.status,status,action+' '+(body.action||body.op||''));
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  }
  return {browser,post};
}

test('a linked viewer can unlock Admin, retain songs for its Android phone, and opt other libraries in or out',async t=>{
  const lifecycle={admin:key()};
  let base=await fixture(t,null,lifecycle);
  const {browser,post}=clients(()=>base);
  const viewer=await browser(),guest=await browser(),member=await browser();
  const syncKey=key();
  const paired=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
  await post(viewer,'pair',{code:syncKey});
  assert.equal((await post(viewer,'info')).viewer,true);
  await post(viewer,'queue-work',{library:paired.library,automatic:true,preload:true});
  await post(viewer,'queue-work',{library:'unrelated',automatic:true,preload:true},400);
  await post(viewer,'queue-work',{library:paired.library,automatic:false,preload:false});
  await post(guest,'queue-work',{automatic:true,preload:true},403);
  await post(member,'account',{action:'register',name:'Member',password:key()});
  const retain={action:'retain',pairs},start={op:'start',tool:'yt-dlp',url,cache:true};
  for(const session of [viewer,member,guest]){
    assert.equal((await post(session,'saved-cache',{action:'status'})).enabled,false);
    await post(session,'saved-cache',retain,403);
    await post(session,'admin',{action:'work',allowSaved:true},403);
  }
  await post(viewer,'admin',{action:'unlock',password:lifecycle.admin});
  await post(viewer,'downloads',start);
  assert.deepEqual((await post(viewer,'saved-cache',retain)).saved,['saved-key']);
  assert.equal((await post(viewer,'admin',{action:'users'})).work.allowSaved,false);
  const set=allowSaved=>post(viewer,'admin',{action:'work',allowSaved});
  assert.equal((await set(true)).allowSaved,true);
  assert.deepEqual((await post(guest,'saved-cache',retain)).saved,[],'another library cannot claim the viewer’s file');
  for(const session of [member,guest]){
    await post(session,'downloads',start);
    assert.deepEqual((await post(session,'saved-cache',retain)).saved,['saved-key']);
  }
  const account=(await post(viewer,'admin',{action:'users'})).users.find(row=>row.name==='Android library');
  assert.ok(/^[\w-]{43}$/.test(account.id));
  const policy={action:'work',sharedDiscovery:true,guestGb:2,personalGb:4};
  const quota={action:'quota',id:account.id,limitGb:3};
  await post(guest,'admin',policy,403);
  await post(member,'admin',quota,403);
  await post(viewer,'admin',quota);
  assert.equal((await post(viewer,'admin',policy)).sharedDiscovery,true);
  const next='https://music.youtube.com/watch?v=fixture0002';
  const discover={...start,background:true,url:next};
  async function range(headers,status){
    const audio=await fetch(base+'/local-audio?u='+encodeURIComponent(next),{headers:{...headers,range:'bytes=8-11'}});
    assert.equal(audio.status,status);
    const bytes=await audio.text();
    if(status===206)assert.equal(bytes,'0123');
  }
  await post(guest,'downloads',discover);
  await range(guest,206);
  await range(member,404);
  await post(member,'downloads',discover);
  await range(member,206);
  await range(viewer,404);
  await post(guest,'downloads',{op:'evict',url:next});
  await range(guest,404);
  await range(member,206);
  fs.unlinkSync(path.join(lifecycle.data,'Accounts',account.id,'Audio','Cache',hash(url)+'.bin'));
  base=await lifecycle.restart();
  await range(member,206);
  const after=await post(viewer,'admin',{action:'users'});
  assert.equal(after.work.sharedDiscovery,true);
  assert.equal(after.users.find(u=>u.id===account.id).queueGb,3);
  await post(viewer,'admin',{action:'work',sharedDiscovery:false});
  await range(member,206);
  const gb=async headers=>(await post(headers,'downloads',{op:'health'})).cache_limit_bytes/1024**3;
  assert.equal(await gb(guest),2);
  assert.equal(await gb(member),4);
  assert.equal(await gb(viewer),3,'admin access cannot bypass the same library quota');
  assert.equal((await post(guest,'saved-cache',{action:'status'})).enabled,true);
  assert.equal((await post(viewer,'downloads',{op:'local',url})).kept,true);
  const sync={library:paired.library,since:0,changes:{},events:[],wantSources:true};
  assert.deepEqual((await post(phone,'sync',sync)).cachedSources,pairs);
  const data=await fetch(base+'/local-audio?u='+encodeURIComponent(url),{headers:{...phone,range:'bytes=8-11'}});
  assert.equal(data.status,206);
  assert.equal(await data.text(),'0123');
  assert.equal((await set(false)).allowSaved,false);
  for(const session of [member,guest]){
    await post(session,'saved-cache',retain,403);
    assert.equal((await post(session,'downloads',{op:'local',url})).kept,true);
  }
  await post(viewer,'admin',{action:'lock'});
  assert.equal(await gb(viewer),3);
  await post(viewer,'saved-cache',retain,403);
});

test('private Android copies honor one library grant and survive a restart without exposing the file to another account',async t=>{
  const lifecycle={admin:key()};
  let base=await fixture(t,null,lifecycle);
  const {browser,post}=clients(()=>base);
  const admin=await browser(),viewer=await browser(),guest=await browser();
  const syncKey=key();
  const paired=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
  await post(viewer,'pair',{code:syncKey});
  await post(admin,'admin',{action:'unlock',password:lifecycle.admin});
  const {id}=(await post(admin,'admin',{action:'users'})).users.find(u=>u.name==='Android library');
  const otherPair=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey:key()});
  const other={'X-jPlay':'1',authorization:'Bearer '+otherPair.secret};
  const grant=enabled=>({action:'saved-access',enabled,id});
  const retain={action:'retain',pairs};
  const bytes=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00fixture:0123456789');
  const params={u:url,ext:'mp3',key:pairs[0][0]};
  async function put(session,status,query={},data=bytes,headers={}){
    const res=await fetch(base+'/hub/audio?'+new URLSearchParams({...params,...query}),{
      method:'PUT',headers:{...session,'Content-Type':'audio/mpeg',...headers},body:data,
    });
    assert.equal(res.status,status);
    return res.json();
  }
  async function range(session,status){
    const res=await fetch(base+'/local-audio?u='+encodeURIComponent(url),{headers:{...session,range:'bytes=2-11'}});
    assert.equal(res.status,status);
    if(status===206)assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes.subarray(2,12));
    else await res.text();
  }
  await post(admin,'admin',{action:'work',sharedDiscovery:true});
  assert.equal((await post(phone,'work')).allowSaved,false);
  await put(phone,403);
  await post(phone,'saved-cache',retain,403);
  await post(phone,'saved-cache',{action:'match'},403);
  await post(viewer,'admin',grant(true),403);
  await post(admin,'admin',grant('true'),400);
  await post(admin,'admin',{action:'work',allowSaved:true});
  await post(admin,'admin',grant(false));
  assert.equal((await post(admin,'admin',{action:'users'})).users.find(u=>u.id===id).blockSaved,true);
  assert.equal((await post(other,'work')).allowSaved,true);
  assert.equal((await post(phone,'work')).allowSaved,false);
  await put(phone,403);
  await post(viewer,'saved-cache',retain,403);
  await post(admin,'admin',grant(null));
  assert.equal((await post(phone,'work')).allowSaved,true);
  await post(admin,'admin',{action:'work',allowSaved:false});
  assert.equal((await post(phone,'work')).allowSaved,false);
  await post(admin,'admin',grant(true));
  assert.equal((await post(phone,'saved-cache',{action:'status'})).managed,true);
  assert.equal((await post(viewer,'saved-cache',{action:'status'})).managed,true);
  const users=await post(admin,'admin',{action:'users'});
  assert.equal(users.work.allowSaved,false);
  assert.equal(users.users.find(u=>u.id===id).allowSaved,true);
  assert.equal((await post(phone,'work')).allowSaved,true);
  assert.equal((await post(other,'work')).allowSaved,false);
  await post(other,'saved-cache',{action:'match'},403);
  await post(viewer,'saved-cache',{action:'match'},403);
  await put(other,403);
  await put(viewer,403);
  await put(phone,403,{},bytes,{origin:base});
  await put(phone,400,{key:''});
  await put(phone,400,{key:'a'.repeat(201)});
  await put(phone,400,{u:'file:///fixture'});
  await put(phone,400,{ext:'html'});
  await put(phone,415,{},bytes,{'Content-Type':'text/plain'});
  await put(phone,415,{},Buffer.alloc(21));
  await put(phone,400,{},bytes,{'X-jPlay-SHA256':'0'.repeat(64)});
  assert.deepEqual((await post(phone,'saved-cache',retain)).saved,[]);
  await range(phone,404);
  assert.deepEqual(await put(phone,200),{ok:true,saved:['saved-key']});
  await put(phone,200,{},Buffer.from('ID3duplicate-with-other-bytes'));
  assert.deepEqual((await post(phone,'saved-cache',retain)).saved,['saved-key']);
  assert.equal((await post(admin,'admin',{action:'users'})).work.savedBytes,bytes.length);
  assert.deepEqual(fs.readdirSync(path.join(lifecycle.data,'Inbox')),[]);
  assert.deepEqual(fs.readdirSync(path.join(lifecycle.data,'Work')),[]);
  await range(phone,206);
  await range(viewer,206);
  await range(other,404);
  await range(guest,404);
  const sync=library=>({library,since:0,changes:{},events:[],wantSources:true});
  assert.deepEqual((await post(other,'sync',sync(otherPair.library))).cachedSources,[]);
  // A manual copy should match a queue-only file without switching sync back on.
  const queued=url.slice(0,-1)+'3';
  await post(phone,'queue-work',{library:paired.library,automatic:false,preload:false});
  await post(viewer,'downloads',{op:'start',tool:'yt-dlp',url:queued,cache:true});
  const queue={seeds:[],result:{items:[{track:{key:'queued-key',url:queued}}]}};
  await post(phone,'sync',{...sync(paired.library),changes:{queue}});
  assert.deepEqual((await post(phone,'saved-cache',{action:'match'})).sources,[['queued-key',queued],...pairs]);
  assert.deepEqual((await post(phone,'saved-cache',{action:'status'})).sources,pairs,'matching does not retain');
  await post(admin,'admin',{action:'work',savedGb:0.25});
  base=await lifecycle.restart(db=>{
    // Simulate an exhausted combined quota without allocating hundreds of megabytes.
    db.prepare('INSERT INTO media VALUES(?,?,?,NULL)').run(hash('padding'),'wav',0.25*1024**3);
  });
  assert.equal((await post(phone,'work')).allowSaved,true);
  assert.deepEqual((await post(phone,'sync',sync(paired.library))).cachedSources,[['queued-key',queued],...pairs]);
  await range(phone,206);
  await put(phone,200);
  await put(phone,507,{key:'second',u:url.slice(0,-1)+'2'});
  assert.deepEqual((await post(phone,'saved-cache',{action:'status'})).sources,pairs);
  base=await lifecycle.restart(db=>{
    const {scope}=db.prepare('SELECT scope FROM saved_tracks WHERE track=?').get('saved-key');
    const row=db.prepare('INSERT INTO saved_tracks VALUES(?,?,?)');
    db.exec('BEGIN');
    for(let i=0;i<1001;i++)row.run(scope,'alias-'+i,url);
    row.run(scope,'missing',url.slice(0,-1)+'9');
    db.exec('COMMIT');
  });
  const matched=new Map((await post(phone,'saved-cache',{action:'match'})).sources);
  assert.equal(matched.size,1003);
  assert.equal(matched.get('saved-key'),url);
  assert.equal(matched.has('missing'),false);
  const status=new Map((await post(phone,'saved-cache',{action:'status'})).sources);
  assert.equal(status.has('missing'),false);
  assert.equal(status.get('saved-key'),url);
  // Changing access during a transfer must stop even a duplicate upload
  // before it can register a fresh alias for an already-present file.
  const pending=require('node:http').request(base+'/hub/audio?'+new URLSearchParams({...params,key:'late'}),{
    method:'PUT',headers:{...phone,'Content-Type':'audio/mpeg','Content-Length':bytes.length},
  });
  const response=require('node:events').once(pending,'response');
  pending.write(bytes.subarray(0,6));
  const staged=()=>fs.readdirSync(path.join(lifecycle.data,'Work')).some(file=>file.endsWith('.mp3'));
  try{
    for(let i=0;i<100&&!staged();i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(staged());
  }finally{
    await post(admin,'admin',grant(false));
    pending.end(bytes.subarray(6));
  }
  const [denied]=await response;
  denied.resume();
  assert.equal(denied.statusCode,403);
  assert.equal(staged(),false);
  await put(phone,403);
  await post(phone,'saved-cache',retain,403);
  await range(phone,206);
  await range(other,404);
});

test('an explicit library grant fills My Music on the server and a second device streams it after restart',async t=>{
  const lifecycle={admin:key()};
  let base=await fixture(t,null,lifecycle);
  const {browser,post}=clients(()=>base);
  const admin=await browser(),viewer=await browser(),guest=await browser(),syncKey=key();
  const paired=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
  await post(admin,'admin',{action:'unlock',password:lifecycle.admin});
  const {id}=(await post(admin,'admin',{action:'users'})).users.find(u=>u.name==='Android library');
  const track={key:'my-test',provider:'ytmusic',platform_id:'fixture1234',url:'https://music.youtube.com/watch?v=fixture1234'};
  const sync={library:paired.library,since:0,changes:{},events:[],wantSources:true};
  await post(phone,'sync',{...sync,changes:{list_tracks:{[track.key]:track},
    'playlist:car':{id:'car',name:'Car',entries:[{key:track.key,added:1}]}}});
  await post(admin,'admin',{action:'saved-access',id,enabled:true});
  let sources=[];
  for(let i=0;i<55&&!sources.length;i++){
    await new Promise(resolve=>setTimeout(resolve,200));
    sources=(await post(phone,'saved-cache',{action:'status'})).sources;
  }
  assert.deepEqual(sources,[[track.key,track.url]]);
  base=await lifecycle.restart();
  await post(viewer,'pair',{code:syncKey});
  assert.deepEqual((await post(phone,'sync',sync)).cachedSources,sources);
  const read=session=>fetch(base+'/local-audio?u='+encodeURIComponent(track.url),{headers:{...session,range:'bytes=0-6'}});
  const audio=await read(viewer);
  assert.equal(audio.status,206);
  assert.equal(await audio.text(),'fixture');
  assert.equal((await read(guest)).status,404);
});

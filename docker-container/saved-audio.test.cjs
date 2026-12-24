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
  storage.forgetGuest(dir);
  assert.equal(storage.status().savedBytes,settings.savedBytes);
});

test('a linked viewer can unlock Admin, retain songs for its Android phone, and opt other libraries in or out',async t=>{
  const lifecycle={admin:key()};
  let base=await fixture(t,null,lifecycle);
  async function browser(){
    const page=await fetch(base);
    await page.text();
    return {'X-jPlay':'guest',cookie:page.headers.get('set-cookie').split(';')[0]};
  }
  async function post(headers,action,body={},status=200){
    const response=await fetch(base+'/hub/'+action,{method:'POST',headers:{...headers,...(headers.cookie?{origin:base}:{})},body:JSON.stringify(body)});
    assert.equal(response.status,status,action+' '+(body.action||body.op||''));
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  }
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
  assert.notEqual(await gb(viewer),3,'unlocked admin uses the independent admin allowance');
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

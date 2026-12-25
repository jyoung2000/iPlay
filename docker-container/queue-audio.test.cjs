'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./linked-audio.test.cjs');
const token=()=>randomBytes(32).toString('base64url');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const media=n=>'https://music.youtube.com/watch?v=fixture'+String(n).padStart(4,'0');
const track=n=>({key:'test-'+n,title:'Track '+n,artist:'Test',duration:1,provider:'catalog',url:media(n)});
const pair=n=>[track(n).key,media(n)];
const grant={automatic:true,preload:true};
function silence(){
  const wav=Buffer.alloc(16044);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16000,40);
  return wav;
}
const bytes=silence();
async function setup(t){
  const lifecycle={realCache:true};
  let base=await fixture(t,null,lifecycle);
  async function post(headers,route,input,status=200){
    const response=await fetch(base+'/hub/'+route,{method:'POST',headers:{...headers,...(headers.cookie?{origin:base}:{})},body:JSON.stringify(input)});
    assert.equal(response.status,status,route+' HTTP '+response.status);
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  }
  async function link(){
    const syncKey=token(),paired=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
    const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
    const web={'X-jPlay':'guest',origin:base};
    await post(web,'pair',{code:syncKey});
    delete web.origin;
    return {phone,web,library:paired.library};
  }
  const a=await link(),b=await link();
  const sync=(extra={})=>post(a.phone,'sync',{library:a.library,since:0,changes:{},events:[],wantSources:true,...extra});
  const ask=(pairs,status=200,who=a.phone,library=a.library)=>post(who,'queue-audio',{library,pairs},status);
  const target=(n,params={})=>base+'/hub/queue-audio?'+new URLSearchParams({library:a.library,key:pair(n)[0],u:media(n),ext:'wav',...params});
  const headers=(data=bytes)=>({...a.phone,'Content-Type':'audio/wav','X-jPlay-SHA256':digest(data),'Content-Length':String(data.length)});
  const put=async(n,status=200,{data=bytes,params,extra}={})=>{
    const response=await fetch(target(n,params),{method:'PUT',headers:{...headers(data),...extra},body:data});
    assert.equal(response.status,status,'PUT '+n+' HTTP '+response.status);
    return response.json();
  };
  return {a,b,post,sync,ask,put,target,headers,lifecycle,restart:async edit=>{base=await lifecycle.restart(edit)},
    files:()=>fs.readdirSync(lifecycle.data,{recursive:true}).filter(p=>/\.(part|wav)$/.test(p)),
    range:(who,n)=>fetch(base+'/local-audio?u='+encodeURIComponent(media(n))+'&apple=1',{headers:{...who,range:'bytes=0-11'}})};
}

test('only opted-in phones fill their own missing queue in order; verified files and repaired hints survive restart',async t=>{
  const {a,b,post,sync,ask,put,files,range,restart}=await setup(t);
  assert.equal((await sync()).queueAudio.enabled,false);
  await ask([pair(1)],403);
  const items=[1,2,3,4,5].map(n=>({track:track(n)}));
  delete items[1].track.url;
  items[3].track.provider='imported';
  items[4].track.kind='radio-programme';
  const initial=await sync({changes:{queue:{result:{items}}},queueWork:grant,queueOrder:{version:0,keys:['test-2','test-1','test-3']}});
  assert.deepEqual(initial.queueAudio,{enabled:true,songs:10000});
  assert.equal((await post(a.web,'sync',{library:a.library,since:initial.rev,events:[],changes:{}})).queueAudio,undefined);
  await ask([pair(1)],403,a.web);
  await ask([pair(1)],403,b.phone);
  await ask([pair(1)],403,a.phone,b.library);
  await ask([['bad','file:///tmp/file']],400);
  await ask([['bad',media(1)+'&token=private']],400);
  await ask(Array(101).fill(pair(1)),400);
  await put(1,409);
  assert.deepEqual((await ask([pair(1),pair(2),pair(4),pair(5),pair(8),['test-3',media(9)]])).missing,[pair(2),pair(1)]);
  await put(1,409,{params:{u:media(7)}});
  await put(1,400,{extra:{'X-jPlay-SHA256':'0'.repeat(64)}});
  await put(1,415,{extra:{'Content-Type':'text/plain'}});
  await put(1,415,{data:Buffer.from('RIFF0000WAVEinvalid bytes')});
  assert.deepEqual(files(),[]);
  assert.deepEqual(await put(2),{ok:true,cached:true});
  assert.deepEqual(await put(2),{ok:true,cached:true});
  assert.equal(files().length,1);
  assert.deepEqual((await ask([pair(1),pair(2)])).missing,[pair(1)]);
  await put(1);
  assert.equal(files().length,2);
  assert.ok(files().every(name=>name.includes(path.sep+'Cache'+path.sep)&&name.endsWith('.wav')));
  await restart();
  const refreshed=await sync({since:initial.rev});
  assert.equal(refreshed.rev,initial.rev);
  assert.deepEqual(refreshed.cachedSources,[pair(2),pair(1)]);
  assert.deepEqual((await ask([pair(1),pair(2)])).missing,[]);
  const badge=await post(a.web,'downloads',{op:'local-batch',urls:[media(1),media(2)]});
  assert.deepEqual(badge.items[media(2)],{kept:false,cached:true});
  assert.equal((await post(a.web,'downloads',{op:'local',url:media(2)})).file.bytes,bytes.length);
  for(const who of [a.phone,a.web]){
    const r=await range(who,2);
    assert.equal(r.status,206);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes.subarray(0,12));
  }
  assert.equal((await range(b.phone,2)).status,404);
  assert.equal((await range(b.web,2)).status,404);
});

test('a staged phone transfer blocks duplicate jobs and cannot publish after a grant or queue changes',async t=>{
  const {a,post,sync,ask,put,files,target,headers}=await setup(t);
  const queue={result:{items:[{track:track(1)}]}};
  const initial=await sync({changes:{queue},queueWork:grant});
  await ask([pair(1)]);
  const pending=require('node:http').request(target(1),{method:'PUT',headers:headers()});
  const response=require('node:events').once(pending,'response');
  pending.write(bytes.subarray(0,1024));
  try{
    for(let i=0;!files().length&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(files().some(p=>p.endsWith('.part')));
    assert.deepEqual((await ask([pair(1)])).missing,[]);
    const start=await post(a.web,'downloads',{op:'start',url:media(1),tool:'yt-dlp',cache:true});
    assert.equal(start.job,null);assert.equal(start.running,true);
    await post(a.phone,'queue-work',{library:a.library,automatic:true,preload:false});
  }finally{pending.end(bytes.subarray(1024))}
  const [denied]=await response;
  denied.resume();
  assert.equal(denied.statusCode,403);
  assert.deepEqual(files(),[]);
  await post(a.phone,'queue-work',{library:a.library,...grant});
  await ask([pair(1)]);
  const cleared=await sync({since:initial.rev,changes:{queue:null},queueCleared:true});
  await put(1,409);
  await sync({since:cleared.rev,changes:{queue}});
  await put(1,409);
  assert.deepEqual((await ask([pair(1)])).missing,[pair(1)]);
  assert.deepEqual(files(),[]);
});

test('a failed direct source yields to one verified phone copy and stale offers cannot substitute a different recording',async t=>{
  const {a,post,sync,ask,put,files,restart}=await setup(t);
  const items=[1,2,3,4].map(n=>({track:track(n)}));
  items[1].track.duration=180;
  items[3].track.url=media(3).replace('music.','www.');
  const first=await sync({changes:{queue:{result:{items}}},queueWork:grant});
  const alternate=['test-1',media(9)];
  const duplicate=['test-4',items[3].track.url];
  assert.deepEqual((await ask([alternate,pair(2),duplicate,pair(3)])).missing,[pair(2),pair(3)]);
  await put(2,415);
  assert.deepEqual(files(),[]);
  await restart(db=>{
    const log=require('./preload-log.cjs').createPreloadLog(db);
    const device=digest(a.phone.authorization.slice(7));
    const {account}=db.prepare('SELECT account FROM account_sessions WHERE device=?').get(device);
    log.event('failed',log.accountScope(account),{url:media(1),error:'404'});
  });
  const retried=await post(a.web,'downloads',{op:'start',url:media(1),tool:'yt-dlp',cache:true,background:true,format:'original'});
  assert.ok(retried.retryAt>Date.now());
  assert.deepEqual((await ask([alternate,pair(3)])).missing,[alternate,pair(3)]);
  await put(1,200,{params:{u:media(9)}});
  assert.deepEqual((await sync({since:first.rev})).cachedSources,[alternate]);
  items[2].track.title='Different recording';
  await sync({since:first.rev,changes:{queue:{result:{items}}}});
  await put(3,409);
  assert.equal(files().length,1);
});

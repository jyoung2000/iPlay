'use strict';
// Run only inside a disposable, network-isolated jPlay image with empty tmpfs /data.
// node --test docker-container/apple-queue-smoke.test.cjs (set JPLAY_TEST_IMAGE).
const {test}=require('node:test');
const assert=require('node:assert/strict');
const image=process.env.JPLAY_TEST_IMAGE;
if(image)test('Safari queue uses the guest session, silent AAC segments and a complete event timeline',{timeout:35000},()=>{
  const result=require('node:child_process').spawnSync('docker',['run','--rm','-i','--network','none','--read-only',
    '--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=128m','--cap-drop=ALL','--security-opt','no-new-privileges',
    '--tmpfs','/data:rw,uid=1000,gid=1000,mode=0700',image,'node','-'],
    {encoding:'utf8',timeout:30000,input:String.raw`
const fs=require('node:fs'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
require('./server.cjs');
(async()=>{
 const base='http://127.0.0.1:4546',get=(route,opts={})=>fetch(base+route,opts);
 for(const suffix of ['','.js','.css'])assert.equal((await get('/apple-check'+suffix)).status,200);
 const cookie=(await get('/')).headers.get('set-cookie').split(';')[0];
 const sha=require('./state.cjs').hash(cookie.slice(3));
 const dir='/data/Guests/'+sha+'/Cache',name=require('node:crypto').randomUUID()+'.wav';
 fs.mkdirSync(dir,{recursive:true});fs.copyFileSync('/app/silent-check.wav',dir+'/'+name);
 const urls=Array.from({length:3},(_,i)=>'https://soundcloud.com/fixture/sl'+i);
 fs.writeFileSync(dir+'/index.json',JSON.stringify(Object.fromEntries(urls.map(url=>[url,{name,at:Date.now()}]))));
 const headers={cookie,origin:base,'X-jPlay':'guest','Content-Type':'application/json'};
 const post=(id,urls)=>get('/hub/apple-queue',{method:'POST',headers,body:JSON.stringify({id,urls})});
 const id='0123456789abcdef0123456789abcdef',path='/hub/apple-queue/'+id+'/';
 assert.equal((await post(id,['file:///etc/hosts'])).status,404);
 assert.equal((await get(path+'queue.m3u8')).status,401);
 const initial=get(path+'queue.m3u8',{headers});
 const accepted=await post(id,urls);await accepted.text();
 assert.equal(accepted.status,200);
 assert.equal((await initial).status,200);
 const other=(await get('/')).headers.get('set-cookie').split(';')[0];
 assert.equal((await get(path+'0-0.ts',{headers:{cookie:other}})).status,404);
 for(const root of [path,'/apple-check/']){
  let current;
  const opts=root===path?{headers}:{};
  for(let i=0;i<3;i++){
    for(let n=0;n<60;n++){
      const r=await get(root+'queue.m3u8',opts);assert.equal(r.status,200);
      current=await r.text();
      if(current.includes(i+'-0.ts'))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(current.includes(i+'-0.ts'));
    assert.ok(!/https:|\/data/.test(current));
    const chunk=await get(root+i+'-0.ts',opts);assert.equal(chunk.status,200);
    const bytes=Buffer.from(await chunk.arrayBuffer());
    const info=execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name','-of','csv=p=0','-i','pipe:0'],{input:bytes,encoding:'utf8'});
    assert.match(info,/aac/);
  }
  assert.equal(current.split('#EXT-X-DISCONTINUITY').length,3);assert.ok(current.includes('#EXT-X-ENDLIST'));
  const timeline=await (await get(root+'timeline.json',opts)).json();
  assert.equal(timeline.durations.length,3); assert.ok(timeline.durations.every(n=>n>=12&&n<12.1));
 }
})().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
`});
  assert.equal(result.status,0,String(result.error||result.stderr));
});

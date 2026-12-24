'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Writable}=require('node:stream');
const {appleQueue}=require('./apple-queue.cjs');
const id='a'.repeat(32), owner='fixture';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(t,encoder){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-hls-'));
  const work=path.join(root,'work'),files=new Map(),jobs=[];
  for(const name of ['one','two','three','four']){
    const file=path.join(root,name+'.wav');
    fs.writeFileSync(file,'fixture');
    files.set(name,file);
  }
  let now=0;
  function encode(command,args,options){
    const arg=k=>args[args.indexOf(k)+1], input=arg('-i'), index=args.at(-1);
    assert.equal(command,'/usr/bin/ffmpeg');
    assert.equal(arg('-protocol_whitelist'),'file');
    assert.equal(arg('-threads'),'1');
    assert.equal(arg('-f'),'wav');
    assert.equal(arg('-hls_segment_type'),'mpegts');
    assert.equal(arg('-c:a'),'aac');
    assert.ok(options.timeout<=75000);
    let done,fail;
    const promise=new Promise((resolve,reject)=>{done=resolve;fail=reject});
    const job={input,publish(lengths,complete=false){
      assert.equal(arg('-hls_flags'),'temp_file');
      const out=['#EXTM3U'];
      for(const [i,length] of lengths.entries()){
        const name=arg('-hls_segment_filename').replace('%d',String(i));
        if(!fs.existsSync(name))fs.writeFileSync(name,'test segment '+i);
        out.push('#EXTINF:'+length+',',path.basename(name));
      }
      if(complete)out.push('#EXT-X-ENDLIST');
      fs.writeFileSync(index+'.tmp',out.join('\n')+'\n');
      fs.renameSync(index+'.tmp',index);
      if(complete)done();
    },finish(){
      const pattern=arg('-hls_segment_filename');
      const out=['#EXTM3U'];
      for(const [i,length] of [4.01,1.03].entries()){
        const name=pattern.replace('%d',String(i));
        fs.writeFileSync(name,'test segment '+i);
        out.push('#EXTINF:'+length+',',path.basename(name));
      }
      fs.writeFileSync(index,[...out,'#EXT-X-ENDLIST'].join('\n'));
      done();
    },kill(){job.killed=true;fail(Error('stopped'))},fail};
    jobs.push(job);
    promise.child=job;
    return promise;
  }
  const service=appleQueue(work,{encode:encoder||encode,now:()=>now});
  t.after(()=>{service.shutdown();fs.rmSync(root,{recursive:true,force:true})});
  const locate=url=>files.get(url);
  const register=(urls=['one','two','three'],who=owner,key=id)=>service.register(who,key,urls,locate);
  async function get(file='queue.m3u8',{who=owner,key=id,range,method='GET'}={}){
    const bytes=[],headers={};
    const res=new Writable({write(chunk,_encoding,next){bytes.push(chunk);next()}});
    res.writeHead=(code,h)=>{res.statusCode=code;Object.assign(headers,h)};
    res.setHeader=(k,v)=>{headers[k]=v};
    await service.serve(who,key,file,locate,{method,headers:{range}},res);
    return {code:res.statusCode,headers,text:Buffer.concat(bytes).toString()};
  }
  return {register,get,jobs,files,work,service,advance:ms=>{now+=ms}};
}

test('an atomic first-track prefix starts playback before conversion, without ending the track or advancing the timeline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {get,register,jobs,files,work}=fixture(t);
  await register(['one','two']);
  const first=get();
  let complete=false;
  const timeline=get('timeline.json').then(r=>{complete=true;return JSON.parse(r.text)});
  const lengths=[4,4,4,4,4,4];
  jobs[0].publish(lengths.slice(0,5));
  t.mock.timers.tick(150);
  await assert.rejects(get('0-0.ts'),{code:404});
  jobs[0].publish(lengths);
  const dir=path.join(work,fs.readdirSync(work)[0]);
  fs.writeFileSync(path.join(dir,'0-6.ts.tmp'),'incomplete');
  t.mock.timers.tick(150);
  const initial=await first;
  assert.match(initial.text,/0-5\.ts/);
  assert.doesNotMatch(initial.text,/0-6|ENDLIST/);
  assert.equal(complete,false);
  await assert.rejects(get('0-0.ts',{who:'another'}),{code:404});
  await assert.rejects(get('0-6.ts'),{code:404});
  const original=files.get('one');
  files.delete('one');
  await assert.rejects(get('0-0.ts'),{code:404});
  files.set('one',original);
  assert.equal((await get('0-0.ts',{range:'bytes=1-3'})).text,'est');
  assert.equal(jobs.length,1);
  assert.equal(complete,false);
  jobs[0].publish([...lengths,1.5],true);
  await tick();
  assert.deepEqual(await timeline,{durations:[25.5]});
  assert.equal(jobs.length,2);
  assert.equal(jobs[1].input,files.get('two'));
  const middle=(await get()).text;
  assert.ok(middle.startsWith(initial.text+'#EXTINF:1.5,\n0-6.ts\n'));
  assert.doesNotMatch(middle,/ENDLIST/);
  jobs[1].finish();await tick();
  const final=(await get()).text;
  assert.ok(final.startsWith(middle+'#EXT-X-DISCONTINUITY'));
  assert.match(final,/#EXT-X-ENDLIST\n$/);
  assert.equal((await get('1-0.ts')).code,200);
});

test('failed or inconsistent first encodes invalidate their provisional segments, without starting lookahead',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {get,register,jobs}=fixture(t);
  for(const [i,key] of [id,'b'.repeat(32)].entries()){
    await register(['one','two'],owner,key);
    jobs[i].publish([4,4,4,4,4,4]);
    t.mock.timers.tick(150);
    assert.equal((await get('0-0.ts',{key})).code,200);
    if(i)jobs[i].publish([3,4,4,4,4,4,1],true);
    else jobs[i].fail(Error('stopped'));
    await tick();
    await assert.rejects(get('queue.m3u8',{key}),{code:422});
    await assert.rejects(get('timeline.json',{key}),{code:422});
    await assert.rejects(get('0-0.ts',{key}),{code:404});
    assert.equal(jobs.length,i+1);
  }
});

test('shutting down an initial encode releases readers and cancels polling and work',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {get,register,jobs,service,work}=fixture(t);
  await register();
  const manifest=assert.rejects(get(),{code:404});
  jobs[0].publish([4,4,4,4,4,4]);
  service.shutdown();
  await manifest;
  await tick();
  t.mock.timers.tick(20000);
  assert.ok(jobs[0].killed);
  assert.equal(fs.readdirSync(work).length,0);
  assert.equal(jobs.length,1);
});

test('a manifest requested on tap waits for the grant, appends one song per new segment group, and reports actual durations',async t=>{
  const {get,register,jobs,files}=fixture(t);
  const before=get();
  assert.deepEqual(await register(),{prepared:0,count:3});
  assert.equal(jobs.length,1);
  jobs[0].finish();
  const initial=await before;
  assert.equal(initial.headers['Content-Type'],'application/vnd.apple.mpegurl');
  assert.match(initial.text,/#EXT-X-START:TIME-OFFSET=0/);
  assert.match(initial.text,/#EXT-X-PLAYLIST-TYPE:EVENT/);
  assert.match(initial.text,/#EXTINF:4.01,\n0-0.ts/);
  assert.doesNotMatch(initial.text,/ENDLIST|fixture|\.wav/);
  assert.deepEqual(JSON.parse((await get('timeline.json')).text),{durations:[5.04]});
  await get('0-0.ts',{method:'HEAD'});
  assert.equal(jobs.length,1);
  await register(['one','four','three']);
  const res=await get('0-0.ts',{range:'bytes=1-3'});
  assert.equal(res.code,206);assert.equal(res.text,'est');
  assert.equal(res.headers['Content-Range'],'bytes 1-3/14');
  assert.equal(res.headers['Content-Type'],'video/mp2t');
  assert.equal(jobs.length,2);
  assert.equal(jobs[1].input,files.get('four'));
  await assert.rejects(register(['one','two','three']),{code:409});
  await get('0-1.ts');
  assert.equal(jobs.length,2);
  jobs[1].finish();await tick();
  assert.ok((await get()).text.startsWith(initial.text+'#EXT-X-DISCONTINUITY'));
  await get('1-1.ts');
  assert.equal(jobs.length,3);
  jobs[2].finish();await tick();
  const final=(await get()).text;
  assert.equal(final.match(/DISCONTINUITY/g).length,2);
  assert.match(final,/#EXT-X-ENDLIST\n$/);
  assert.deepEqual(JSON.parse((await get('timeline.json')).text),{durations:[5.04,5.04,5.04]});
  await assert.rejects(register(['one','four','three','two']),{code:409});
});

test('grants and input stamps bind segments to a single session, and invalid requests cannot cause conversions',async t=>{
  const {register,get,jobs,files}=fixture(t);
  await assert.rejects(register(['one'],'x','../outside'),{code:400});
  await assert.rejects(register(Array(25).fill('one')),{code:400});
  await assert.rejects(register(['one','absent']),{code:404});
  await assert.rejects(get('../../etc/passwd'),{code:404});
  assert.equal(jobs.length,0);
  await register();
  jobs[0].finish();await get();
  await assert.rejects(get('0-0.ts',{who:'someone else'}),{code:404});
  await assert.rejects(get('0-2.ts'),{code:404});
  await assert.rejects(get('0-0.ts',{range:'bytes=99-100'}),{code:416});
  const file=files.get('one');
  files.delete('one');
  await assert.rejects(get('0-0.ts'),{code:404});
  files.set('one',file);
  fs.appendFileSync(file,'changed');
  await assert.rejects(get('0-0.ts'),{code:404});
  assert.equal(jobs.length,1);
});

test('a revoked next song leaves a complete playable prefix and failed encoders never publish partial songs',async t=>{
  const {register,get,jobs,files}=fixture(t);
  await register();jobs[0].finish();await get();
  files.delete('two');
  assert.equal((await get('0-0.ts')).code,200);
  assert.match((await get()).text,/#EXT-X-ENDLIST/);
  assert.equal(jobs.length,1);
  const key='b'.repeat(32);
  await register(['one'],owner,key);
  jobs[1].fail(Error('bad input'));
  await assert.rejects(get('queue.m3u8',{key}),{code:422});
});

test('a stale fourth file cannot downgrade a valid Safari queue to single-song playback',async t=>{
  const {service,get,jobs,files}=fixture(t);
  const start=urls=>service.register(owner,id,urls,url=>files.get(url),{allowPrefix:true});
  await assert.rejects(start(['absent','two','three']),{code:404});
  await assert.rejects(start(['one','absent','three']),{code:404});
  assert.equal(jobs.length,0);
  assert.deepEqual(await start(['one','two','three','absent','four']),{count:3,prepared:0});
  await assert.rejects(start(['one','two','absent']),{code:404});
  for(let i=0;i<3;i++){
    jobs[i].finish();await tick();
    await get(i+'-0.ts');
  }
  assert.equal(jobs.length,3);
  assert.match((await get()).text,/#EXT-X-ENDLIST/);
  await assert.rejects(get('3-0.ts'),{code:404});
});

test('worker and storage limits, expiry, shutdown and the initial rendezvous are bounded',async t=>{
  const {register,get,jobs,advance,service,work}=fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const missing=assert.rejects(get(),{code:404});
  t.mock.timers.tick(4000);
  await missing;
  for(let n=0;n<12;n++)await register(['one'],'owner'+n);
  assert.equal(jobs.length,2);
  await assert.rejects(register(['one'],'excess'),{code:429});
  jobs[0].finish();await tick();
  assert.equal(jobs.length,3);
  advance(16*60*1000);
  await register(['one'],'new');
  assert.ok(jobs[1].killed&&jobs[2].killed);
  await tick();
  assert.equal(jobs.length,4);
  service.shutdown();await tick();
  assert.equal(fs.readdirSync(work).length,0);
  await assert.rejects(register(['one']),{code:503});
});

test('a stuck initial encode cannot collect unlimited waiting requests and later recovery shares the same job',async t=>{
  const {register,get,jobs}=fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  await register();
  const waiting=Array.from({length:16},()=>assert.rejects(get(),{code:503}));
  await assert.rejects(get(),{code:429});
  t.mock.timers.tick(20000);
  await Promise.all(waiting);
  jobs[0].finish();
  assert.equal((await get()).code,200);
  assert.equal(jobs.length,1);
});

'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomBytes,createHash}=require('node:crypto');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

// Use the server's directory selection but never start a download or open an
// external connection. A second worker in the same directory can read the file.
function createDownloads({cacheDir}){
  fs.mkdirSync(cacheDir,{recursive:true});
  const file=url=>path.join(cacheDir,createHash('sha256').update(url).digest('hex')+'.bin');
  const localFile=url=>fs.existsSync(file(url))?file(url):null;
  return {localFile,busy:()=>false,pump(){},shutdown(){},health:()=>({tools:[]}),
    handle({op,url,urls}){
      if(op==='start'){
        fs.writeFileSync(file(url),'fixture:0123456789');
        return {ok:true,job:{id:'fixture-job'}};
      }
      if(op==='local-batch')return {items:Object.fromEntries(urls.map(u=>[u,{cached:!!localFile(u)}]))};
      if(op==='local')return {ok:true,cached:!!localFile(url)};
      return {ok:true,tools:[],jobs:[]};
    }};
}

// Recreate the Dockerfile's flat /app layout on loopback and keep SQLite, the
// HTTP routes, session checks, URL validation and Range handling real.
async function fixture(t,webDir){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-linked-'));
  const copy=(from,file)=>fs.copyFileSync(path.join(from,file),path.join(dir,file));
  let child;
  t.after(async()=>{
    if(child && child.exitCode===null && !child.signalCode){
      const exited=once(child,'exit');
      child.kill();
      await exited;
    }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  for(const name of ['bridge','downloads','yt-cookies','hosts','metered','streams','hls','sc-hls'])
    copy(path.join(__dirname,'../discovery-demo/windows'),name+'.cjs');
  for(const file of fs.readdirSync(__dirname))
    if(file==='hub.js'||(file.endsWith('.cjs')&&!file.endsWith('.test.cjs')&&file!=='engine.dist.cjs'))copy(__dirname,file);
  fs.writeFileSync(path.join(dir,'engine.dist.cjs'),"require('node:worker_threads').parentPort.postMessage({done:true,result:{items:[]}})");
  fs.mkdirSync(path.join(dir,'data'));
  if(!webDir){
    webDir=path.join(dir,'web');
    fs.mkdirSync(webDir);
    fs.writeFileSync(path.join(webDir,'index.html'),'<html><head></head><body></body></html>');
  }
  const entry=path.join(dir,'server.cjs');
  const original=fs.readFileSync(entry,'utf8');
  const root="const root='/data', web=path.resolve(__dirname,'web');";
  const listen="server.listen(4546,'0.0.0.0');";
  assert.ok(original.includes(root)&&original.includes(listen),'Check the disposable server paths and binding before starting');
  const offline=`require('./downloads.cjs').createDownloads=require(${JSON.stringify(__filename)}).createDownloads;
    require('./bridge.cjs').request=async()=>{throw Error('Offline fixture')};`;
  fs.writeFileSync(entry,offline+'\n'+original
    .replace(root,`const root=path.join(__dirname,'data'), web=${JSON.stringify(webDir)};`)
    .replace(listen,"server.listen(0,'127.0.0.1',()=>process.send(server.address().port));"));
  child=fork(entry,[],{cwd:dir,execArgv:[],env:{NODE_ENV:'test'},stdio:['ignore','ignore','inherit','ipc']});
  const port=await new Promise((resolve,reject)=>{
    child.once('message',resolve);
    child.once('error',reject);
    child.once('exit',()=>reject(Error('Disposable server stopped before listening')));
  });
  return 'http://127.0.0.1:'+port;
}
module.exports={fixture,createDownloads};

if(require.main===module)test('an old guest request cannot reload over a single-code queue import',async()=>{
  const requests=[];
  let reloads=0;
  const window={};
  const context={
    window,AbortSignal,location:{reload:()=>reloads++},
    document:{currentScript:{dataset:{mode:'guest'}},documentElement:{classList:{add(){}}}},
    fetch:(route,options)=>new Promise(resolve=>requests.push({route,options,resolve})),
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'hub.js'),'utf8'),context);
  const post=(id,body)=>new Promise(resolve=>{
    const previous=window.__awDl;
    window.__awDl=(n,json)=>n===id?resolve(JSON.parse(json)):previous?.(n,json);
    window.AirwaveNative.downloads(id,JSON.stringify(body));
  });
  const background=post(1,{op:'health'});
  const ticket=post(2,{op:'hub',action:'ticket'});
  requests[1].resolve(Response.json({upgraded:true,mode:'account-example'}));
  await ticket;
  requests[0].resolve(Response.json({error:'stale guest'},{status:409}));
  await background;
  assert.equal(reloads,0);
  const sync=post(3,{op:'hub',action:'sync'});
  assert.equal(requests[2].options.headers['X-jPlay'],'account-example');
  requests[2].resolve(Response.json({error:'expired'},{status:401}));
  await sync;
  assert.equal(reloads,1);
});

const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
async function browser(base){
  const page=await fetch(base);
  assert.equal(page.status,200);
  await page.text();
  return {origin:base,'X-jPlay':'guest',cookie:cookie(page)};
}
function cookie(reply){
  const value=reply.headers.get('set-cookie')?.split(';')[0];
  assert.ok(value?.startsWith('jp='));
  return value;
}

if(require.main===module)for(const registered of [true,false]){
  test((registered?'registered':'upgraded guest')+' browser shares a private queue and cache only with linked sessions',{timeout:20000},async t=>{
    const base=await fixture(t);
    const owner=await browser(base),other=await browser(base);
    async function post(headers,route,input={},status=200){
      const response=await fetch(base+'/hub/'+route,{method:'POST',headers,body:JSON.stringify(input)});
      assert.equal(response.status,status,route+' HTTP '+response.status);
      const data=await response.json();
      if(response.headers.has('set-cookie')){
        headers.cookie=cookie(response);
        headers['X-jPlay']=data.mode||'web';
      }
      return data;
    }
    const before=owner.cookie;
    const beforeLink='https://music.youtube.com/watch?v=fixture0003';
    await post(owner,'downloads',{op:'start',url:beforeLink,tool:'yt-dlp',cache:true});
    if(registered)await post(owner,'account',{action:'register',name:'Listener',password:key()});
    else{
      const upgraded=await post(owner,'ticket');
      assert.equal(upgraded.upgraded,true);
      assert.ok(!upgraded.code);
    }
    assert.ok(owner.cookie!==before && owner['X-jPlay'].startsWith('account-'));
    const {library}=await post(owner,'info');
    const sync=(headers,since=0,changes={},status=200)=>post(headers,'sync',{library,since,changes,events:[]},status);
    const queue={seeds:[],result:{phase:'final',items:[{track:{key:'fixture',title:'Test row',url}}]}};
    await sync(owner,0,{queue});
    const {code}=await post(owner,'ticket');
    assert.ok(code&&library);
    const syncKey=key();
    const paired=await post({'X-jPlay':'1'},'pair',{code,syncKey});
    assert.ok(paired.secret&&paired.personal&&paired.library===library);
    await post({'X-jPlay':'1'},'pair',{code,syncKey:key()},401);
    const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
    const initial=await sync(phone);
    assert.deepEqual(initial.records.queue,queue);
    queue.result.items.push({track:{key:'second',title:'Second row'}});
    const fromPhone=await sync(phone,initial.rev,{queue});
    const fromBrowser=await sync(owner);
    assert.deepEqual(fromBrowser.records.queue,queue);
    queue.result.items.reverse();
    await sync(owner,fromBrowser.rev,{queue});
    assert.deepEqual((await sync(phone,fromPhone.rev)).records.queue,queue);

    async function range(headers,status,source=url){
      const response=await fetch(base+'/local-audio?u='+encodeURIComponent(source),{headers:{...headers,range:'bytes=8-11'}});
      assert.equal(response.status,status,'local-audio HTTP '+response.status);
      const body=await response.text();
      if(status===206){
        assert.equal(response.headers.get('content-range'),'bytes 8-11/18');
        assert.equal(body,'0123');
      }
    }
    await range(phone,404);
    await range(phone,206,beforeLink);
    await range(other,404,beforeLink);
    await post(owner,'downloads',{op:'start',url,tool:'yt-dlp',cache:true});
    await range(owner,206);
    await range(phone,206);
    await range(other,404);
    // Source matches move independently of queue edits and are omitted on repeat polls.
    const cursor={library,since:(await sync(phone)).rev,changes:{},events:[]};
    const cachedSources=[['fixture',url],['missing','https://music.youtube.com/watch?v=missing0001'],
      ['private',url+'&token=private'],['local','file:///tmp/example']];
    const written=await post(owner,'sync',{...cursor,cachedSources});
    assert.equal(written.rev,cursor.since);
    const hints=await post(phone,'sync',{...cursor,wantSources:true});
    assert.deepEqual(hints.cachedSources,[['fixture',url]]);
    assert.ok(hints.sourceVersion);
    assert.deepEqual(hints.records,{});
    assert.equal((await post(phone,'sync',{...cursor,wantSources:hints.sourceVersion})).cachedSources,undefined);
    const next='https://music.youtube.com/watch?v=fixture0002';
    assert.deepEqual(await post(phone,'work'),{personal:true,enabled:true});
    assert.equal((await post(phone,'preload',{urls:[url,next,next]})).count,1);
    assert.equal((await post(phone,'preload',{urls:[next]})).count,0);
    await range(owner,206,next);
    await range(phone,206,next);
    await range(other,404,next);
    await post(other,'account',{action:'register',name:'Other listener',password:key()});
    await range(other,404);
    if(registered){
      const viewer=await browser(base);
      await post(viewer,'pair',{code:syncKey});
      await post(viewer,'password',{password:key()},403);
    }
    await post(owner,'disconnect');
    await range(phone,401);
    await sync(phone,0,{},401);
    await range(owner,206);
  });
}

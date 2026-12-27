'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDesktopHub}=require('./desktop-hub.cjs');
const {randomBytes}=require('node:crypto');
const id=()=>randomBytes(32).toString('base64url');

test('Windows retains the native credential outside the renderer and binds playhead updates to its server',async()=>{
  let blob;
  const secret=id(),library=id(),mode='account-'+id(),password=id(),calls=[];
  const hub=createDesktopHub({file:'session',fs:{existsSync:()=>!!blob,readFileSync:()=>blob,writeFileSync:(_,b)=>{blob=b},rmSync:()=>{blob=null}},
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},
    request:async(url,options)=>{
      calls.push([url,options]);
      return Response.json(calls.length===1?{secret,library,mode}:{ok:true});
    }});
  const login=url=>hub.send({action:'native-login',payload:{name:'name',password,url}});
  await assert.rejects(login('http://server.test'));
  assert.deepEqual(await login('https://server.test'),{connected:true,library});
  assert.ok(!blob.includes(password));
  assert.equal(hub.scope(),library);
  await assert.rejects(hub.send({action:'sync',payload:{library:id()}}));
  await hub.send({action:'playhead',payload:{library,url:'https://other.test'}});
  assert.equal(calls[1][0],'https://server.test/hub/playhead');
  assert.equal(calls[1][1].headers.Cookie,'jp='+secret);
  assert.equal(calls[1][1].headers['X-jPlay'],mode);
  await hub.send({action:'unlink'});
  assert.equal(hub.scope(),'');
  await assert.rejects(login('http://localhost.example.test'));
  calls.length=0;
  assert.deepEqual(await login('http://127.0.0.1:4546'),{connected:true,library});
  assert.equal(calls[0][0],'http://127.0.0.1:4546/hub/native-login');
});

test('Google consent opens only a one-time launch link on the linked server in the system browser',async()=>{
  const library=id(),secret=id(),mode='account-'+id(),origin='https://server.test';
  const session=JSON.stringify({library,secret,mode,origin}),opened=[];
  let url=origin+'/hub/youtube/launch?ticket='+id();
  const hub=createDesktopHub({file:'session',fs:{existsSync:()=>true,readFileSync:()=>session},
    safeStorage:{isEncryptionAvailable:()=>true,decryptString:b=>b},openExternal:async link=>opened.push(link),
    request:async(address,options)=>{
      assert.equal(address,origin+'/hub/youtube');
      assert.equal(JSON.parse(options.body).externalBrowser,true);
      return Response.json({enabled:true,connected:false,url});
    }});
  const connect=()=>hub.send({action:'youtube',payload:{action:'connect',library}});
  assert.deepEqual(await connect(),{enabled:true,connected:false});
  assert.deepEqual(opened,[url]);
  const ok=url;
  for(url of [ok.replace(origin,'https://other.test'),ok+'&forward=x',origin+'/other',origin+'/hub/youtube/launch?ticket=bad']){
    await assert.rejects(connect());
  }
  assert.deepEqual(opened,[ok]);
});

test('linked playback uses the account cache, preserves ranges and strips credential headers',async()=>{
  const session={library:id(),secret:id(),mode:'account-'+id(),origin:'https://server.test'};
  const source='https://music.youtube.com/watch?v=abcdefghijk';
  let current=session, calls=0;
  const hub=createDesktopHub({file:'session',fs:{existsSync:()=>!!current,readFileSync:()=>JSON.stringify(current)},
    safeStorage:{decryptString:b=>b},request:async(url,options)=>{
      calls++;
      assert.equal(url,session.origin+'/stream-audio?u='+encodeURIComponent(source));
      assert.equal(options.redirect,'error');
      const n=calls-1;
      assert.deepEqual(options.headers,{Cookie:'jp='+session.secret,Range:'bytes='+n+'-','Accept-Encoding':'identity'});
      return new Response('x',{status:206,headers:{'content-type':'audio/mp4','content-range':'bytes '+n+'-'+n+'/8','set-cookie':'ignored'}});
    }});
  const play=n=>hub.serveAudio(new Request('https://app.test',{headers:{range:'bytes='+n+'-',Cookie:'untrusted'}}),source,()=>assert.fail('unexpected fallback'));
  for(const n of [0,1]){
    const r=await play(n);
    assert.equal(r.status,206);
    assert.equal(r.headers.get('x-jplay-source'),'linked');
    assert.equal(r.headers.get('set-cookie'),null);
    assert.equal(await r.text(),'x');
  }
  current={...session,library:id(),secret:id()};
  assert.equal((await play(2)).status,404);
  assert.equal(calls,2);
});

test('desktop keeps a local hit, avoids unrelated requests and cools down a busy linked server',async()=>{
  const session=JSON.stringify({library:id(),secret:id(),origin:'https://server.test'});
  let calls=0;
  const hub=createDesktopHub({file:'session',fs:{existsSync:()=>true,readFileSync:()=>session},safeStorage:{decryptString:s=>s},
    request:async()=>{calls++;return new Response(null,{status:429,headers:{'retry-after':'20'}})}});
  const req=new Request('https://app.test'),source='https://www.youtube.com/watch?v=abcdefghijk';
  const direct=()=>'direct';
  assert.equal(await hub.serveAudio(req,source,direct,async()=>({status:200})).then(r=>r.status),200);
  assert.equal(await hub.serveAudio(req,source+'&extra=1',direct),'direct');
  assert.equal(calls,0);
  assert.equal(await hub.serveAudio(req,source,direct),'direct');
  assert.equal(await hub.serveAudio(req,source,direct),'direct');
  assert.equal(calls,1);
});

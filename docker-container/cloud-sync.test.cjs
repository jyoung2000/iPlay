'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
test('a rejoining phone and browser share one ordered preload window, including gaps and clears across restart',async t=>{
  const env={};
  let base=await fixture(t,undefined,env);
  const post=async(who,route,body)=>{
    const res=await fetch(base+'/hub/'+route,{method:'POST',headers:{'X-jPlay':'1',...who,
      ...(who.cookie?{origin:base}:{})},body:JSON.stringify(body)});
    assert.equal(res.status,200,route);
    return res.json();
  };
  const syncKey=randomBytes(32).toString('base64url');
  const {secret,library}=await post({},'pair',{code:'new-private-library',syncKey});
  const phone={authorization:'Bearer '+secret};
  const pair=await fetch(base+'/hub/pair',{method:'POST',headers:{origin:base,'X-jPlay':'guest'},body:JSON.stringify({code:syncKey})});
  const web={cookie:pair.headers.get('set-cookie').split(';')[0],'X-jPlay':'web'};
  const sync=(who,patch={})=>post(who,'sync',{since:0,queueBaseRev:0,library,events:[],changes:{},
    queueOrder:{version:0},wantSources:true,wantAllSources:true,...patch});
  const make=n=>({key:'k'+n,artist:'Fixture',title:'Song '+n,provider:'soundcloud',url:'https://soundcloud.com/fixture/song-'+n});
  const items=Array.from({length:80},(_,i)=>({track:make(i)}));
  items[7].track.title=items[6].track.title;
  items.splice(22,0,{queuedAfter:'k4',track:make(100)});
  const queue={seeds:[],result:{items,count:items.length}};
  const preferences={preload_target:'count',preload_count:55,discover_while_listening:false};
  const keys=['k4','k5','k6','k7','k8',...Array.from({length:71},(_,i)=>'k'+(9+i))];
  const initial=await sync(phone,{changes:{queue,preferences},preferencesVersion:3,queueOrder:{version:0,keys},
    events:[{key:'peer',kind:'complete',event_id:'x',ts:1000,track:{...make(8),key:'peer'}}]});
  assert.equal(initial.preloadWindow.current,null);
  assert.equal(initial.preloadWindow.target,55);
  await post(phone,'playhead',{action:'claim',library,client:'first-device',point:{playing:false,
    session:'session',key:'k4',positionMs:12,durationMs:120000,order:[],heard:[]}});
  // This session never granted automatic fills. Only these files exist.
  for(const n of [4,5,76])await post(web,'downloads',{op:'start',url:make(n).url,tool:'yt-dlp',cache:true});
  const owner=await sync(phone),viewer=await sync(web);
  const expected={current:'k4',keys:['k100','k5','k6',...Array.from({length:51},(_,i)=>'k'+(9+i))],
    target:55,ready:2,queueRev:initial.queueRev,orderVersion:1};
  assert.deepEqual(owner.preloadWindow,expected);
  assert.deepEqual(viewer.preloadWindow,expected);
  assert.deepEqual(viewer.queueOrder,owner.queueOrder);
  assert.deepEqual(viewer.records.queue,owner.records.queue);
  base=await env.restart();
  const resumed=await sync(web,{since:viewer.rev,queueBaseRev:viewer.queueRev,
    queueOrder:{version:1},wantSources:viewer.sourceVersion});
  assert.equal(resumed.cachedSources,undefined);
  assert.deepEqual(resumed.preloadWindow,expected);
  const after=await sync(phone,{since:owner.rev,queueBaseRev:owner.queueRev,queueCleared:true,changes:{queue:null}});
  const rejoin=await sync(web,{since:viewer.rev,queueBaseRev:viewer.queueRev,changes:{queue},queueOrder:{version:1,keys}});
  assert.deepEqual(rejoin.preloadWindow,{current:null,keys:[],target:0,ready:0,queueRev:after.queueRev,orderVersion:2});
  assert.equal(rejoin.records.queue,null);
  assert.deepEqual(rejoin.preloadWindow,after.preloadWindow);
});

test('sync code shares a private queue, edits and clears in both directions with a separate diagnostics reader',async t=>{
  const env={},base=await fixture(t,undefined,env);
  async function post(endpoint,headers,body,status=200){
    const r=await fetch(base+endpoint,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    assert.equal(r.status,status,endpoint+' HTTP '+r.status);
    return r.json();
  }
  const token=()=>randomBytes(32).toString('base64url');
  const syncKey=token();
  const {secret,library}=await post('/hub/pair',{'X-jPlay':'1'},{code:'new-private-library',syncKey});
  const phone={authorization:'Bearer '+secret,'X-jPlay':'1'};
  const browser={origin:base,'X-jPlay':'guest','user-agent':'Macintosh Safari/605.1'};
  const page=await fetch(base+'/',{headers:browser});
  browser.cookie=page.headers.get('set-cookie').split(';')[0];
  const pair=await fetch(base+'/hub/pair',{method:'POST',headers:browser,body:JSON.stringify({code:syncKey})});
  assert.equal(pair.status,200);
  assert.equal((await pair.json()).library,library);
  const viewer={...browser,'X-jPlay':'web',cookie:pair.headers.get('set-cookie').split(';')[0]};
  const sync=(headers,since,queueBaseRev,patch={})=>post('/hub/sync',headers,{library,since,queueBaseRev,changes:{},events:[],...patch});
  const queue=(...keys)=>({seeds:[],result:{items:keys.map(key=>({track:{key}})),count:keys.length}});
  const initial=await sync(phone,0,0,{changes:{queue:queue('a','b')},diagnostics:[new Date().toISOString()+' playback waiting'],queueProbe:{count:2,order:'a011ab12'}});
  const web=await sync(viewer,0,0);
  assert.deepEqual(web.records.queue,queue('a','b'));
  const next=await sync(viewer,web.rev,web.queueRev,{changes:{queue:queue('b','c','a')}});
  const pulled=await sync(phone,initial.rev,initial.queueRev);
  assert.deepEqual(pulled.records.queue,queue('b','c','a'));
  const empty=await sync(phone,pulled.rev,pulled.queueRev,{queueCleared:true,changes:{queue:null}});
  assert.equal((await sync(viewer,next.rev,next.queueRev)).queueCleared,true);
  const again=await sync(phone,empty.rev,empty.queueRev,{changes:{queue:queue('d')}});
  const res=await sync(viewer,empty.rev,empty.queueRev);
  assert.deepEqual(res.records.queue,queue('d'));
  await sync(viewer,res.rev,res.queueRev,{queueCleared:true,changes:{queue:null}});
  assert.equal((await sync(phone,again.rev,again.queueRev)).queueCleared,true);
  const key=token(),reader={authorization:'Bearer '+key};
  const rpc=(headers,name,args,status)=>post('/mcp/diagnostics',headers,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},status);
  const data=async(name,args)=>JSON.parse((await rpc(reader,name,args)).result.content[0].text);
  await rpc(reader,'jplay_sessions',{},403);
  fs.writeFileSync(path.join(env.data,'.diagnostics-mcp.sha256'),createHash('sha256').update(key).digest('hex'));
  for(const who of [viewer,phone,browser])await rpc(who,'jplay_sessions',{},403);
  const session=(await data('jplay_sessions',{})).sessions.find(r=>r.kind==='phone');
  assert.equal(session.screenBeforeSync.count,2);
  assert.equal(session.screenBeforeSync.serverRevision,initial.queueRev);
  const events=(await data('jplay_logs',{source:'android',scope:session.scope})).events;
  assert.equal(events[0].event,'playback waiting');
  assert.ok(!JSON.stringify([events,session]).includes(syncKey));
});

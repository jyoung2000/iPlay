// SPDX-License-Identifier: MIT
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {monitor,authorized,classify}=require('./diagnostics-mcp.cjs');
test('monitor disabled by default, separate read-only bearer only, removal revokes immediately',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jpmon-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const key=crypto.randomBytes(32).toString('base64url');
  const req={method:'POST',headers:{authorization:'Bearer '+key}};
  assert.equal(authorized(root,req),false);
  const file=path.join(root,'.diagnostics-mcp.sha256');
  fs.writeFileSync(file,crypto.createHash('sha256').update(key).digest('hex'));
  assert.equal(authorized(root,req),true);
  for(const extra of [{cookie:'jp=foo'},{origin:'https://example.com'},{authorization:'Bearer '+ 'a'.repeat(43)}])
    assert.equal(authorized(root,{...req,headers:{...req.headers,...extra}}),false);
  fs.unlinkSync(file);
  assert.equal(authorized(root,req),false);
});
test('reports only coarse browser and device families, including desktop-mode iPad',()=>{
  assert.deepEqual(classify('Macintosh Version/18.2 Safari/605.1',true),{device:'iPad',browser:'Safari'});
  assert.deepEqual(classify('iPhone CriOS/142 Safari/605.1'),{device:'iPhone',browser:'Chrome'});
  assert.deepEqual(classify('Android Mobile Firefox/140'),{device:'Android phone',browser:'Firefox'});
});
test('all guest pages, 24h log pagination, Android probes, no raw labels or private keys',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE sessions(id TEXT,label TEXT,seen INTEGER);CREATE TABLE devices(id TEXT,kind TEXT);CREATE TABLE account_sessions(device TEXT,account TEXT);CREATE TABLE accounts(id TEXT,display_name TEXT)');
  const now=Date.now();
  const ids={guestScope:id=>'Guest '+id.slice(-6),accountScope:()=>'Account 123abc'};
  const events=require('./user-log.cjs').createUserLog(db,ids.accountScope,()=>now);
  const m=monitor(db,ids,()=>now);
  const rpc=(method,params)=>m.rpc({jsonrpc:'2.0',id:1,method,params});
  const call=(name,args={})=>JSON.parse(rpc('tools/call',{name,arguments:args}).result.content[0].text);
  assert.equal(rpc('initialize',{protocolVersion:'2025-06-18'}).result.protocolVersion,'2025-06-18');
  assert.equal(rpc('tools/list').result.tools.length,2);
  assert.equal(m.rpc({jsonrpc:'2.0',method:'notifications/initialized'}),null);
  for(let i=0;i<218;i++){
    const id='sensitive-id-'+String(i).padStart(6,'0');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(id,'PrivateRawUA',now-i);
    db.prepare('INSERT INTO devices VALUES(?,?)').run(id,i===0?'phone':'guest');
    m.observe(id,{headers:{'user-agent':'PrivateRawUA Macintosh Safari/600','x-jplay-tablet':'1'}},i===0?'phone':'guest');
    if(!i)m.synced(id,{queueProbe:{count:138,order:'ab019baf'},queueBaseRev:42},{queueRev:43,conflicts:[]});
    else events.receive(ids.guestScope(id),'web',[new Date(now).toISOString()+' playback timeout 0 2 0']);
  }
  const phone=call('jplay_sessions').sessions[0];
  assert.equal(phone.screenBeforeSync.count,138);assert.equal(phone.browser,'jPlay APK');
  let offset=0,list=[];
  do{const page=call('jplay_sessions',{guestsOnly:true,offset});list.push(...page.sessions);offset=page.nextOffset}while(offset!==null);
  assert.equal(new Set(list.map(r=>r.scope)).size,217);assert.ok(list.every(r=>r.device==='iPad'));
  assert.doesNotMatch(JSON.stringify(list),/PrivateRawUA|sensitive-id/);
  const first=call('jplay_logs',{source:'web',area:'playback'});
  assert.equal(first.events.length,100);
  assert.equal(call('jplay_logs',{before:first.nextBefore}).events.length,100);
  assert.equal(call('jplay_logs',{scope:'Guest 000112'}).events.length,1);
  events.receive('Shared','android',[new Date(now).toISOString()+' sync done 1']);
  assert.equal(call('jplay_logs',{source:'android'}).events.length,1);
  events.receive('Shared','android',[new Date(now).toISOString()+' status sources-failed 1 1 3']);
  events.source('Shared','api-v2.soundcloud.com',{status:429,body:'private'});
  events.source('Shared','catalog',{status:'ok',cached:true,query:'private'});
  assert.deepEqual(call('jplay_logs',{area:'source'}).events.map(r=>[r.source,r.event]),[
    ['server','source youtube-catalog ok cached'],
    ['server','source soundcloud failed 429'],
    ['android','source ytmusic discovery denied 3']
  ]);
  for(const args of [{sql:'DROP TABLE sessions'},{scope:'%'},{before:-2},{area:{}}])
    assert.equal(rpc('tools/call',{name:'jplay_logs',arguments:args}).error.code,-32602);
  assert.equal(rpc('tools/call',{name:'jplay_delete'}).error.code,-32602);
  db.exec("UPDATE user_events SET at=1; UPDATE diagnostic_clients SET at=1");
  m.prune();
  assert.equal(call('jplay_logs').events.length,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM diagnostic_clients').get().n,0);
});

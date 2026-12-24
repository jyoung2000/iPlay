'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {EventEmitter,once}=require('node:events');
const http=require('node:http');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {accountUsage}=require('./account-usage.cjs');

function fixture(t,options={}){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  return {db,usage:accountUsage(db,{trustedProxies:'',...options})};
}
function request(usage,{id='owner',ip='192.168.8.50',headers={},readableLength=0,method='GET'}={}){
  const req=Object.assign(new EventEmitter(),{method,socket:{remoteAddress:ip},headers,readableLength,push:()=>false});
  const res=Object.assign(new EventEmitter(),{statusCode:200,write:()=>false,end(){this.emit('finish');this.emit('close');return this}});
  usage.track(req,res,id);
  usage.track(req,res,'other');
  return {req,res};
}
async function serve(t,handle){
  const server=http.createServer(handle);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  return 'http://127.0.0.1:'+server.address().port;
}

test('payloads exclude HTTP framing, headers, HEAD and 304 and keep streamed upload and response semantics',async t=>{
  const {usage}=fixture(t);
  let flowing,received=0,calls=0,callbackThis;
  const base=await serve(t,async(req,res)=>{
    usage.track(req,res,'user');
    usage.track(req,res,'other');
    if(req.method==='POST'){
      flowing=req.readableFlowing;
      await new Promise(resolve=>setImmediate(resolve));
      for await(const chunk of req)received+=chunk.length;
      res.write('é',function(){calls++;callbackThis=this});
      res.end('ok');
    }else if(req.url==='/range'){
      res.writeHead(206,{'Content-Range':'bytes 5-7/500000','Content-Length':3});
      res.end(new Uint8Array([5,6,7]));
    }else if(req.url==='/head'){
      res.writeHead(200,{'Content-Length':9999});
      res.end('no bytes');
    }else{
      res.writeHead(304);
      res.end('no bytes');
    }
  });
  const body=Buffer.alloc(180000,37);
  const reply=await fetch(base,{method:'POST',body,headers:{cookie:'never-stored',authorization:'sensitive'}});
  assert.equal(await reply.text(),'éok');
  assert.equal(flowing,null,'middleware must not start flowing an upload');
  assert.equal(received,body.length);
  assert.equal(calls,1);
  assert.equal(usage.status('user').totalBytes,body.length+4);
  const range=await fetch(base+'/range',{headers:{range:'bytes=5-7'}});
  assert.equal(range.status,206);
  assert.deepEqual([...new Uint8Array(await range.arrayBuffer())],[5,6,7]);
  assert.equal((await fetch(base+'/head',{method:'HEAD'})).status,200);
  assert.equal((await fetch(base+'/empty')).status,304);
  assert.equal(usage.status('user').totalBytes,body.length+7);
  assert.equal(usage.status('other').totalBytes,0);
});

test('aborted HTTP client counts only the partial payload and no advertised remainder',async t=>{
  const {usage}=fixture(t);
  let closed;
  const finished=new Promise(resolve=>{closed=resolve});
  const base=await serve(t,(req,res)=>{
    usage.track(req,res,'partial');
    res.once('close',closed);
    res.writeHead(206,{'Content-Length':'500000'});
    res.write('small');
  });
  const [response]=await once(http.get(base),'response');
  const [chunk]=await once(response,'data');
  assert.equal(chunk.toString(),'small');
  response.destroy();
  await finished;
  assert.equal(usage.status('partial').totalBytes,5);
});

test('interrupted upload, cancelled pending writes, backpressure and duplicate terminal events',t=>{
  const {usage}=fixture(t);
  const {req,res}=request(usage,{readableLength:4,method:'PUT'});
  assert.equal(req.push(Buffer.alloc(10)),false);
  assert.equal(res.write('unflushed'),false);
  req.emit('aborted');res.emit('close');res.emit('finish');
  assert.equal(usage.status('owner').totalBytes,14);
  assert.equal(usage.status('other').totalBytes,0);
});

test('totals, current windows, and last peer persist across reopen without headers, paths, or payloads',t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'jplay-usage-'));
  const file=join(dir,'usage.db');
  let db=new DatabaseSync(file);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const since=Date.UTC(2026,0,1,10,0,12);
  let at=since;
  const options={now:()=>at,trustedProxies:''};
  let usage=accountUsage(db,options);
  assert.deepEqual(usage.status('empty'),{totalBytes:0,dayBytes:0,tenMinuteBytes:0,since:null,lastSeen:null,ip:null,location:null});
  const privateText='MUST_NOT_BE_RECORDED';
  request(usage,{headers:{authorization:privateText,cookie:privateText}}).res.end(privateText);
  at+=1000;
  request(usage).res.end('ab');
  const first=privateText.length+2;
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_usage_minutes').get().n,1);
  db.close();
  assert.ok(!fs.readFileSync(file).includes(privateText));
  db=new DatabaseSync(file);usage=accountUsage(db,options);
  at=since+9*60000;
  request(usage,{ip:'127.0.0.1'}).res.end('XYZ');
  assert.deepEqual(usage.status('owner'),{totalBytes:first+3,tenMinuteBytes:first+3,dayBytes:first+3,since,lastSeen:at,ip:'127.0.0.1',location:'Local network'});
  at=since+10*60000;
  assert.equal(usage.status('owner').tenMinuteBytes,3);
  at=since+1440*60000;
  assert.equal(usage.status('owner').dayBytes,3);
  at+=9*60000;
  assert.equal(usage.status('owner').dayBytes,0);
  assert.equal(usage.status('owner').totalBytes,first+3);
  request(usage,{id:'different'}).res.end('x');
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_usage_minutes').get().n,1);
});

test('a long upload is charged in the minutes when bytes arrive and storage stays bounded',t=>{
  let at=Date.UTC(2026,0,1);
  const {db,usage}=fixture(t,{now:()=>at});
  const {req,res}=request(usage,{method:'PUT'});
  for(let i=0;i<1450;i++){
    req.push(Buffer.alloc(2));
    at+=60000;
  }
  req.push(Buffer.alloc(2));
  res.end();
  assert.equal(usage.status('owner').tenMinuteBytes,20);
  assert.equal(usage.status('owner').dayBytes,2880);
  assert.equal(usage.status('owner').totalBytes,2902);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_usage_minutes').get().n,1440);
});

test('only a pinned proxy may supply client IP and bounded location fields',t=>{
  const {usage}=fixture(t,{trustedProxies:'192.168.8.5, 2001:db8::10, invalid'});
  const headers={'cf-connecting-ip':'203.0.113.5','cf-ipcountry':'US','cf-ipcity':'New%20York','cf-region':'New York','x-forwarded-for':'203.0.113.6'};
  const check=(ip,expectedIp,location,change={})=>{
    request(usage,{ip,headers:{...headers,...change}}).res.end();
    const status=usage.status('owner');
    assert.equal(status.ip,expectedIp);
    assert.equal(status.location,location);
  };
  check('::ffff:192.168.8.50','192.168.8.50','Local network');
  check('172.31.0.8','172.31.0.8','Local network');
  check('::1','::1','Local network');
  check('fd00::11','fd00::11','Local network');
  check('203.0.113.7','203.0.113.7',null);
  check('::ffff:192.168.8.5','203.0.113.5','New York, US');
  check('2001:db8:0::10','2001:db8::25','Paris, IDF, FR',{'cf-connecting-ip':'2001:db8::25','cf-ipcity':'Paris','cf-region':'IDF','cf-ipcountry':'FR'});
  check('192.168.8.5',null,null,{'cf-connecting-ip':'192.0.2.1, 192.0.2.2'});
  check('192.168.8.5',null,null,{'cf-connecting-ip':undefined});
  check('192.168.8.5','203.0.113.5',null,{'cf-ipcity':'a'.repeat(500),'cf-region':'<svg>','cf-ipcountry':'XX'});
});

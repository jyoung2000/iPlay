'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./linked-audio.test.cjs');
const {publicIP,publicLookup,allowedHost,publicDownloads,toolEnv}=require('./access.cjs');
test('Docker connects only to validated public DNS answers',()=>{
  const record=address=>({address,family:address.includes(':')?6:4});
  for(const addr of ['127.0.0.1','169.254.1.1','10.1.2.3','192.168.0.1','172.22.1.7','100.64.0.1','224.0.0.1',
    '::1','fe80::123','::ffff:127.0.0.1','fd00::1234','2002::1','2001:db8::1','64:ff9b::1'])assert.equal(publicIP(record(addr)),false,addr);
  const ok=['1.1.1.1','2606:4700:4700::1111'].map(record);
  let calls=0;
  const fake=rows=>(host,opts,cb)=>{calls++;assert.equal(opts.all,true);cb(null,rows)};
  publicLookup('example.test',{all:true},(err,rows)=>{assert.ifError(err);assert.deepEqual(rows,ok)},fake(ok));
  publicLookup('example.test',{},(err,ip,family)=>{assert.ifError(err);assert.equal(ip,'1.1.1.1');assert.equal(family,4)},fake(ok));
  publicLookup('example.test',{},err=>assert.ok(err),fake([...ok,record('10.0.0.1')]));
  assert.equal(calls,3);
});
test('limits trusted hostnames and keeps server details out of download responses and helper processes',()=>{
  const list='jplay.example.test,192.168.8.119';
  for(const name of ['JPLAY.example.test','192.168.8.119:4546','127.0.0.1:4546'])assert.equal(allowedHost(name,list),true);
  for(const name of ['other.test','jplay.example.test.invalid','a@jplay.example.test'])assert.equal(allowedHost(name,list),false);
  const result=publicDownloads({path:'private',saved_to:'/private',jobs:[{id:'fake',stderr:'private',error:'private 403',message:'private'}]});
  assert.doesNotMatch(JSON.stringify(result),/private/);
  assert.match(result.jobs[0].error,/403/);
  assert.equal(result.jobs[0].id,'fake');
  assert.equal(toolEnv().JPLAY_ADMIN_PASSWORD,undefined);
  assert.equal(toolEnv().HTTP_PROXY,undefined);
});
test('isolated app keeps web policy and account checks on the server',async t=>{
  const base=await fixture(t);
  const page=await fetch(base);
  assert.equal(page.status,200);
  const csp=page.headers.get('content-security-policy');
  assert.match(csp,/default-src 'none'/);
  assert.match(csp,/frame-ancestors 'none'/);
  assert.doesNotMatch(csp,/script-src [^;]*'unsafe-inline'/);
  const headers={'x-jplay':'guest',origin:base,cookie:page.headers.get('set-cookie').split(';')[0]};
  await page.text();
  for(const [route,body] of [['admin',{action:'preload-log'}],['storage',{action:'browse'}],['queue-work',{automatic:true,preload:true}]]){
    const response=await fetch(base+'/hub/'+route,{headers,method:'POST',body:JSON.stringify(body)});
    assert.equal(response.status,403,route);
  }
  const invalid=await fetch(base+'/hub/info',{headers,method:'POST',body:'[]'});
  assert.equal(invalid.status,400);
});

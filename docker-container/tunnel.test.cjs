'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {verifiedTunnel}=require('./tunnel.cjs');
const {accountUsage}=require('./account-usage.cjs');
const {DatabaseSync}=require('node:sqlite');
const {EventEmitter}=require('node:events');
function forwarded(ip='172.20.5.2',headers={}){
  return {method:'POST',socket:{remoteAddress:ip},headers:{host:'jplay.jymedia.cc','cf-connecting-ip':'203.0.113.9',
    'cf-ray':'123456789abcdef0-DFW','x-forwarded-proto':'https',...headers}};
}
test('a fresh HTTPS round trip pins only the actual peer and expires',async t=>{
  let now=100,peer='172.20.5.2',receipt;
  const tunnel=verifiedTunnel({enabled:true,now:()=>now,request:async (url,opts)=>{
    assert.equal(url,'https://jplay.jymedia.cc/healthz/tunnel');
    assert.equal(opts.redirect,'error');
    assert.equal(tunnel.accept(forwarded()),undefined);
    const incoming=forwarded(peer,opts.headers);
    receipt=tunnel.accept(incoming);
    assert.ok(receipt);
    assert.equal(tunnel.accept(incoming),undefined);
    return {ok:true,json:async()=>receipt};
  }});
  t.after(()=>tunnel.close());
  assert.equal(tunnel.trusts(forwarded()),false);
  assert.equal(await tunnel.check(),true);
  assert.ok(tunnel.trusts(forwarded()));
  assert.ok(!tunnel.trusts(forwarded('172.20.5.3')));
  assert.ok(!tunnel.trusts(forwarded(peer,{host:'192.168.8.119:4546'})));
  assert.ok(!tunnel.trusts(forwarded(peer,{'cf-ray':''})));
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const usage=accountUsage(db,{tunnel,trustedProxies:'',lookup:ip=>ip==='203.0.113.9'?'Example City, US':null});
  const res=Object.assign(new EventEmitter(),{write(){},end(){this.emit('finish')}});
  usage.track(Object.assign(new EventEmitter(),forwarded(),{push(){}}),res,'listener');
  res.end();
  assert.equal(usage.status('listener').ip,'203.0.113.9');
  assert.equal(usage.status('listener').location,'Example City, US');
  peer='172.21.2.4';
  assert.equal(await tunnel.check(),true);
  assert.equal(tunnel.trusts(forwarded()),false);
  assert.equal(tunnel.trusts(forwarded(peer)),true);
  now+=15*60000;
  assert.equal(tunnel.trusts(forwarded(peer)),false);
});
test('an incomplete handshake and disabled tunnel never accept client headers',async()=>{
  const tunnel=verifiedTunnel({enabled:true,request:async(_,opts)=>{
    assert.ok(tunnel.accept(forwarded('192.168.1.5',opts.headers)));
    return {ok:true,json:async()=>({receipt:'wrong'})};
  }});
  assert.equal(await tunnel.check(),false);
  assert.equal(tunnel.ready(),false);
  assert.equal(await verifiedTunnel().check(),false);
});

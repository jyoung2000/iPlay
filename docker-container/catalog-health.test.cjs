'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogHealth}=require('./catalog-health.cjs');
test('three stalled requests cool down just the affected host and later recover',async()=>{
  let now=1,attempts=0;
  const health=catalogHealth({now:()=>now});
  const stalled=async()=>{attempts++;return {error:'SocketTimeoutException: timed out'}};
  const ok=async()=>({status:200});
  for(let i=0;i<3;i++)await health.request('one',stalled);
  await assert.rejects(health.request('one',stalled),/timeout/);
  assert.equal(attempts,3);
  assert.equal((await health.request('two',ok)).status,200);
  now+=30000;
  assert.equal((await health.request('one',ok)).status,200);
});
test('individual missing recordings leave the provider usable, 429 pauses a pass',async()=>{
  const health=catalogHealth();
  for(let i=0;i<4;i++)await health.request('a',async()=>({status:404}));
  await health.request('a',async()=>({status:429}));
  await assert.rejects(health.request('a',async()=>assert.fail('rate limited')),/429/);
});

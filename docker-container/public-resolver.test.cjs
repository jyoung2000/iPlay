'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {createPublicResolver}=require('./public-resolver.cjs');

const video='https://music.youtube.com/watch?v=abcdefghijk';
function fixture(timeout) {
  const children=[];
  const resolver=createPublicResolver((bin,args,opts)=>{
    assert.equal(bin,'/opt/tools/bin/python3');
    assert.equal(opts.env.PYTHONPATH,'/app/guard');
    assert.equal(opts.env.JPLAY_ADMIN_PASSWORD,undefined);
    const proc=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){this.killed=true;}});
    children.push(proc);
    return proc;
  },timeout);
  return {children,resolver,lookup:(url=video,ctrl=new AbortController())=>resolver.lookup(url,ctrl.signal)};
}

test('only public watch links can use the warm helper, which never queues a tap behind another source',async()=>{
  const {children,resolver,lookup}=fixture();
  assert.equal(lookup(video+'&secret=private'),null);
  assert.equal(lookup('https://other.test/watch?v=abcdefghijk'),null);
  assert.equal(children.length,0);
  resolver.start();
  const answer=lookup();
  assert.equal(children[0].stdin.read().toString(),video+'\n');
  assert.equal(lookup(video.replace('music.','www.')),null);
  children[0].stdout.write('{"url":"https://cdn.example/');
  children[0].stdout.write('file"}\n');
  assert.equal((await answer).url,'https://cdn.example/file');
  const next=lookup();
  children[0].stdout.write('{"error":"limited"}\n');
  assert.equal((await next).error,'limited');
  assert.equal(children.length,1);
  resolver.close();
});

test('cancelled work cannot deliver an earlier song to the next caller',async()=>{
  const {children,resolver,lookup}=fixture();
  const ctrl=new AbortController();
  const first=lookup(video,ctrl);ctrl.abort();
  assert.equal(await first,null);
  assert.ok(children[0].killed);
  const second=lookup();
  children[0].stdout.write('{"url":"old"}\n');
  children[0].emit('close');
  children[1].stdout.write('{"url":"new"}\n');
  assert.equal((await second).url,'new');
  resolver.close();
});

test('broken helpers fall back without a restart loop and timed out lookups stop',async()=>{
  const {children,lookup}=fixture();
  const first=lookup();
  children[0].emit('error',new Error('unavailable'));
  assert.equal(await first,null);
  assert.equal(lookup(),null);
  assert.equal(children.length,1);
  const stalled=fixture(15);
  assert.deepEqual(await stalled.lookup(),{error:'timeout'});
  assert.ok(stalled.children[0].killed);
});

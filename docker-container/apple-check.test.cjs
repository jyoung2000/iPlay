'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'apple-check.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function check(offline=false){
  const fields={},requests=[],events={};
  let time=1000,deck,watch;
  const document={hidden:false,getElementById:id=>fields[id]??={},
    addEventListener:(name,cb)=>events[name]=cb};
  class Audio {
    currentTime=0;
    canPlayType(){return 'maybe'}
    setAttribute(){}
    removeAttribute(){}
    pause(){}
    load(){}
    play(){deck=this;return Promise.resolve()}
  }
  vm.runInNewContext(source,{document,Audio,window:{addEventListener(){}},Date:{now:()=>time},
    AbortController,setTimeout:(fn,ms)=>{if(ms===8000)watch=fn},clearTimeout(){},
    fetch:async (url,options)=>{
      requests.push({url,headers:options.headers,...JSON.parse(options.body)});
      if(offline)throw Error('offline');
      return {ok:true,json:async()=>({session:'test-session'})};
    }});
  fields.run.onclick();
  assert.equal(deck.src,'/apple-check/queue.m3u8');
  assert.equal(requests.length,0,'the media request precedes all logging');
  return {fields,requests,deck,watch,hide:(hidden,after=0)=>{
    document.hidden=hidden;time+=after;events.visibilitychange();
  }};
}

test('one hidden interval logs both transitions even when Safari suspends JS',async()=>{
  const {deck,fields,requests,hide}=check();
  deck.onplaying();deck.onplaying();
  deck.currentTime=1;hide(true);
  deck.currentTime=26;hide(false,25000);
  deck.onended();fields.stop.onclick();
  await settle();
  assert.match(fields.result.textContent,/Pass/);
  assert.deepEqual(requests.map(r=>r.stage),['started','playing','hidden','passed']);
  const last=requests.at(-1);
  assert.equal(last.headers['X-jPlay-Page'],'test-session');
  assert.equal(last.url,'/apple-check/report');
  assert.deepEqual([last.hiddenMs,last.advancedMs,last.transitions,last.mediaError],[25000,25000,2,0]);
});

test('a frozen clock, block or decode failure is visible without a false pass',async()=>{
  const {deck,requests,watch}=check();
  watch();deck.error={code:3};deck.onerror({});deck.onerror({});
  await settle();
  assert.deepEqual(requests.map(r=>r.stage),['started','stalled','failed']);
  assert.equal(requests.at(-1).mediaError,3);
  const blocked=check();
  blocked.deck.onerror({name:'NotAllowedError'});
  await settle();
  assert.equal(blocked.requests.at(-1).stage,'blocked');
});

test('reporting failure cannot block the test or alter the local verdict',async()=>{
  const {deck,fields,requests,hide}=check(true);
  deck.onplaying();hide(true);deck.currentTime=25;hide(false,25000);
  await settle();
  assert.match(fields.result.textContent,/Pass/);
  assert.match(fields.report.textContent,/Could not send/);
  assert.equal(requests.length,1);
});

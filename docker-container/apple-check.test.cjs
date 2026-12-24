'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'apple-check.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function check(offline=false,options={}){
  const fields={manual:{focus(){},select(){}}},requests=[],events={},timers={};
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
    play(){deck=this;return options.legacy?undefined:Promise.resolve()}
  }
  vm.runInNewContext(source,{document,Audio,window:{navigator:{userAgent:'Macintosh',maxTouchPoints:5},
    addEventListener:(name,cb)=>events[name]=cb},Date:{now:()=>time},
    AbortController:options.legacy?undefined:AbortController,setTimeout:(fn,ms)=>{timers[ms]=fn;if(ms===8000)watch=fn},clearTimeout(){},
    fetch:async (url,init)=>{
      requests.push({url,headers:init.headers,mode:init.mode,referrerPolicy:init.referrerPolicy,...JSON.parse(init.body)});
      if(options.respond)return options.respond(requests.length);
      if(offline)throw Error('offline');
      return {ok:true,json:async()=>({session:'test-session'})};
    }});
  fields.run.onclick();
  assert.match(deck.src,/^\/apple-check\/queue\.m3u8\?run=[0-9a-f]{8}$/);
  assert.equal(requests.length,0,'the media request precedes all logging');
  return {fields,requests,deck,watch,events,timers,hide:(hidden,after=0)=>{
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
  assert.ok(requests.length<=3);
  assert.equal(fields.retry.hidden,false);
  await fields.copy.onclick();
  const detail=JSON.parse(fields.manual.value);
  assert.equal(detail.delivery,'Network error');
  assert.equal(detail.transitions,2);
  assert.equal(detail.device,'iPad');
  assert.equal(detail.run,fields.code.textContent);
  assert.doesNotMatch(fields.manual.value,/session|cookie|https?:|test-session/i);
});

const ok={ok:true,json:async()=>({session:'test-session'})};
test('a failed start recovers the pending stages in order on wake even on older Safari',async()=>{
  let down=true;
  const t=check(false,{legacy:true,respond:()=>down?Promise.reject(Error('network')):ok});
  await settle();
  t.deck.onplaying(); t.deck.currentTime=1;t.hide(true);
  await settle();
  down=false;
  t.deck.currentTime=26;t.hide(false,25000);
  await settle();
  assert.deepEqual(t.requests.slice(-4).map(r=>r.stage),['started','playing','hidden','passed']);
  assert.equal(t.requests.at(-1).headers['X-jPlay-Page'],'test-session');
  assert.equal(t.requests[0].mode,undefined);
  assert.equal(t.requests[0].referrerPolicy,'same-origin');
  assert.match(t.fields.report.textContent,/Recorded.*passed/);
});
test('a hung POST cannot suppress the stall report or reveal a session',async()=>{
  const t=check(false,{respond:n=>n===1?new Promise(()=>{}):ok});
  await settle();t.timers[6000]();await settle();
  assert.match(t.fields.report.textContent,/Timed out/);
  t.deck.readyState=0;t.deck.networkState=2;t.deck.currentTime=0.02;t.watch();await settle();
  assert.equal(t.requests.at(-1).stage,'stalled');
  assert.match(t.fields.result.textContent,/0:00/);
  await t.fields.copy.onclick();
  assert.equal(JSON.parse(t.fields.manual.value).network,2);
  assert.equal(JSON.parse(t.fields.manual.value).clockMs,20);
  assert.doesNotMatch(t.fields.manual.value,/test-session/);
});
test('a sign-in change stops retransmission across users',async()=>{
  const t=check(false,{respond:n=>n===1?ok:{ok:false,status:409}});
  await settle();t.deck.onplaying();await settle();t.events.online();t.watch();await settle();
  assert.equal(t.requests.length,2);
  assert.match(t.fields.report.textContent,/Session changed/);
  assert.equal(t.fields.retry.hidden,true);
});

if(process.env.JPLAY_SAFARI_SMOKE==='1')test('WebKit sends cookie-bound stall diagnostics after losing its first report', {timeout:30000},async t=>{
  const {fixture}=require('./linked-audio.test.cjs');
  const {DatabaseSync}=require('node:sqlite');
  const {webkit,devices}=require('playwright');
  const life={},base=await fixture(t,undefined,life);
  const browser=await webkit.launch();
  t.after(()=>browser.close());
  await Promise.all(['iPad Pro 11','iPhone 13'].map(async name=>{
    const page=await browser.newPage(devices[name]);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    // Reproduce an indefinitely pending native media load while leaving
    // WebKit's real network, credentials, origin and document policy intact.
    await page.addInitScript(()=>{
      window.Audio=class {
        currentTime=0; readyState=0; networkState=2;
        setAttribute(){} canPlayType(){return 'maybe'}
        play(){return new Promise(()=>{})}
      };
    });
    let attempts=0;
    await page.route('**/apple-check/report',route=>++attempts===1?route.abort():route.continue());
    await page.goto(base+'/apple-check');
    await page.locator('#run').tap();
    await page.waitForFunction(()=>document.querySelector('#report').textContent.includes('Recorded in Admin logs · stalled'),null,{timeout:15000});
    const code=await page.locator('#code').textContent();
    const db=new DatabaseSync(path.join(life.data,'jplay.db'),{readOnly:true});
    let rows;
    try { rows=db.prepare('SELECT scope,event FROM user_events WHERE instr(event,?) ORDER BY id').all('#'+code); }
    finally { db.close(); }
    assert.deepEqual(rows.map(r=>r.event.split(' ')[1]),['started','stalled']);
    assert.match(rows[0].scope,/^Guest /);
    assert.equal(rows[1].scope,rows[0].scope);
    assert.ok(rows[1].event.includes(name.split(' ')[0]+' clock-ms 0 ready 0 network 2'),name+' '+rows[1].event);
    assert.equal(attempts,3);
    assert.deepEqual(errors,[]);
  }));
});

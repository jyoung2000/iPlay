'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'hub.js'),'utf8');
const item={url:'https://example.invalid/song',method:'GET',headers:{accept:'application/json'}};
const answer={status:200,body:'e30=',wire:2,headers:{}};

test('linked browser only restores local playback for the same library with sync switched off',()=>{
  const saved=new Map([['jplay.resume.web','retired'],['jplay.device-settings','preferences']]);
  const open=library=>{
    const window={localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)}};
    vm.runInNewContext(script,{window,document:{currentScript:{dataset:{mode:'web',library}},documentElement:{classList:{add(){}}}}});
    return window.localStorage;
  };
  const first=open('one');
  assert.equal(first.getItem('airwave.resume'),null);
  first.setItem('airwave.resume','active');
  assert.equal(first.getItem('airwave.resume'),'active');
  assert.equal(open('one').getItem('airwave.resume'),null);
  first.setItem('jplay.auto-sync.one','off');
  first.setItem('airwave.resume','paused');
  assert.equal(open('one').getItem('airwave.resume'),'paused');
  assert.equal(open('two').getItem('airwave.resume'),null);
  first.setItem('jplay.auto-sync.one','on');
  assert.equal(saved.has('jplay.resume.web.one'),false);
  assert.equal(first.getItem('airwave.resume'),null);
  assert.equal(open('one').getItem('jplay.device-settings'),null);
  first.setItem('airwave.volume','0.32');
  assert.equal(open('one').getItem('airwave.volume'),'0.32');
  assert.equal(open('two').getItem('airwave.volume'),'0.32');
});

function fixture(session, BroadcastChannel, schedule=setTimeout, protocol='h2'){
  let time=2000, next=0;
  const window={BroadcastChannel,performance:{getEntriesByType:()=>[{nextHopProtocol:protocol}]}}, calls=[], callbacks=new Map();
  vm.runInNewContext(script,{
    window, AbortSignal, AbortController, clearTimeout, setTimeout:schedule, Date:{now:()=>time},
    document:{currentScript:{dataset:{mode:'guest',session}},documentElement:{classList:{add(){}}}},
    fetch:(route,opts)=>new Promise(resolve=>calls.push({
      route,mode:opts.headers['X-jPlay'],signal:opts.signal,finish:(data=answer,init)=>resolve(Response.json(data,init))
    })),
  });
  window.__awDl=window.__awHttp=(id,json)=>{
    callbacks.get(id)(JSON.parse(json));
    callbacks.delete(id);
  };
  function send(body=item,method='request'){
    return new Promise(resolve=>{
      callbacks.set(++next,resolve);
      window.AirwaveNative[method](next,JSON.stringify(body));
    });
  }
  return {calls,send,advance:ms=>{time+=ms},cancel:id=>window.AirwaveNative.cancelRequest(id)};
}

test('edits cancel only the last reader, remove abandoned work and never join a cancelled request',async()=>{
  const {send,calls,cancel}=fixture();
  const first=send(), follower=send();
  cancel(1);
  assert.equal(calls[0].signal.aborted,false);
  calls[0].finish();
  assert.deepEqual(await follower,answer);
  await first;
  const gone=send();
  cancel(3);
  assert.equal(calls[1].signal.aborted,true);
  const fresh=send();
  assert.equal(calls.length,3);
  calls[1].finish();
  calls[2].finish();
  await gone;
  assert.deepEqual(await fresh,answer);
});

test('HTTP/1.1 removes cancelled queue entries and prioritizes search without taking the play slot',async()=>{
  const {send,calls,cancel}=fixture('test',undefined,setTimeout,'http/1.1');
  const reads=Array.from({length:5},(_,i)=>send({...item,url:item.url+i}));
  const typed=send({...item,url:item.url+'typed',search:true});
  cancel(4);
  assert.equal(calls.length,3);
  const play=send({...item,foreground:true});
  assert.equal(calls.length,4);
  calls[0].finish();await reads[0];
  calls[4].finish();
  assert.equal((await typed).status,200);
  assert.equal(calls.length,6);
  for(const call of calls)call.finish();
  await Promise.all([...reads,play]);
  assert.equal(calls.length,6);
});

test('simultaneous identical catalogue reads share one request and one charge, with no persistent response cache',async()=>{
  const {send,calls}=fixture();
  const first=send(), second=send();
  assert.equal(calls.length,1);
  calls[0].finish();
  assert.deepEqual(await first,answer);
  assert.deepEqual(await second,{...answer,wire:0});
  const distinct=[send(),send({...item,headers:{accept:'text/plain'}}),send({...item,method:'HEAD'}),
    send({...item,timeoutMs:2000}),send({...item,method:'POST'}),send({...item,method:'POST'})];
  assert.equal(calls.length,7);
  calls.slice(1).forEach(call=>call.finish());
  for(const result of await Promise.all(distinct))assert.deepEqual(result,answer);
});

test('only the outer catalogue 429 pauses calls, without delaying controls, retrying writes or queueing a burst',async()=>{
  const {send,calls,advance}=fixture();
  const upstream=send();
  calls[0].finish({...answer,status:429});
  assert.equal((await upstream).status,429);
  const first=send();
  calls[1].finish({error:'Slow down.'},{status:429,headers:{'Retry-After':'12'}});
  assert.equal((await first).error,'Slow down.');
  advance(11999);
  const blocked=Array.from({length:100},(_,i)=>send({...item,url:item.url+i}));
  assert.equal(calls.length,2);
  for(const result of await Promise.all(blocked))assert.equal(result.status,429);
  const sync=send({op:'hub',action:'sync'},'downloads'), audio=send({op:'local'},'downloads');
  assert.deepEqual(calls.slice(2).map(c=>c.route),['/hub/sync','/hub/downloads']);
  calls.slice(2).forEach(c=>c.finish({ok:true}));
  assert.ok((await sync).ok&&(await audio).ok);
  advance(1);
  const again=send();
  assert.equal(calls.length,5);
  calls[4].finish();
  assert.deepEqual(await again,answer);
});

test('tabs share catalog slots and backoff only within the same page session',async()=>{
  const channels=new Set();
  class Channel{
    constructor(name){this.name=name;channels.add(this)}
    postMessage(data){for(const other of channels)if(other!==this&&other.name===this.name)other.onmessage({data})}
    close(){channels.delete(this)}
  }
  const a=fixture('one',Channel), b=fixture('one',Channel), c=fixture('other',Channel);
  const batch=Array.from({length:33},(_,i)=>a.send({...item,url:item.url+i}));
  const waiting=b.send();
  assert.equal(b.calls.length,0);
  a.calls[0].finish({error:'Busy'},{status:429,headers:{'Retry-After':'10'}});
  a.calls.slice(1).forEach(call=>call.finish());
  await Promise.all(batch);
  assert.equal((await waiting).status,429);
  assert.equal((await b.send()).status,429);
  assert.equal(b.calls.length,0);
  const other=c.send();
  c.calls[0].finish();
  assert.deepEqual(await other,answer);
});

test('simultaneous tabs keep a shared minute budget when reservations arrive asynchronously',async()=>{
  const channels=[],timers=[],pending=[];
  let now=0;
  class Channel{
    constructor(){channels.push(this)}
    postMessage(data){for(const peer of channels)if(peer!==this)queueMicrotask(()=>peer.onmessage({data}))}
  }
  const schedule=(fn,delay)=>timers.push({fn,at:now+delay});
  const tabs=[fixture('shared',Channel,schedule),fixture('shared',Channel,schedule)];
  // Both tabs reserve before either sees its peer's message. Repeat the
  // race at the dispatch cadence, then finish all accepted timers.
  for(;now<64000;now+=125){
    for(const tab of tabs){
      tab.advance(125);
      if(now<60000)pending.push(tab.send({...item,url:item.url+now}));
    }
    for(let i=timers.length-1;i>=0;i--)if(timers[i].at<=now)timers.splice(i,1)[0].fn();
    await Promise.resolve();
  }
  const calls=tabs.flatMap(tab=>tab.calls);
  assert.ok(calls.length>=480 && calls.length<=600,`dispatched ${calls.length} requests`);
  for(const call of calls)call.finish();
  const results=await Promise.all(pending);
  assert.equal(results.filter(r=>r.status===429).length,pending.length-calls.length);
});

test('a play lookup has reserved capacity during a background burst but is still bounded',async()=>{
  const timers=[];
  const {send,calls}=fixture('test',undefined,(fn,ms)=>timers.push({fn,ms}));
  const batch=Array.from({length:65},(_,i)=>send({...item,url:item.url+i}));
  assert.equal(calls.length,33);
  assert.equal((await send({...item,url:item.url+'overflow'})).status,429);
  const taps=Array.from({length:8},(_,i)=>send({...item,url:item.url+'tap'+i,foreground:true}));
  assert.ok(timers.slice(-8).every(t=>t.ms<=1000));
  assert.equal((await send({...item,url:item.url+'overflow',foreground:true})).status,429);
  for(const t of timers)t.fn();
  await Promise.resolve();
  for(const call of calls)call.finish();
  assert.ok((await Promise.all([...taps,...batch])).every(r=>r.status===200));
});

test('paces bursts before the server quota without delaying audio status',async()=>{
  const {send,calls}=fixture();
  const batch=Array.from({length:34},(_,i)=>send({...item,url:item.url+i}));
  assert.equal(calls.length,33);
  const status=send({op:'local'},'downloads');
  assert.equal(calls[33].route,'/hub/downloads');
  calls[33].finish({ok:true});
  assert.ok((await status).ok);
  await new Promise(resolve=>setTimeout(resolve,160));
  assert.equal(calls.length,35);
  for(const call of calls)if(call.route==='/hub/request')call.finish();
  assert.ok((await Promise.all(batch)).every(r=>r.status===200));
});

test('HTTP/1.1 keeps slots for the selected song and player while the catalog is slow',async()=>{
  const {send,calls}=fixture('slow',undefined,setTimeout,'http/1.1');
  const reads=Array.from({length:5},(_,i)=>send({...item,url:item.url+i}));
  assert.equal(calls.length,3);
  const tap=send({...item,url:item.url+'play',foreground:true});
  const control=send({op:'local'},'downloads');
  assert.deepEqual(calls.slice(3).map(r=>r.route),['/hub/request','/hub/downloads']);
  calls[4].finish({ok:true});
  calls[3].finish();
  assert.ok((await control).ok);
  assert.equal((await tap).status,200);
  calls[0].finish();
  await reads[0];
  assert.equal(calls.length,6);
  calls[1].finish({error:'Busy'},{status:429});
  calls[2].finish();
  calls[5].finish();
  assert.equal((await reads[4]).status,429);
  await Promise.all(reads);
  assert.equal(calls.length,6);
});

test('a stale guest request and a stale cooldown never reach the new account',async()=>{
  const {send,calls}=fixture();
  const old=send(), rate=send({...item,url:item.url+'1'});
  calls[1].finish({error:'busy'},{status:429});
  await rate;
  const link=send({op:'hub',action:'ticket'},'downloads');
  calls[2].finish({upgraded:true,mode:'account-example'});
  await link;
  const current=send();
  assert.equal(calls[3].mode,'account-example');
  calls[0].finish({error:'guest busy'},{status:429});
  await old;
  calls[3].finish();
  assert.deepEqual(await current,answer);
  const more=send();
  assert.equal(calls[4].mode,'account-example');
  calls[4].finish();
  await more;
});

test('a malformed rate limit response still backs off briefly and never blocks longer than a minute',async()=>{
  for(const header of [null,'-1','invalid','99999']){
    const {send,calls,advance}=fixture();
    const busy=send();
    calls[0].finish({},{status:429,headers:header?{'Retry-After':header}:{}});
    assert.equal((await busy).status,429);
    const again=send();
    assert.equal(calls.length,1);
    assert.equal((await again).status,429);
    advance(60000);
    const recovered=send();
    assert.equal(calls.length,2);
    calls[1].finish();
    assert.deepEqual(await recovered,answer);
  }
});

test('a late successful response is discarded after replacing the session',async()=>{
  const {send,calls}=fixture();
  const old=send();
  const link=send({op:'hub',action:'ticket'},'downloads');
  calls[1].finish({upgraded:true,mode:'account-example'});
  await link;
  calls[0].finish({status:200,body:'previous-user response'});
  const result=await old;
  assert.ok(result.error);
  assert.equal(result.body,undefined);
});

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
const {mobileSearches}=require('./discovery.cjs');
const {EventEmitter,once}=require('node:events');
const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=ziptest0001';
async function browser(base){
  const r=await fetch(base);
  await r.text();
  return {origin:base,'X-jPlay':'guest',cookie:r.headers.get('set-cookie').split(';')[0]};
}
function post(base,h,route,p){
  return fetch(base+'/hub/'+route,{method:'POST',headers:h,body:JSON.stringify(p)});
}
test('browser MP3 and single-use ordered ZIP only read files held by the issuing library',async t=>{
  const base=await fixture(t),a=await browser(base),b=await browser(base);
  const tracks=[{url,label:'Intro / ..\\ escape'},{url:null,label:'Missing'},{url,label:'Ending 🎵'}];
  const prepare=h=>post(base,h,'queue-zip',{tracks});
  assert.equal((await prepare(a)).status,404);
  assert.equal((await post(base,a,'downloads',{op:'start',tool:'yt-dlp',url})).status,200);
  assert.equal((await prepare(b)).status,404);
  assert.equal((await post(base,b,'mp3',tracks[0])).status,404);
  const mp3=await post(base,a,'mp3',tracks[0]);
  assert.equal(mp3.headers.get('content-type'),'audio/mpeg');
  assert.equal(await mp3.text(),'fixture:0123456789');
  const ticket=await (await prepare(a)).json();
  assert.equal(ticket.available,2);
  assert.equal(ticket.total,3);
  assert.match(ticket.download,/^\/hub\/queue-zip\/[\w-]{43}$/);
  const get=h=>fetch(base+ticket.download,{headers:{cookie:h.cookie}});
  assert.equal((await get(b)).status,404);
  const zip=await get(a);
  assert.equal(zip.status,200);
  assert.equal(zip.headers.get('content-type'),'application/zip');
  assert.match(zip.headers.get('content-disposition'),/jPlay-now-playing\.zip/);
  const bytes=Buffer.from(await zip.arrayBuffer()), end=bytes.length-22;
  assert.equal(bytes.readUInt32LE(end),0x06054b50);
  assert.equal(bytes.readUInt16LE(end+10),3);
  let at=bytes.readUInt32LE(end+16);
  const names=[],files=[];
  while(at<end){
    assert.equal(bytes.readUInt32LE(at),0x02014b50);
    const n=bytes.readUInt16LE(at+28),len=bytes.readUInt32LE(at+24),data=bytes.readUInt32LE(at+42)+30+n;
    names.push(bytes.subarray(at+46,at+46+n).toString());
    const payload=bytes.subarray(data,data+len);
    assert.equal(require('node:zlib').crc32(payload),bytes.readUInt32LE(at+16));
    files.push(payload.toString());
    at+=46+n;
  }
  assert.deepEqual(names,['01 - Intro . escape.mp3','03 - Ending 🎵.mp3','Unavailable songs.txt']);
  assert.equal(files[0],files[1]);assert.equal(files[0],'fixture:0123456789');
  assert.match(files[2],/02 - Missing/);
  assert.equal((await get(a)).status,404);
});
test('Downbeat guest exports use only the requested recording in that session',async t=>{
  const base=await fixture(t),a=await browser(base),b=await browser(base);
  const request={url,source:'downbeat',label:'Song'};
  const start={...request,op:'start',tool:'yt-dlp',cache:true,format:'original',offline:true};
  assert.equal((await post(base,a,'downloads',{...start,url:url+'&list=test'})).status,400);
  assert.equal((await post(base,a,'downloads',start)).status,200);
  const batch={tracks:[request,{...request,url:null,key:'unavailable'},{...request,label:'Repeat'}]};
  assert.equal((await post(base,b,'queue-zip',batch)).status,404);
  assert.equal((await post(base,a,'queue-zip',{tracks:[{...request,url:'https://soundcloud.com/a/b'}]})).status,400);
  const zip=await (await post(base,a,'queue-zip',batch)).json();
  assert.equal(zip.total,3);
  assert.equal(zip.available,2);
  assert.equal((await fetch(base+zip.download,{headers:{cookie:b.cookie}})).status,404);
  const archive=await fetch(base+zip.download,{headers:{cookie:a.cookie}});
  assert.equal(archive.status,200);
  const body=Buffer.from(await archive.arrayBuffer()).toString('latin1');
  assert.match(body,/01 - Song\.mp3/);
  assert.match(body,/03 - Repeat\.mp3/);
  assert.match(body,/Unavailable songs.txt/);
  assert.equal((await post(base,b,'mp3',request)).status,404);
  assert.equal((await post(base,a,'mp3',{...request,url:'https://soundcloud.com/a/b'})).status,400);
  assert.equal((await post(base,a,'mp3',{...request,url:url.slice(0,-1)+'2'})).status,404);
  const res=await post(base,a,'mp3',request);
  assert.equal(res.headers.get('content-type'),'audio/mpeg');
  assert.equal(await res.text(),'fixture:0123456789');
  // Re-exporting a held Downbeat recording never spends a provider request
  // or the shared address's ordinary MP3 allowance.
  for(let i=0;i<32;i++){
    const repeated=await post(base,a,'mp3',request);
    assert.equal(repeated.status,200);
    assert.equal(await repeated.text(),'fixture:0123456789');
  }
  assert.equal((await post(base,b,'mp3',request)).status,404);
  assert.equal((await post(base,a,'mp3',{url,label:'Regular export'})).status,200);
});
test('only an admin can make public metadata available to anonymous guests and signed-in users',async t=>{
  const lifecycle={admin:key(),youtube:async address=>{
    if(new URL(address).pathname.endsWith('/search'))return Response.json({items:[{id:{videoId:'fixture0001'}}]});
    return Response.json({items:[{id:'fixture0001',snippet:{title:'Example remix',channelTitle:'Example',channelId:'UC0123456789012345678901',publishedAt:'2026-10-18T00:00:00Z'},
      status:{privacyStatus:'public',uploadStatus:'processed'},contentDetails:{duration:'PT3M30S'}}]});
  }};
  const base=await fixture(t,undefined,lifecycle),admin=await browser(base),guest=await browser(base);
  const auth=await post(base,admin,'account',{action:'register',name:'Owner',password:key()});
  admin.cookie=auth.headers.get('set-cookie').split(';')[0]; admin['X-jPlay']=(await auth.json()).mode;
  const info=async h=>(await (await post(base,h,'info',{})).json()).youtubePublic;
  const apiKey=key();
  const configure={action:'youtube',apiKey,publicCatalog:true};
  const search=async h=>(await post(base,h,'youtube-public',{query:'Example remix',limit:10})).json();
  assert.equal(await info(guest),false);
  assert.equal((await post(base,guest,'admin',configure)).status,403);
  assert.equal((await post(base,admin,'admin',{action:'unlock',password:lifecycle.admin})).status,200);
  assert.equal((await post(base,admin,'admin',configure)).status,200);
  for(const h of [guest,admin]){
    assert.equal(await info(h),true);
    const result=await search(h);
    assert.equal(result.items[0]?.id,'fixture0001');
    assert.ok(!JSON.stringify(result).includes(apiKey));
  }
  assert.equal((await post(base,admin,'admin',{action:'youtube',publicCatalog:false})).status,200);
  assert.deepEqual(await search(guest),{items:[],status:'disabled'});
});
test('public search results travel only to the requesting discovery worker and respect the personal toggle',async()=>{
  for(const enabled of [true,false]){
    const worker=new EventEmitter();
    worker.terminate=()=>{};
    worker.postMessage=response=>worker.emit('reply',response);
    const calls=[];
    const official={id:'fixture0001',title:'Example',channelTitle:'Artist - Topic'};
    const fan={id:'fixture0002',title:'Example (fan remix)',channelTitle:'Artist - Topic'};
    const instance=mobileSearches({youtube:{publicEnabled:()=>true,search:async(q,limit,background)=>{
      calls.push({q,limit,background});return [official,fan];
    }},workerFactory:opts=>{
      assert.equal(opts.publicCatalog,true);return worker;
    }});
    try{
      instance.handle('owner',{action:'start',fields:{settings:{include_unofficial:enabled}},body:{},seeds:[],feedback:[],avoid:[]});
      const response=once(worker,'reply');
      worker.emit('message',{catalogId:1,query:'Example remix',limit:5});
      assert.deepEqual((await response)[0],{catalogId:1,items:enabled?[official,fan]:[]});
      assert.equal(calls.length,Number(enabled));
      const fallback=once(worker,'reply');
      worker.emit('message',{catalogId:2,query:'Example',limit:5,fallback:true});
      assert.deepEqual((await fallback)[0],{catalogId:2,items:[official]});
      assert.ok(calls.every(c=>c.background===true));
    }finally{instance.close()}
  }
});

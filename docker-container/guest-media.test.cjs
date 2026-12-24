'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
const {State}=require('./state.cjs');
const {accounts}=require('./accounts.cjs');
const {savedAudio}=require('./saved-audio.cjs');

const source=n=>'https://music.youtube.com/watch?v='+String(n).padStart(11,'0');
const track={key:'dz:1',provider:'deezer',title:'Silent fixture'};

// Replace only FFmpeg in the disposable server. The real queue still registers,
// validates and serves the manifest and relative segment through HTTP.
async function encode(_,args){
  const segment=args[args.indexOf('-hls_segment_filename')+1].replace('%d','0');
  fs.writeFileSync(segment,Buffer.alloc(188));
  fs.writeFileSync(args.at(-1),['#EXTM3U','#EXTINF:1,',path.basename(segment),'#EXT-X-ENDLIST'].join('\n'));
}
function seed(root){
  const state=new State(root);
  try{
    const owner=accounts(state,root).privateBrowser('Owner');
    const saved=savedAudio(state.db,root,()=>({savedGb:1,savedBytes:0}));
    const worker=saved.attach({localFile:()=>null},path.join(root,'Accounts',owner.id,'Audio'));
    for(const n of [1,2]){
      const file=path.join(root,n+'.mp3');
      fs.writeFileSync(file,Buffer.alloc(128));
      assert.deepEqual(worker.saveUpload('dz:'+n,source(n),file).saved,['dz:'+n]);
    }
    return {'X-jPlay':'account-'+owner.id,cookie:'jp='+owner.secret};
  }finally{state.db.close()}
}

test('cookie-free guest media is limited to the current shared starter and live guest',{timeout:20000},async t=>{
  const life={admin:randomBytes(24).toString('hex')};
  await fixture(t,undefined,life);
  let owner;
  let base=await life.restart(()=>{
    owner=seed(life.data);
    fs.appendFileSync(path.join(life.data,'..','apple-queue.cjs'),
      '\nmodule.exports.appleQueue=root=>appleQueue(root,{encode:('+encode.toString()+')});\n');
  });
  async function post(headers,route,data={},status=200){
    const res=await fetch(base+'/hub/'+route,{method:'POST',headers:{...headers,origin:base},body:JSON.stringify(data)});
    assert.equal(res.status,status,route+' HTTP '+res.status);
    return res.json();
  }
  async function guest(){
    const res=await fetch(base);
    const script=(await res.text()).match(/<script [^>]*src="\/hub\.js[^>]*>/)?.[0];
    const pass=script?.match(/data-guest-audio="([0-9a-f]{32})"/)?.[1];
    assert.ok(pass,'guest page must issue a media pass on hub.js');
    return {pass,headers:{'X-jPlay':'guest',cookie:res.headers.get('set-cookie').split(';')[0]}};
  }
  const publish=enabled=>post(owner,'admin',{action:'guest-start',enabled,queue:[track],sources:[[track.key,source(1)]]});
  await post(owner,'admin',{action:'unlock',password:life.admin});
  assert.equal((await publish(true)).guestCount,1);
  assert.doesNotMatch(await (await fetch(base,{headers:owner})).text(),/data-guest-audio=/);
  const {pass,headers}=await guest(),other=await guest();
  assert.notEqual(pass,other.pass);
  const wrong=randomBytes(16).toString('hex');
  const audio=(url=source(1),key=pass)=>'/local-audio?u='+encodeURIComponent(url)+'&jp_guest='+key+'&apple=1';
  async function get(route,status,extra={}){
    const res=await fetch(base+route,{headers:extra});
    assert.equal(res.status,status,route.split('?')[0].split('/').at(-1)+' HTTP '+res.status);
    assert.equal(res.headers.has('set-cookie'),false);
    return res;
  }
  await post({'X-jPlay':'guest'},'guest-start?jp_guest='+pass,{},401);
  await get(audio(),404);
  assert.deepEqual((await post(headers,'guest-start')).sources,[[track.key,source(1)]]);
  const range=await get(audio(),206,{range:'bytes=4-11'});
  assert.equal(range.headers.get('content-range'),'bytes 4-11/128');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),Buffer.alloc(8));
  await get(audio(source(2)),404);
  await get(audio(source(1),other.pass),404);
  await get(audio(source(1),wrong),401);
  await get(audio(),401,{cookie:'jp=invalid'});
  await get(audio(),401,{authorization:'Bearer invalid'});
  await get(audio(),404,{cookie:other.headers.cookie});
  await get(audio(),403,{'sec-fetch-site':'cross-site'});
  await get(audio().replace('&apple=1',''),401);
  await get('/hub.js?jp_guest='+pass,401);
  await post({'X-jPlay':'guest'},'info?jp_guest='+pass,{},401);

  // A real file in the guest's personal cache is available only with its cookie.
  const personal='https://music.youtube.com/watch?v=ziptest0001';
  await post(headers,'downloads',{op:'start',url:personal,tool:'yt-dlp',cache:true});
  await get(audio(personal),200,{cookie:headers.cookie});
  await get(audio(personal),404);

  const id=randomBytes(16).toString('hex'),root='/hub/apple-queue/'+id+'/';
  const media=root+pass+'/';
  await post(headers,'apple-queue',{id,urls:[source(1)]});
  const playlist=await (await get(media+'queue.m3u8',200)).text();
  assert.match(playlist,/^0-0\.ts$/m);
  assert.deepEqual(Buffer.from(await (await get(media+'0-0.ts',200)).arrayBuffer()),Buffer.alloc(188));
  await get(media+'timeline.json',200);
  await get(root+wrong+'/queue.m3u8',401);
  await get(root+other.pass+'/0-0.ts',404);
  const personalId=randomBytes(16).toString('hex'),privateRoot='/hub/apple-queue/'+personalId+'/'+pass+'/';
  await post(headers,'apple-queue',{id:personalId,urls:[personal]});
  await get(privateRoot+'queue.m3u8',200,{cookie:headers.cookie});
  for(const part of ['queue.m3u8','timeline.json','0-0.ts'])await get(privateRoot+part,404);

  await publish(false);
  await get(audio(),404);
  await get(media+'0-0.ts',404);
  await get(media+'queue.m3u8',404);
  await publish(true);
  await get(audio(),404);
  await post(headers,'guest-start');
  await get(audio(),200);
  await post(headers,'ticket');
  await get(audio(),401);
  await get(media+'0-0.ts',401);

  // An active browser survives a restart, but its previous media URL does not.
  await post(other.headers,'guest-start');
  const stale=audio(source(1),other.pass);
  await get(stale,200);
  base=await life.restart();
  await get(stale,401);
  await get(stale,200,{cookie:other.headers.cookie});
});

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
const token=()=>randomBytes(32).toString('base64url');
const source=id=>'https://music.youtube.com/watch?v='+id;
const media=url=>'/local-audio?u='+encodeURIComponent(url)+'&apple=1';

test('CarPlay returns the linked browser’s ready queue in visible order and rechecks its cookie for every range',async t=>{
  const base=await fixture(t);
  const post=async(headers,route,input)=>{
    const response=await fetch(base+'/hub/'+route,{method:'POST',headers,body:JSON.stringify(input)});
    assert.equal(response.status,200,route);
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  };
  async function library(){
    const syncKey=token();
    const linked=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
    const phone={'X-jPlay':'1',authorization:'Bearer '+linked.secret};
    const web={origin:base,'X-jPlay':'guest'};
    await post(web,'pair',{code:syncKey});
    return {phone,web,library:linked.library};
  }
  const a=await library(),b=await library();
  const read=(headers,status=200)=>fetch(base+'/hub/carplay',{headers}).then(async r=>{
    assert.equal(r.status,status);
    assert.match(r.headers.get('cache-control'),/no-store/);
    return r.json();
  });
  await read({},401);
  await read(a.phone,403);
  await read({cookie:a.web.cookie,origin:'https://other.invalid'},403);
  const guest=await fetch(base);await guest.text();
  await read({cookie:guest.headers.get('set-cookie').split(';')[0]},403);
  const first=source('ziptest0001'),last=source('fixture0002'),missing=source('fixture0003'),extra=source('fixture0004');
  const start=url=>post(a.web,'downloads',{op:'start',tool:'yt-dlp',cache:true,url});
  for(const url of [last,extra,first])await start(url);
  const rows=[
    {key:'first',title:'One',artists:['A','B'],url:first,private:'secret'},
    {key:'missing',title:'Two',url:missing},
    {key:'last',title:'Three',artist:'C',url:last},
    {key:'file:///private/song',title:'Private',url:first},
    {key:'local',provider:'imported',title:'Imported',url:last},
    {key:'radio',kind:'radio-programme',title:'Radio',url:first},
    {key:'signed',title:'Signed',url:first+'&token=private'}
  ];
  const queue={result:{items:rows.map(track=>({track}))}};
  const sync={library:a.library,since:0,changes:{queue},events:[],cachedSources:[['outside',extra]],
    queueOrder:{version:0,keys:['last','missing','first']}};
  const saved=await post(a.phone,'sync',sync);
  await post(a.phone,'playhead',{library:a.library,client:'fixture-car',action:'claim',point:{
    key:'first',session:'play',durationMs:120000,positionMs:1000,playing:true,order:['first','last']}});
  const result=await read({cookie:a.web.cookie});
  assert.deepEqual(result,{currentKey:'first',items:[
    {key:'last',title:'Three',artist:'C',url:media(last)},
    {key:'first',title:'One',artist:'A, B',url:media(first)}
  ]});
  const unchanged=await post(a.phone,'sync',{library:a.library,since:saved.rev,events:[],changes:{}});
  assert.equal(unchanged.rev,saved.rev);
  // The same queue in an account without those files must produce no URLs.
  await post(b.phone,'sync',{...sync,library:b.library});
  assert.deepEqual(await read({cookie:b.web.cookie}),{items:[]});
  const range=who=>fetch(base+result.items[1].url,{headers:{cookie:who.web.cookie,range:'bytes=8-11'}});
  const audio=await range(a);
  assert.equal(audio.status,206);
  assert.equal(audio.headers.get('content-type'),'audio/mpeg');
  assert.equal(await audio.text(),'0123');
  assert.equal((await range(b)).status,404);
  await post(a.phone,'rotate',{syncKey:token()});
  await read({cookie:a.web.cookie},401);
  assert.equal((await range(a)).status,401);
});

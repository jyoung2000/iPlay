'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');

test('public playlist snapshots are scoped, sanitized, updateable, and revocable from a linked phone',async t=>{
  const lifecycle={};
  let base=await fixture(t,null,lifecycle);
  const guest=async()=>({cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0],'X-jPlay':'guest'});
  async function send(headers,action,data,status=200){
    const response=await fetch(base+'/hub/'+action,{method:'POST',headers:{...headers,...(headers.cookie?{origin:base}:{})},body:JSON.stringify(data)});
    assert.equal(response.status,status,action+' '+data.action);
    if(response.headers.has('set-cookie'))headers.cookie=response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  const viewer=await guest(), owner=await guest(), other=await guest();
  const syncKey=randomBytes(32).toString('base64url');
  const {secret,library}=await send({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  owner['X-jPlay']=(await send(owner,'pair',{code:syncKey})).mode||'web';
  const stranger=await send(other,'account',{action:'register',name:'OtherListener',password:randomBytes(20).toString('hex')});
  other['X-jPlay']=stranger.mode;
  const song={title:'First',artist:'Fixture',provider:'deezer',platform_id:'245'};
  const publish={action:'publish',list:'my-list',library,name:'Friends',tracks:[{...song,url:'private',played:123},
    {provider:'imported',title:'Private file',platform_id:'private',url:'file:///private'}]};
  const share=(who,body,status)=>send(who,'playlist-link',body,status);
  await share(viewer,publish,403);
  const {token,count}=await share(owner,publish);
  assert.equal(count,1);
  const open={action:'open',token};
  assert.deepEqual(await share(viewer,open),{name:'Friends',tracks:[song]});
  await share(other,{...publish,action:'revoke'},409);
  assert.equal((await share(other,{action:'status',library:(await send(other,'info',{})).library,list:publish.list})).token,null);
  assert.equal((await share(phone,{...publish,name:'Updated'})).token,token);
  const manage={action:'status',library,list:'all'};
  assert.deepEqual((await share(phone,manage)).others,[{list:'my-list',name:'Updated'}]);
  assert.deepEqual((await share(other,{...manage,library:(await send(other,'info',{})).library})).others,[]);
  base=await lifecycle.restart();
  assert.equal((await share(viewer,open)).name,'Updated');
  await share(phone,{action:'revoke',library,list:publish.list});
  await share(viewer,open,404);
  assert.deepEqual((await share(phone,manage)).others,[]);
  assert.notEqual((await share(owner,publish)).token,token);
});

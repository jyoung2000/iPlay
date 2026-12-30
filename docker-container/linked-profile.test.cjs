'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
const key=()=>randomBytes(32).toString('base64url');

// The fixture launches a disposable local server with a fresh database and offline providers.
async function linked(t, registered, webDir){
  const base=await fixture(t,webDir);
  async function browser(){
    const page=await fetch(base);
    await page.text();
    return {origin:base,cookie:page.headers.get('set-cookie').split(';')[0],'X-jPlay':'guest'};
  }
  async function post(headers,route,data={},status=200){
    const response=await fetch(base+'/hub/'+route,{method:'POST',headers,body:JSON.stringify(data)});
    const body=await response.json();
    assert.equal(response.status,status,route+' '+(data.action||''));
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      const page=await fetch(base,{headers:{cookie:headers.cookie}});
      headers['X-jPlay']=(await page.text()).match(/data-mode="([^"]+)"/)[1];
    }
    return body;
  }
  const owner=await browser(),viewer=await browser();
  const password=key(),email='private@example.test';
  if(registered)await post(owner,'account',{action:'register',name:'Listener',email,password});
  const code=registered?(await post(owner,'ticket')).code:'new-private-library';
  const syncKey=key();
  const pair=await post({'X-jPlay':'1'},'pair',{code,syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+pair.secret};
  await post(viewer,'pair',{code:syncKey});
  return {post,owner,viewer,phone,password,email,syncKey,browser,base,library:pair.library};
}

if(process.env.JPLAY_QUEUE_UI==='1')test('mobile Discover changes the linked phone algorithm and accepts its change back',{timeout:45000},async t=>{
  const {post,owner,phone,base,library}=await linked(t,true,require('node:path').resolve(__dirname,'../discovery-demo/web/dist'));
  const {chromium}=require('playwright');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const [name,value]=owner.cookie.split('=');
  await context.addCookies([{url:base,name,value}]);
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  await page.goto(base);
  const picker=page.getByRole('combobox',{name:'Current algorithm'});
  await picker.getByRole('option',{name:"Listener's default",exact:true}).waitFor({state:'attached'});
  await picker.selectOption({label:'Manage algorithms…'});
  await page.getByRole('button',{name:'Create',exact:true}).click();
  await page.getByRole('textbox',{name:'Name for the new algorithm'}).fill('Drive');
  await page.getByRole('button',{name:'Create algorithm',exact:true}).click();
  const sync=(since=0,changes={})=>post(phone,'sync',{library,since,changes,events:[]});
  async function waitForSelection(match){
    for(let i=0;i<40;i++){
      const result=await sync();
      if(match(result.records.preferences))return result;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.fail('the paired phone did not receive the selection');
  }
  const created=await waitForSelection(p=>p?.algorithms?.[0]?.name==='Drive' && p.active_algorithm===p.algorithms[0].id);
  const drive=created.records.preferences.active_algorithm;
  await page.goto(base);
  await picker.getByRole('option',{name:'Drive',exact:true}).waitFor({state:'attached'});
  assert.equal(await picker.inputValue(),drive);
  await post(phone,'profile',{action:'name',name:'New listener'});
  await picker.getByRole('option',{name:"New listener's default",exact:true}).waitFor({state:'attached',timeout:20000});
  assert.equal(await picker.inputValue(),drive);
  assert.equal(await picker.getByRole('option',{name:"Listener's default",exact:true}).count(),0);
  await picker.selectOption({label:"New listener's default"});
  const reset=await waitForSelection(p=>p?.active_algorithm==='airwave-default');
  await sync(reset.rev,{preferences:{...reset.records.preferences,active_algorithm:drive}});
  await page.waitForFunction(id=>document.querySelector('.sound__choice select')?.value===id,drive,{timeout:15000});
});

test('a linked browser and phone can edit display details without owner access',async t=>{
  const {post,owner,viewer,phone,password,email,syncKey,browser}=await linked(t,true);
  const info=await post(viewer,'info');
  assert.equal(info.viewer,true);
  assert.equal(info.canSetPassword,true);
  assert.equal(info.hasPassword,true);
  for(const field of ['email','signInName','verifier','salt'])assert.ok(!(field in info));
  await post(await browser(),'profile',{action:'read'},403);
  await post(viewer,'email',{email:'not-owner@example.test'},403);
  let changedPassword=key();
  await post(viewer,'password',{password:changedPassword});
  await post(viewer,'profile',{action:'claim',password:key(),code:syncKey},403);
  await post(viewer,'profile',{action:'signin',password:key()},403);
  await post(phone,'profile',{action:'signin',password},403);
  for(const device of [viewer,phone]){
    await post(device,'profile',{action:'email',email:'not-owner@example.test'},403);
    changedPassword=key();
    await post(device,'password',{password:changedPassword});
    await post(device,'profile',{action:'avatar',avatar:'https://invalid.local/photo'},400);
    await post(device,'profile',{action:'name',name:' '},400);
  }
  assert.deepEqual(await post(viewer,'profile',{action:'name',name:'New name',email:'ignored@example.test'}),
    {name:'New name',avatar:null});
  assert.deepEqual(await post(phone,'profile',{action:'avatar',avatar:'wave'}),{name:'New name',avatar:'wave'});
  assert.deepEqual(await post(viewer,'profile',{action:'read'}),{name:'New name',avatar:'wave'});
  const pixels='pixels:'+Buffer.alloc(96*96*4,100).toString('base64');
  const changed=await post(phone,'profile',{action:'avatar',avatar:pixels});
  assert.ok(changed.png.startsWith('iVBORw0KGgo'));
  assert.equal((await post(owner,'info')).avatar,changed.avatar);
  assert.equal((await post(viewer,'info')).viewer,true);
  const prior={...viewer};
  assert.deepEqual(await post(viewer,'profile',{action:'signin',password:changedPassword}),{ok:true});
  await post(prior,'info',{},401);
  const signed=await post(viewer,'info');
  assert.equal(signed.email,email);
  assert.equal(signed.signInName,'Listener');
  assert.equal(signed.viewer,false);
  assert.equal(signed.library,info.library);
  assert.equal((await post(viewer,'admin',{action:'status'})).admin,false);
});

test('a new phone library needs the current code for a one-time claim and keeps its library',async t=>{
  const {post,viewer,syncKey,browser}=await linked(t,false);
  const initial=await post(viewer,'info');
  assert.equal(initial.canSetPassword,true);
  assert.equal(initial.hasPassword,false);
  const password=key();
  await post(viewer,'password',{password});
  await post(viewer,'profile',{action:'signin',password});
  const signed=await post(viewer,'info');
  assert.equal(signed.viewer,false);
  assert.equal(signed.hasPassword,true);
  assert.equal(signed.library,initial.library);
  const other=await browser();
  await post(other,'pair',{code:syncKey});
  assert.equal((await post(other,'info')).viewer,true);
  await post(other,'profile',{action:'signin',password:key()},403);
  await post(other,'profile',{action:'signin',password});
  assert.equal((await post(other,'info')).viewer,false);
});

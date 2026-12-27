const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const {State}=require('./state.cjs');
const {accounts}=require('./accounts.cjs');
const fs=require('node:fs');
const base='http://127.0.0.1:14546';
const random=()=>randomBytes(24).toString('hex');
test('refresh invalidates other devices and pending codes, global logout preserves library and unrelated accounts',async t=>{
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'jplay-reset-'));
  const state=new State(dir),auth=accounts(state,dir);
  t.after(()=>{state.db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const login={name:'Tester',password:random(),action:'login'};
  const owner=await auth.authenticate({...login,action:'register'});
  const other=await auth.authenticate({...login,action:'register',name:'Other'});
  const id=auth.profile(owner.secret).id;
  const key=()=>randomBytes(32).toString('base64url');
  const first=key(),phone=auth.pair(auth.ticket(id),first,'Android');
  const desktop=await auth.authenticate(login,'Windows',{platform:'windows'});
  const viewer=auth.pair(first,null,'Browser');
  const ticket=auth.ticket(id);
  auth.library({id},s=>s.sync({library:s.library,since:0,changes:{mood_manual:['rock']},events:[]}));
  assert.equal(auth.resetLinks(viewer.secret),null);
  assert.equal(auth.resetLinks(viewer.secret,true),null);
  const renewed=auth.resetLinks(phone.secret);
  assert.equal(renewed.revoked,3);
  assert.ok(renewed.code.length===43 && renewed.code!==first);
  assert.ok(!auth.pair(first,null,'Old')&&!auth.pair(ticket,key(),'Expired'));
  for(const session of [owner,desktop,viewer])assert.ok(!state.device(session.secret)&&!auth.profile(session.secret));
  assert.equal(auth.profile(phone.secret).id,id);
  const reconnected=auth.pair(renewed.code,null,'New');
  const account=await auth.authenticate(login);
  const next=auth.resetLinks(account.secret);
  assert.ok(!state.device(phone.secret)&&!state.device(reconnected.secret));
  const linked=auth.pair(next.code,null,'Browser');
  assert.ok(linked);
  const pending=auth.ticket(id);
  assert.deepEqual(auth.resetLinks(account.secret,true),{ok:true,revoked:2});
  assert.ok(!state.device(linked.secret)&&!state.device(account.secret));
  assert.ok(!auth.pair(next.code,null,'Old')&&!auth.pair(pending,key(),'Old'));
  assert.ok(auth.profile(other.secret));
  const restored=auth.profile((await auth.authenticate(login)).secret);
  assert.equal(restored.id,id);
  assert.deepEqual(auth.library(restored,s=>s.sync({library:s.library,since:0,changes:{},events:[]})).records.mood_manual,['rock']);
  const privatePhone=auth.privatePhone(key(),'New phone');
  assert.deepEqual(auth.resetLinks(privatePhone.secret,true),{needsSignIn:true});
  assert.ok(auth.profile(privatePhone.secret));
});
test('personal taste, mood and playlists survive restart, stay private and survive owner rotation', async t=>{
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'jplay-account-'));
  let state=new State(dir), auth=accounts(state,dir);
  t.after(()=>{state.db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const data={action:'register',name:'Test',email:'first@example.test',password:random()};
  const one=await auth.authenticate(data);
  const user=auth.profile(one.secret);
  const changes={mood_manual:['rock'],'playlist:mine':{name:'Mine',id:'mine',entries:[]},preferences:{adventurous:0.7}};
  const events=[{event_id:'one',key:'abc',kind:'like',ts:1}];
  auth.library(user,s=>s.sync({library:s.library,since:0,changes,events}));
  state.db.close();state=new State(dir);auth=accounts(state,dir);
  const second=await auth.authenticate({...data,name:'Second',email:'second@example.test'});
  const read=secret=>auth.library(auth.profile(secret),s=>s.sync({library:s.library,since:0,changes:{},events:[]}));
  assert.deepEqual(read(second.secret).records,{});
  assert.equal(await auth.authenticate({...data,action:'login',password:random()}),null);
  assert.equal(await auth.authenticate(data),null);
  const next=await auth.authenticate({...data,action:'login',email:data.email.toUpperCase()});
  assert.ok(state.pair(state.code(),'android','Phone',randomBytes(32).toString('base64url')));
  assert.deepEqual(read(next.secret).records,changes);
  assert.deepEqual(read(one.secret).feedback,events);
  state.revoke(one.secret);
  assert.equal(auth.profile(one.secret),undefined);
  assert.equal(auth.profile(next.secret).name,'Test');
  assert.equal(auth.profile(next.secret).displayName,'Test');
  assert.ok(auth.displayName(user.id,'Stage Name'));
  assert.equal(auth.profile(next.secret).displayName,'Stage Name');
  assert.equal(auth.profile(next.secret).name,'Test');
  assert.equal(auth.displayName(user.id,''),false);
});

test('responsive Settings history and account registration, sign out and sign in',{skip:process.env.JPLAY_SMOKE!=='1',timeout:65000},async t=>{
  const name='jplay-check-167';
  assert.ok(JSON.parse(execFileSync('docker',['inspect','--format','{{json .HostConfig.Tmpfs}}',name]))['/data']);
  assert.equal(execFileSync('docker',['port',name,'4546/tcp']).toString().trim(),'127.0.0.1:14546');
  const browser=await chromium.launch({executablePath:chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  await page.addInitScript(()=>localStorage.setItem('jplay.play-log.v1',JSON.stringify(
    Array.from({length:35},(_,i)=>({title:'Track '+i,artist:'An artist',at:Date.now()-i*1000})))));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const settings=()=>page.getByRole('button',{name:'Settings',exact:true}).first().click();
  for(const width of [1440,820,390]){
    await page.setViewportSize({width,height:900});
    await page.getByRole('button',{name:'My Music',exact:true}).first().click();
    const account=page.locator('.music-profile');
    await account.waitFor();
    assert.equal(await account.locator('span:last-child').last().innerText(),'Guest');
    const icon=await account.locator('.jplay-avatar').boundingBox();
    const label=await account.locator('span:last-child').last().boundingBox();
    const heading=await page.locator('#saved-h').boundingBox();
    assert.ok(icon.y>=heading.y+heading.height-1 && label.x>=icon.x+icon.width && label.width>0);
    assert.ok(Math.abs(icon.y+icon.height/2-label.y-label.height/2)<2);
    await page.getByRole('button',{name:'My Algorithm',exact:true}).first().click();
    assert.match(await page.locator('.profile-open .profile-preload').innerText(),/^\d+ songs? preloaded$/);
    await page.locator('.profile .card__icon').first().waitFor();
    const aligned=await page.locator('.profile .card__icon').evaluateAll(icons=>icons.every(icon=>{
      const i=icon.getBoundingClientRect(),h=icon.nextElementSibling.getBoundingClientRect();
      return h.left>=i.right && Math.abs((i.top+i.bottom)-(h.top+h.bottom))<3 && h.right<=innerWidth+1;
    }));
    assert.ok(aligned,'Profile icon alignment at '+width);
    await page.getByRole('button',{name:'jPlay · Back to Discover'}).first().click();
    await page.locator('.side__item[aria-label=Discover][aria-current=page]').waitFor();

  }
  await settings();
  await page.getByRole('button',{name:'Go to Listening history'}).click();
  const controls=page.locator('.listen-log__tools');
  await controls.waitFor();
  for(const width of [1440,820,390,320]){
    await page.setViewportSize({width,height:900});
    await page.getByRole('button',{name:'Clear history',exact:true}).first().click();
    const inside=await controls.evaluate(el=>{
      const box=el.closest('.listen-log').getBoundingClientRect();
      const list=el.closest('.listen-log').querySelector('ol').getBoundingClientRect();
      return Array.from(el.querySelectorAll('select,button')).every(control=>{
        const r=control.getBoundingClientRect();
        return r.left>=Math.max(-1,box.left-1)&&r.right<=Math.min(innerWidth+1,box.right+1)&&r.bottom<=list.top;
      });
    });
    assert.ok(inside,'History controls at '+width);
    await controls.getByText('Cancel').click();
  }
  await controls.locator('select').selectOption('old');
  assert.equal(await page.locator('.listen-log li strong').first().innerText(),'Track 34');
  const form=page.locator('form[aria-label="jPlay account"]');
  const email=random()+'@example.test',password=random();
  async function signIn(register){
    await page.getByRole('button',{name:'My Music',exact:true}).first().click();
    await page.locator('.music-profile').click();
    if(register){
      await form.getByText('Create account').click();
      await form.locator('[name=name]').fill('Personal library');
    }
    if(!register)await form.locator('[name=name]').fill(email);
    await form.locator('[name=password]').fill(password);
    await form.locator('button[type=submit]').click();
    await page.waitForFunction(()=>window.AirwaveNative?.account);
    await page.getByRole('button',{name:'My Music',exact:true}).first().click();
    await page.getByRole('button',{name:'Open profile for Personal library'}).waitFor();
    assert.equal(await page.locator('.music-profile > span:last-child').innerText(),'Personal library');
    const res=await page.evaluate(async()=> (await fetch('/hub/work',{method:'POST',headers:{'X-jPlay':window.AirwaveNative.hubMode},body:'{}'})).status);
    assert.equal(res,403);
  }
  await signIn(true);
  await page.locator('.music-profile').click();
  await page.getByLabel('Add email (optional)').fill(email);
  await page.getByRole('button',{name:'Save email'}).click();
  await page.getByText('Email saved.').waitFor();
  await page.getByRole('button',{name:'Done',exact:true}).click();
  await page.getByRole('button',{name:'My Algorithm',exact:true}).first().click();
  await page.getByRole('button',{name:'Sync code',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('Export account data').click()]);
  const profile=JSON.parse(fs.readFileSync(await download.path()));
  assert.equal(profile.email,email);
  assert.equal(profile.name,'Personal library');
  assert.ok(!('verifier' in profile));
  await page.getByText('Generate Android code').click();
  const code=await page.getByLabel('One-time Android code').inputValue();
  const reply=await fetch(base+'/hub/pair',{method:'POST',headers:{'X-jPlay':'1'},body:JSON.stringify({code,syncKey:randomBytes(32).toString('base64url')})});
  assert.equal(reply.status,200);
  const phone=await reply.json();
  const headers={'X-jPlay':'1',authorization:'Bearer '+phone.secret};
  const sync=await fetch(base+'/hub/sync',{method:'POST',headers,body:JSON.stringify({library:phone.library,since:0,changes:{},events:[]})});
  assert.equal(sync.status,200);
  assert.equal((await fetch(base+'/hub/admin',{method:'POST',headers,body:'{}'})).status,403);
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await page.waitForFunction(()=>window.AirwaveNative?.hubMode==='guest');
  await settings();
  await signIn(false);
});

test('a sync-code-only account can set a password and sign in with the sync code', async () => {
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'jplay-syncpass-'));
  const state=new State(dir), auth=accounts(state,dir);
  try {
    const key=randomBytes(32).toString('base64url');
    const phone=auth.privatePhone(key,'Phone');
    assert.ok(phone);
    const profile=auth.profile(phone.secret);
    assert.equal(profile.name,'Android library');
    assert.equal(await auth.authenticate({action:'login',code:key,password:'old-password-123'},'Web'),null);
    assert.equal(await auth.password(profile.id,'sync-pass-12345'),true);
    const login=await auth.authenticate({action:'login',code:key,password:'sync-pass-12345'},'Web');
    assert.ok(login?.secret);
    assert.equal(auth.profile(login.secret).id,profile.id);
    assert.equal(await auth.authenticate({action:'login',code:key,password:'wrong-password-1'},'Web'),null);
  } finally { state.db.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});

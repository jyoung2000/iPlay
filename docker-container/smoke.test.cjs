'use strict';
// Only run against a disposable instance. No host library or credentials are used.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const base='http://127.0.0.1:14546';
test('guest, music import, Android ownership, browser linking, private media and session control',{skip:process.env.JPLAY_SMOKE!=='1',timeout:110000},async(t)=>{
  const name='jplay-check-170';
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const mounts=JSON.parse(docker('inspect','--format','{{json .HostConfig.Tmpfs}}',name));
  assert.ok(mounts['/data']);
  assert.equal(docker('port',name,'4546/tcp'),'127.0.0.1:14546');
  const code=docker('exec',name,'node','pair.cjs').split(' ').at(-1);
  const syncKey=randomBytes(32).toString('base64url');
  let token;
  async function post(action,data={},status=200){
    const r=await fetch(base+'/hub/'+action,{method:'POST',headers:{'X-jPlay':'1',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(data)});
    assert.equal(r.status,status,action+' HTTP '+r.status);
    return r.json();
  }
  const info=await post('pair',{code,syncKey});
  token=info.secret;
  assert.ok(token&&info.library);
  await post('work',{adaptive:false},403);
  await post('work',{parallel:1},403);
  await post('admin',{action:'users'},403);
  await post('pair',{code,syncKey},401);
  const data={library:info.library,since:0,changes:{'playlist:phone':{id:'phone',name:'Private playlist',created:100,entries:[]},preferences:{adventurous:0.6}},events:[]};
  assert.ok((await post('sync',data)).rev>0);
  const u=encodeURIComponent('https://music.youtube.com/watch?v=abcdefghijk');
  const audio=Buffer.from('RIFF0123WAVEtestaudio');
  const put=()=>fetch(base+'/hub/audio?u='+u+'&ext=wav',{method:'PUT',headers:{'X-jPlay':'1',authorization:'Bearer '+token},body:audio});
  const playlist={op:'save-list',kind:'list',name:'Example',songs:[{url:decodeURIComponent(u),n:1,title:'Test'}]};
  assert.equal((await put()).status,403);
  await post('downloads',playlist,403);
  const health=await post('downloads',{op:'health',tools:true});
  t.diagnostic(JSON.stringify(health.tools.map(x=>[x.id,x.present])));
  assert.ok(health.ready);
  const browser=await chromium.launch({headless:true,executablePath:chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage(),guest=await browser.newPage(),errors=[];
  for(const p of [page,guest]){
    p.setDefaultTimeout(9000);
    p.on('pageerror',e=>errors.push(e.name+': '+e.message.slice(0,100)));
    await p.goto(base,{waitUntil:'domcontentloaded'});
  }
  const api=(p,route,mode,body={})=>p.evaluate(async ({route,mode,body})=>{
    const r=await fetch('/hub/'+route,{method:'POST',headers:{'X-jPlay':mode},body:JSON.stringify(body)});
    return {status:r.status,value:await r.json()};
  },{route,mode,body});
  const media=p=>p.evaluate(async u=>{
    const r=await fetch('/local-audio?u='+u,{headers:{range:'bytes=8-11'}});
    return [r.status,await r.text()];
  },u);
  assert.equal((await api(guest,'sync','guest',data)).status,403);
  assert.equal((await media(guest))[0],404);
  // A local export also works on a phone-sized guest view with no OAuth grant.
  await guest.setViewportSize({width:375,height:740});
  await guest.getByRole('button',{name:'Settings',exact:true}).first().click();
  // Settings mounts the topic navigation after the initial render.
  await guest.getByRole('button',{name:'Go to Listening history'}).click();
  await guest.getByRole('button',{name:'Import from YouTube Music'}).click();
  const importer=guest.getByRole('dialog',{name:'Import from YouTube Music'});
  await importer.waitFor();
  assert.equal(await importer.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  await importer.locator('input[type=file]').setInputFiles({name:'watch-history.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify([{header:'YouTube Music',title:'Watched Fixture song',subtitles:[{name:'Fixture artist'}],
      titleUrl:'https://music.youtube.com/watch?v=fixture0001',time:new Date(Date.now()-3600000).toISOString()}]))});
  await importer.getByRole('button',{name:'Import selected'}).click();
  await importer.getByText('Import complete',{exact:true}).waitFor();
  await importer.getByRole('button',{name:'Done'}).click();
  await importer.waitFor({state:'hidden'});
  await page.waitForTimeout(1000);
  t.diagnostic('First screen '+(await page.locator('body').innerText()).slice(0,170)+' '+errors.join(', '));
  assert.equal(await page.locator('.hub-link').count(),0);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  assert.equal(await page.getByText('Adaptive network speeds').count(),0);
  assert.equal(await page.getByText(/mobile data/i).count(),0);
  assert.equal(await page.getByRole('button',{name:'Admin',exact:true}).count(),0);
  assert.equal(await page.locator('#music-server').count(),0);
  await page.getByRole('button',{name:'My Algorithm',exact:true}).first().click();
  await page.getByRole('button',{name:'Link a device',exact:true}).click();
  await page.locator('#music-server input[type=password]').fill(syncKey);
  await page.locator('#music-server form button').click();
  await page.waitForFunction(()=>window.AirwaveNative?.linked);
  await page.getByRole('button',{name:'My Algorithm',exact:true}).first().click();
  // Docker shows the linked library's sync controls. The text "Synced
  // with Android" is specific to the Windows desktop shell.
  await page.getByRole('button',{name:'Sync and devices',exact:true}).click();
  await page.locator('#acct-sync').getByRole('button',{name:'Sync now',exact:true}).waitFor();
  const linked=await api(page,'info','web');
  assert.equal(linked.status,200);
  assert.equal(linked.value.library,info.library);
  const head={session:'drive-1',key:'song-2',positionMs:29000,durationMs:180000,playing:true,
    order:['song-1','song-2','song-3'],heard:['song-1'],shuffle:true,repeat:'off'};
  const car={library:info.library,client:'car-fixture'};
  assert.equal((await post('playhead',{...car,action:'claim',point:head})).own,true);
  const handoff=await api(page,'playhead','web',{library:info.library,client:'web-fixture',action:'claim',
    point:{...head,key:'song-3',heard:['song-3'],positionMs:0}});
  assert.equal(handoff.status,200);
  assert.equal(handoff.value.own,true);
  const received=await post('playhead',{...car,action:'poll'});
  assert.equal(received.own,false);
  assert.deepEqual(received.point.order,head.order);
  assert.deepEqual(received.point.heard,['song-1','song-2','song-3']);
  assert.equal(received.point.key,'song-3');
  assert.equal(received.point.shuffle,true);
  assert.equal((await api(page,'work','web',{adaptive:false})).status,403);
  assert.equal((await api(page,'admin','web',{action:'users'})).status,403);
  assert.equal(await page.getByText('Adaptive network speeds').count(),0);
  const password=randomBytes(32).toString('hex');
  const writePassword=value=>execFileSync('docker',['exec','-i',name,'sh','-c','umask 077; cat > /data/.admin-password'],{input:value});
  writePassword(password);
  await page.reload({waitUntil:'domcontentloaded'});
  const settings=()=>page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await settings();
  const admin=page.getByRole('button',{name:'Admin',exact:true});
  await page.getByLabel('Admin password',{exact:true}).fill(password);
  await page.getByText('Unlock Admin',{exact:true}).click();
  await admin.click();
  await page.getByRole('button',{name:'Network & limits',exact:true}).click();
  const shared=page.getByRole('checkbox',{name:'Find and preload the shared queue automatically'});
  await shared.waitFor();
  assert.ok(await shared.isChecked());
  const storage=page.getByRole('checkbox',{name:/Allow guests and non-admins/});
  assert.equal(await storage.isChecked(),false);
  await storage.click();
  await page.waitForFunction(()=>document.querySelector('[aria-describedby="saved-access-help"]')?.checked);
  assert.equal((await put()).status,200);
  assert.equal((await post('downloads',playlist)).held,1);
  assert.equal((await media(guest))[0],404);
  assert.equal(await page.getByLabel('jPlay queue cache').inputValue(),'300');
  assert.equal(await page.getByLabel('Upcoming songs to prepare').inputValue(),'10000');
  assert.equal(await page.getByLabel('jPlay download slots').inputValue(),'10');
  assert.deepEqual(await guest.evaluate(()=>window.AirwaveNative.preloadPlan),{parallel:10,songs:10000});
  const adaptive=page.getByRole('checkbox',{name:'Adaptive network speeds',exact:true});
  await adaptive.waitFor();
  assert.equal(await adaptive.isChecked(),false);
  await page.bringToFront();
  // The checkbox is controlled by the next admin snapshot, so wait for
  // the write and its server refresh before inspecting the DOM.
  const changeAdaptive=async enabled=>{
    const written=page.waitForResponse(r=>r.url()===base+'/hub/admin'&&r.request().postDataJSON()?.adaptive===enabled);
    await adaptive.click();
    assert.equal((await written).status(),200);
    await page.waitForFunction(state=>document.querySelector('[aria-describedby="adaptive-network-help"]')?.checked===state,
      enabled,{timeout:25000});
  };
  await changeAdaptive(true);
  await page.waitForFunction(()=>document.querySelector('#adaptive-network-help')?.textContent.includes('monitor'));
  assert.ok(await adaptive.isChecked());
  const work=async()=> (await api(page,'admin','web',{action:'users'})).value.work;
  const limit=page.getByLabel('Saved playlist music limit');
  await limit.selectOption('50');
  await page.waitForFunction(()=>document.querySelector('.admin-limits select')&&!document.querySelector('.admin-limits select:disabled'));
  assert.equal((await work()).savedGb,50);
  await changeAdaptive(false);
  await page.getByText(/Full speed. jPlay uses/).waitFor();
  assert.equal((await work()).adaptive,false);
  assert.equal((await api(guest,'admin','guest',{action:'work',parallel:1})).status,403);
  const changed=(await api(page,'admin','web',{action:'work',parallel:3,songs:25,limitGb:2})).value;
  assert.equal(changed.parallel,3);
  assert.equal(changed.songs,25);
  assert.deepEqual((await api(guest,'info','guest')).value.plan,{parallel:3,songs:25});
  // Reading a guest page reserves no queue space. A phone and its paired
  // browser share a single allocation until another library becomes active.
  assert.equal(changed.limitGb,2);
  assert.equal((await post('downloads',{op:'health'})).cache_limit_bytes,2*1024**3);
  // The session cookie changes at registration. Use its own request
  // context so a guest page reload cannot interrupt the health check.
  const listener=await browser.newContext();
  await listener.request.get(base);
  const join=await listener.request.post(base+'/hub/account',{headers:{Origin:base,'X-jPlay':'guest'},
    data:{action:'register',name:'Second listener',password:randomBytes(24).toString('hex')}});
  assert.equal(join.status(),200);
  const other=await listener.request.post(base+'/hub/downloads',{headers:{Origin:base,'X-jPlay':(await join.json()).mode},data:{op:'health'}});
  assert.equal(other.status(),200);
  // The linked library has saved music only. A health read does not
  // reserve queue storage, so the new listener can still use the full pool.
  assert.equal((await other.json()).cache_limit_bytes,2*1024**3);
  // A new allocation for the phone must leave the other active library its half.
  assert.equal((await post('downloads',{op:'health'})).cache_limit_bytes,1024**3);
  await listener.close();
  await page.bringToFront();
  await post('downloads',{op:'cache-config',limitGb:1,parallel:1});
  assert.equal((await work()).parallel,3);
  await page.reload({waitUntil:'domcontentloaded'});
  await admin.click();
  await page.getByRole('button',{name:'Network & limits',exact:true}).click();
  await adaptive.waitFor();
  assert.equal(await adaptive.isChecked(),false);
  assert.equal(await limit.inputValue(),'50');
  await changeAdaptive(true);
  await page.waitForFunction(()=>document.querySelector('#adaptive-network-help')?.textContent.includes('monitor'));
  assert.equal((await work()).adaptive,true);
  const replacement=randomBytes(24).toString('hex');
  await page.getByRole('button',{name:'Security',exact:true}).click();
  await page.getByLabel('Current admin password',{exact:true}).fill(password);
  await page.getByLabel('New admin password',{exact:true}).fill(replacement);
  await page.getByLabel('Confirm new password',{exact:true}).fill(replacement);
  await page.getByRole('button',{name:'Change password'}).click();
  await admin.waitFor({state:'hidden'});
  assert.equal((await api(page,'admin','web',{action:'users'})).status,403);
  assert.equal((await api(page,'admin','web',{action:'unlock',password:replacement})).status,200);
  writePassword(randomBytes(24).toString('hex'));
  assert.equal((await api(page,'admin','web',{action:'users'})).status,403);
  assert.equal((await api(page,'sessions','web')).status,404);
  assert.deepEqual(await media(page),[206,'WAVE']);
  const sync=await api(page,'sync','web',{...data,changes:{}});
  assert.equal(sync.value.records['playlist:phone'].name,'Private playlist');
  const edit=await api(page,'sync','web',{...data,since:sync.value.rev,changes:{mood_manual:['calm']}});
  assert.equal(edit.status,200);
  assert.deepEqual((await post('sync',{...data,since:sync.value.rev,changes:{}})).records.mood_manual,['calm']);
  const sessions=(await post('sessions')).sessions;
  const web=sessions.find(s=>s.kind==='web');
  assert.ok(web&&sessions.some(s=>s.kind==='guest'));
  await post('revoke',{id:web.id});
  assert.equal((await media(page))[0],401);
  assert.equal((await api(guest,'info','guest')).value.connected,false);
  assert.deepEqual(errors,[]);
});

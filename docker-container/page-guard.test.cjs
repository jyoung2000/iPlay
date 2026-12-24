'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {fixture}=require('./linked-audio.test.cjs');

async function site(t){
  const web=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-page-'));
  t.after(()=>fs.rmSync(web,{recursive:true,force:true,maxRetries:3}));
  fs.mkdirSync(path.join(web,'assets'));
  fs.writeFileSync(path.join(web,'index.html'),
    '<!doctype html><head><script type="module" src="/assets/main-aaaaaaaa.js"></script></head><body><div id="root"></div></body>');
  fs.writeFileSync(path.join(web,'assets','main-aaaaaaaa.js'),"import './child-bbbbbbbb.js';");
  fs.writeFileSync(path.join(web,'assets','child-bbbbbbbb.js'),
    "document.getElementById('root').innerHTML='<div class=app><main id=main>Loaded</main></div>';");
  return fixture(t,web);
}
test('boot documents and recovery files bypass cache, fingerprinted assets keep normal cache hits',async t=>{
  const base=await site(t);
  const index=await fetch(base+'/');
  const cookie=index.headers.get('set-cookie').split(';')[0],html=await index.text();
  const headers={cookie},revision=await (await fetch(base+'/page-revision')).json();
  assert.match(revision.build,/^[a-f0-9]{16}$/);
  assert.equal(revision.session,null);
  const current=await (await fetch(base+'/page-revision',{headers})).json();
  assert.match(current.session,/^[a-f0-9]{32}$/);
  assert.ok(html.includes('data-session="'+current.session+'"'));
  assert.ok(!html.includes(cookie.slice(3)));
  const different=(await fetch(base+'/')).headers.get('set-cookie').split(';')[0];
  const stale=await fetch(base+'/hub/info',{method:'POST',headers:{cookie:different,origin:base,'X-jPlay':'guest','X-jPlay-Page':current.session},body:'{}'});
  assert.equal(stale.status,409);
  assert.equal(stale.headers.get('X-jPlay-Refresh'),'session');
  assert.ok(html.includes('src="/page-guard.js?v='+revision.build+'"'));
  assert.ok(html.includes('src="/hub.js?v='+revision.build+'" data-mode="guest"'));
  assert.ok(html.indexOf('page-guard.js')<html.indexOf('/hub.js'));
  const nonce='1234567890123';
  for(const url of ['/','/index.html','/page-revision','/hub.js?v='+revision.build,'/page-guard.js',
    '/?jp_recover='+nonce,'/fresh-'+nonce+'/assets/child-bbbbbbbb.js']){
    const r=await fetch(base+url,{headers});
    assert.equal(r.status,200,url);
    assert.match(r.headers.get('cache-control'),/private, no-store/);
    assert.equal(r.headers.get('cdn-cache-control'),'no-store');
    assert.equal(r.headers.get('cloudflare-cdn-cache-control'),'no-store');
    assert.equal(r.headers.get('set-cookie'),null);
    if(url.includes('jp_recover'))assert.ok((await r.text()).includes('/fresh-'+nonce+'/assets/main-aaaaaaaa.js'));
  }
  assert.match((await fetch(base+'/assets/main-aaaaaaaa.js',{headers})).headers.get('cache-control'),/immutable/);
  assert.equal((await fetch(base+'/fresh-'+nonce+'/assets/main-aaaaaaaa.js')).status,401);
  const miss=await fetch(base+'/assets/bad-cccccccc.js',{headers});
  assert.equal(miss.status,404);
  const invalid=await fetch(base+'/assets/main-aaaaaaaa.js',{headers:{cookie,range:'bytes=999999-'}});
  assert.equal(invalid.status,416);
  assert.match(invalid.headers.get('cache-control'),/no-store/);
  assert.equal(invalid.headers.get('cloudflare-cdn-cache-control'),'no-store');
  const info=await fetch(base+'/hub/info',{method:'POST',headers:{cookie,origin:base,'X-jPlay':'guest','X-jPlay-Page':current.session},body:'{}'});
  assert.equal(info.status,200);
  assert.equal(info.headers.get('cdn-cache-control'),'no-store');
  assert.match(miss.headers.get('cache-control'),/no-store/);
});
if(process.env.JPLAY_SAFARI_SMOKE==='1'){
  for(const device of ['iPhone 13','iPad Pro 11'])test('WebKit recovers a broken module once and rechecks restored tabs on '+device,{timeout:30000},async t=>{
    const {webkit,devices}=require('playwright');
    const base=await site(t);
    const browser=await webkit.launch();
    t.after(()=>browser.close());
    const page=await browser.newPage(devices[device]);
    let pages=0,changed=false,offline=false,breakAll=false,broken=false;
    await page.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(url.origin!==base)return r.abort();
      if(url.pathname==='/')pages++;
      if(url.pathname==='/page-revision'){
        if(offline)return r.fulfill({status:530,body:'offline'});
        if(changed){
          const real=await r.fetch();
          return r.fulfill({json:{...await real.json(),build:'0123456789abcdef'}});
        }
      }
      if(url.pathname.endsWith('main-aaaaaaaa.js')&&(breakAll||!broken)){
        broken=true;
        return r.fulfill({status:404,body:'outdated'});
      }
      return r.continue();
    });
    await page.goto(base+'/?keep=1#taste',{waitUntil:'commit'});
    await page.waitForSelector('#main',{timeout:6000});
    assert.equal(pages,2);
    assert.ok(page.url().endsWith('/?keep=1#taste'));
    await page.evaluate(()=>{localStorage.setItem('example','preserve');sessionStorage.removeItem('jplay.page-retry');});
    const restore=()=>page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    offline=true;await restore();await page.waitForTimeout(250);
    assert.equal(pages,2);
    offline=false;changed=true;
    await page.evaluate(()=>{
      const player=document.createElement('audio');
      Object.defineProperty(player,'paused',{value:false});
      document.body.append(player);
    });
    await restore();
    await page.waitForSelector('[role=alert] a',{timeout:3000});
    assert.equal(pages,2);
    await page.evaluate(()=>document.querySelector('audio').remove());
    await restore();
    await page.waitForEvent('framenavigated',{timeout:4000});
    changed=false;
    await page.waitForSelector('#main',{timeout:4000});
    assert.equal(pages,3);
    assert.equal(await page.evaluate(()=>localStorage.getItem('example')),'preserve');
    // Same build, new cookie. The old document must never survive a
    // session switch, even if a user has a dialog open in that tab.
    await page.evaluate(()=>{
      const dialog=document.createElement('dialog');document.body.append(dialog);dialog.showModal();
    });
    await page.context().clearCookies();
    await page.context().request.get(base+'/');
    await Promise.all([page.waitForEvent('framenavigated',{timeout:4000}),restore()]);
    await page.waitForSelector('#main',{timeout:4000});
    assert.equal(pages,4);
    assert.equal(await page.locator('dialog').count(),0);
    breakAll=true;
    await page.evaluate(()=>sessionStorage.removeItem('jplay.page-retry'));
    await page.goto(base+'/',{waitUntil:'commit'});
    await page.waitForSelector('[role=alert] a',{timeout:5000});
    await page.waitForTimeout(500);
    assert.equal(pages,6);
    assert.match(await page.locator('[role=alert]').innerText(),/Reload jPlay/);
  });
}

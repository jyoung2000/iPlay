'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {fixture}=require('./linked-audio.test.cjs');

test('Home Screen manifest and icons need no cookie, and the launch URL starts a fresh authenticated check',async t=>{
  const source=path.join(__dirname,'../discovery-demo/web');
  const web=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-install-'));
  t.after(()=>fs.rmSync(web,{recursive:true,force:true,maxRetries:3}));
  fs.copyFileSync(path.join(source,'index.html'),path.join(web,'index.html'));
  fs.copyFileSync(path.join(source,'public/manifest.webmanifest'),path.join(web,'manifest.webmanifest'));
  fs.cpSync(path.join(source,'public/brand'),path.join(web,'brand'),{recursive:true});
  const base=await fixture(t,web);
  const response=await fetch(base+'/manifest.webmanifest');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/^application\/manifest\+json/);
  assert.equal(response.headers.get('set-cookie'),null);
  const manifest=await response.json();
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.name,'jPlay');
  for(const field of ['id','scope','start_url'])assert.equal(manifest[field],'/');
  assert.deepEqual(manifest.icons.map(icon=>icon.sizes),['192x192','512x512']);
  for(const icon of [...manifest.icons,{src:'/brand/apple-touch-icon.png',sizes:'180x180'}]){
    assert.match(icon.src,/^\/brand\/[a-z0-9-]+\.png$/);
    const image=await fetch(base+icon.src);
    assert.equal(image.status,200);
    assert.equal(image.headers.get('content-type'),'image/png');
    assert.equal(image.headers.get('set-cookie'),null);
    const png=Buffer.from(await image.arrayBuffer());
    assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),icon.sizes);
  }
  assert.equal((await fetch(base+'/brand/jplay-mark.png')).status,401);
  const launch=await fetch(base+manifest.start_url);
  assert.match(launch.headers.get('cache-control'),/no-store/);
  assert.ok(launch.headers.get('set-cookie'));
  const html=await launch.text();
  assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'));
  assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'));
  assert.ok(html.includes('rel="apple-touch-icon" sizes="180x180" href="/brand/apple-touch-icon.png"'));
});

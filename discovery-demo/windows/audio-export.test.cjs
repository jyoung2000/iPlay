'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { saveAudio } = require('./audio-export.cjs');
const { createDownloads } = require('./downloads.cjs');

const sourceId = 'https://music.youtube.com/watch?v=abcdefghijk';
const song = {url:sourceId, n:1, title:'Track', artist:'Artist'};
async function fixture(t, ext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jplay-fixture-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const src = path.join(dir, 'cached.mp3'), dest = path.join(dir, 'out.' + ext);
  await fs.writeFile(src, 'synthetic fixture bytes');
  const cfg = {
    resolve: id => id === sourceId ? src : null,
    choose: async options => {
      assert.equal(options.filters[0].extensions[0], ext);
      assert.equal(path.basename(options.defaultPath), options.defaultPath);
      return {filePath:dest};
    },
  };
  return {cfg,dir,src,dest};
}

test('Discover exports 65 mixed YouTube and YouTube Music rows in order', async t => {
  const {cfg,src,dest}=await fixture(t,'zip');
  const songs=Array.from({length:65},(_,i)=>({...song,n:i+1,title:'Entry '+(i+1),
    url:'https://'+(i%2?'music':'www')+'.youtube.com/watch?v=ziptest'+String(i).padStart(4,'0')}));
  const seen=[];
  const result=await saveAudio({zip:true,songs,total:songs.length},{...cfg,resolve:url=>{seen.push(url);return src;}});
  assert.equal(result.saved,65);
  assert.deepEqual(seen,songs.map(s=>s.url));
  const bytes=await fs.readFile(dest);
  assert.equal(bytes.readUInt16LE(bytes.length-12),65);
  assert.match(bytes.toString('latin1'),/65 - Artist - Entry 65\.mp3/);
});

test('MP3 export copies only the cached file to the chosen path and never overwrites its source', async t => {
  const {cfg,dir,src,dest}=await fixture(t,'mp3');
  const request = {zip:false,songs:[{...song,title:'../other'}],total:1};
  assert.equal((await saveAudio(request,cfg)).saved,1);
  assert.equal(await fs.readFile(dest,'utf8'),'synthetic fixture bytes');
  assert.match((await saveAudio(request,{...cfg,choose:async()=>({filePath:src})})).error,/different/);
  assert.deepEqual((await fs.readdir(dir)).sort(),['cached.mp3','out.mp3']);
});

test('ZIP uses queue positions, preserves gaps and reports unavailable songs', async t => {
  const {cfg,dir,dest}=await fixture(t,'zip');
  const result=await saveAudio({zip:true,total:3,songs:[song,{...song,n:3,title:'Last'}]},cfg);
  assert.deepEqual(result,{saved:2,total:3,name:'out.zip'});
  const zip=await fs.readFile(dest);
  assert.equal(zip.readUInt32LE(),0x04034b50);
  assert.ok(zip.includes('01 - Artist - Track.mp3'));
  assert.ok(zip.includes('03 - Artist - Last.mp3'));
  assert.ok(zip.includes('Unavailable songs.txt'));
  assert.ok(zip.includes('02 - Unavailable'));
  assert.deepEqual((await fs.readdir(dir)).sort(),['cached.mp3','out.zip']);
});

test('cancellation, missing files and invalid queue requests never replace an existing export', async t => {
  const {cfg,dir,src,dest}=await fixture(t,'zip');
  const request={zip:true,total:1,songs:[song]};
  await fs.writeFile(dest,'older download');
  assert.equal((await saveAudio(request,{...cfg,choose:async()=>({canceled:true})})).cancelled,true);
  assert.ok((await saveAudio({...request,total:10001},cfg)).error);
  assert.ok((await saveAudio({...request,total:2,songs:[song,song]},cfg)).error);
  assert.ok((await saveAudio({...request,songs:[{...song,url:src}]},cfg)).error);
  await fs.unlink(src);
  assert.ok((await saveAudio(request,cfg)).error);
  assert.equal(await fs.readFile(dest,'utf8'),'older download');
  assert.deepEqual(await fs.readdir(dir),['out.zip']);
});

test('Windows only resolves indexed audio and does not change cache priority or start a transfer', async t => {
  const {dir,src}=await fixture(t,'zip');
  const cacheDir=path.join(dir,'cache');
  const name='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp3';
  await fs.mkdir(cacheDir);
  await fs.copyFile(src,path.join(cacheDir,name));
  const index=JSON.stringify({[sourceId]:{name,at:1}});
  await fs.writeFile(path.join(cacheDir,'index.json'),index);
  const keptId='https://music.youtube.com/watch?v=zyxwvutsrqp';
  await fs.writeFile(path.join(dir,'.airwave-library.json'),JSON.stringify({[keptId]:src}));
  const dl=createDownloads({saveDir:dir,cacheDir,toolsDir:dir,tempRoot:path.join(dir,'tmp'),
    spawnImpl(){assert.fail('unexpected transfer')}});
  t.after(()=>dl.shutdown());
  assert.equal(dl.exportFile(src),null);
  assert.equal(dl.exportFile(keptId),src);
  assert.equal(dl.exportFile(sourceId),path.join(cacheDir,name));
  assert.equal(await fs.readFile(path.join(cacheDir,'index.json'),'utf8'),index);
});

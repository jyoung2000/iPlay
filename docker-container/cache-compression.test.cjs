'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createCacheCompressor } = require('./cache-compression.cjs');
const { createDownloads } = require('../discovery-demo/windows/downloads.cjs');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jplay-compression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

// Only zero-filled PCM fixture data. No downloads, speakers or media library.
function silence(dir, file, seconds, encoding) {
  const target = path.join(dir, file);
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0',
    '-metadata', 'title=Silence', '-metadata', 'artist=Fixture', ...encoding, target,
  ], { input: Buffer.alloc(44100 * 4 * seconds), windowsHide: true });
  return target;
}

test('large WAV and 320 kbps MP3 compact to intact tagged AAC, keeping the exact source file', async t => {
  const dir = setup(t), compress = createCacheCompressor();
  for (const file of [silence(dir, 'music.wav', 7, []), silence(dir, 'music.mp3', 30, ['-b:a','320k'])]) {
    const before = fs.readFileSync(file);
    const active = compress(file);
    assert.equal(await compress(file), null, 'an occupied encoder never queues up download slots');
    const result = await active;
    assert.ok(result, 'expected a compact file for ' + path.extname(file));
    assert.equal(path.extname(result), '.m4a');
    assert.ok(fs.statSync(result).size <= before.byteLength * 0.8);
    assert.deepEqual(fs.readFileSync(file), before);
    const { streams, format } = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-of', 'json', '-show_streams', '-show_format', result,
    ], { windowsHide: true }));
    assert.equal(streams[0].codec_name, 'aac');
    assert.equal(format.tags.artist, 'Fixture');
    assert.equal(format.tags.title, 'Silence');
    assert.ok(Math.abs(Number(format.duration) - (file.endsWith('.wav') ? 7 : 30)) < 0.15);
  }
});

test('leaves efficient, tiny, invalid and cancelled files intact without a partial output', async t => {
  const dir = setup(t), compress = createCacheCompressor();
  const efficient = silence(dir, 'efficient.mp3', 68, ['-b:a','128k']);
  assert.ok(fs.statSync(efficient).size > 1024 ** 2);
  assert.equal(await compress(efficient), null);
  const tiny = silence(dir, 'tiny.wav', 1, []);
  assert.equal(await compress(tiny), null);
  const invalid = path.join(dir, 'invalid.flac');
  fs.writeFileSync(invalid, Buffer.alloc(1024 ** 2));
  assert.equal(await compress(invalid), null);
  const controller = new AbortController();
  const interrupted = compress(efficient, { signal: controller.signal });
  controller.abort();
  assert.equal(await interrupted, null);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['efficient.mp3', 'invalid.flac', 'tiny.wav']);
});

test('admin modes keep originals, compare decoded PCM, and skip double compression',async t=>{
  const dir=setup(t);
  const pcm=silence(dir,'original.wav',8,[]);
  const mp3=silence(dir,'high.mp3',50,['-b:a','192k']);
  let mode='original';
  const compress=createCacheCompressor(()=>mode);
  assert.equal(await compress(pcm),null);
  mode='lossless';
  const exact=await compress(pcm);
  assert.ok(exact);
  assert.equal(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name','-of','csv=p=0',exact],{windowsHide:true}).toString().trim(),'alac');
  assert.equal(await compress(mp3),null);
  mode='balanced';
  assert.equal(await compress(mp3),null);
  mode='compact';
  const compact=await compress(mp3);
  assert.ok(compact);
  assert.equal(await compress(compact),null);
  assert.ok(fs.existsSync(pcm)&&fs.existsSync(mp3));
});

function staged(t, compressCache, data = Buffer.alloc(200)) {
  const dir = setup(t), log = [];
  for (const binary of ['yt-dlp.exe','ffmpeg.exe']) fs.writeFileSync(path.join(dir, binary), '');
  const dl = createDownloads({
    toolsDir: dir, saveDir: path.join(dir,'Music'), cacheDir: path.join(dir,'Cache'),
    tempRoot: path.join(dir,'Work'), compressCache, onCacheEvent: (action, details) => log.push({action,...details}),
    spawnImpl(_program, args) {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      process.nextTick(() => {
        const dest = path.join(args[args.indexOf('--paths') + 1], 'Test original.wav');
        fs.writeFileSync(dest, data);
        child.emit('close', 0);
      });
      return child;
    },
  });
  t.after(() => dl.shutdown());
  const url = 'https://music.youtube.com/watch?v=fixture0001';
  const start = (options = {}) => dl.handle({op:'start', tool:'yt-dlp', format:'original', url, cache:true, background:true, ...options}).job;
  async function finished(job) {
    for (let i=0; i<100; i++) {
      const current = dl.handle({op:'jobs'}).jobs.find(j => j.id === job.id);
      if (['done','failed','cancelled'].includes(current.state)) return current;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('staged download did not finish');
  }
  return {dl, start, finished, url, log};
}

test('commits only the smaller cache entry, reports actual savings and keeps display names correct', async t => {
  const {dl,start,finished,url,log} = staged(t, async src => {
    const out = path.join(path.dirname(src), 'compressed.m4a');
    fs.writeFileSync(out, Buffer.alloc(80));
    return out;
  });
  const job = await finished(start());
  assert.equal(job.state,'done');
  assert.deepEqual(job.files,[{name:'Test original.m4a',bytes:80}]);
  assert.equal(dl.cacheStatus().bytes,80);
  assert.equal(path.extname(dl.localFile(url)),'.m4a');
  assert.equal(log.find(e => e.action === 'compressed').bytes,120);
  const kept = await dl.handle({op:'keep',url});
  assert.equal(kept.job.files[0].name,'Test original.m4a');
});

test('failed encodes fall back to source, manual saves and foreground jobs bypass the hook', async t => {
  let calls = 0;
  const {start,finished,log} = staged(t, async () => { calls++; throw Error('encoder failed'); });
  for (const options of [{}, {cache:false}, {background:false}]) {
    const job = await finished(start(options));
    assert.equal(job.state,'done');
    assert.equal(job.files[0].name,'Test original.wav');
  }
  assert.equal(calls,1);
  assert.ok(!log.some(e => e.action === 'compressed'));
});

test('zero-length and oversized staged files cannot replace a previously cached original', async t => {
  let attempt = 0;
  const {dl,start,finished,url} = staged(t, async file => {
    if (++attempt === 2) fs.truncateSync(file,0);
    if (attempt === 3) fs.truncateSync(file, 256 * 1024 ** 2 + 1);
    return null;
  });
  dl.handle({op:'cache-config', limitGb:0.25, protected:[], wanted:[url]});
  assert.equal((await finished(start())).state,'done');
  const original=dl.localFile(url);
  for (let i=0; i<2; i++) {
    assert.equal((await finished(start())).state,'failed');
    assert.equal(dl.cacheStatus().bytes,200);
    assert.equal(dl.localFile(url),original);
    assert.equal(fs.statSync(original).size,200);
  }
});

test('a foreground Play or Save request interrupts conversion, cancellation publishes nothing', async t => {
  for (const action of ['start','keep','cancel']) {
    const entered = new EventEmitter();
    const {dl,start,finished,url} = staged(t, async (_src,{signal}) => {
      entered.emit('start');
      await once(signal, 'abort');
    });
    const job = start();
    await once(entered,'start');
    if (action === 'start') start({background:false});
    else await dl.handle({op:action,url,id:job.id});
    const final = await finished(job);
    assert.equal(final.state,action === 'cancel' ? 'cancelled' : 'done');
    if (action === 'cancel') assert.equal(dl.localFile(url),null);
    else assert.equal(path.extname(dl.localFile(url)),'.wav');
  }
});

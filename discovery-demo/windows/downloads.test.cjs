'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDownloads } = require('./downloads.cjs');



test('wanted retains far playlist jobs; invalid configuration leaves the previous selection intact', async (t) => {
  const { dl } = fixture(t);
  const a = url('aaaaaaaaaaa'), far = url('zzzzzzzzzzz');
  const job = dl.handle({ op: 'start', url: far, tool: 'yt-dlp', format: 'original', cache: true, background: true }).job;
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [a], wanted: [a, far] });
  assert.notEqual(dl.handle({ op: 'jobs' }).jobs.find(j => j.id === job.id).state, 'cancelled');
  assert.throws(() => dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [a], wanted: ['https://evil.example/song'] }), /wanted/i);
  assert.throws(() => dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [a, far, url('3'), url('4')] }), /protected/i);
  assert.equal((await done(dl, job.id)).state, 'done');
  const stale = dl.handle({ op: 'start', url: url('stale'), tool: 'yt-dlp', format: 'original', cache: true, background: true }).job;
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [a] });
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find(j => j.id === stale.id).state, 'cancelled');
});


function controlled(t, network, retainQueue=false) {
  const { dir } = fixture(t);
  const active = [];
  const options = { network, retainQueue, toolsDir: dir, saveDir: path.join(dir, 'music'), cacheDir: path.join(dir, 'other-cache'), tempRoot: path.join(dir, 'work'),
    spawnImpl(_exe, args) {
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      active.push({ url: args.at(-1), args, child, finish(bytes = 20) {
        const file = path.join(args[args.indexOf('--paths') + 1], 'song.opus');
        fs.writeFileSync(file, ''); fs.truncateSync(file, bytes); child.emit('close', 0);
      } });
      return child;
    } };
  return { dl:createDownloads(options), active, dir, options };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const start = (dl, id, background = true) => dl.handle({ op: 'start', url: url(id), tool: 'yt-dlp', format: 'original', cache: true, background }).job;

test('Downbeat uses one exact anonymous audio job, even with a saved YouTube sign-in', async t => {
  const { dl, active, options } = controlled(t);
  const req = { op:'start', tool:'yt-dlp', source:'downbeat', url:url('Ab_123456-7'), format:'mp3' };
  let opened = 0;
  options.cookies = () => ({ openFor() { opened++; return null; }, close() {} });
  for (const bad of [req.url + '&list=x', req.url + '#secret', 'https://soundcloud.com/a/b', req.url.slice(0,-1)])
    assert.throws(() => dl.handle({ ...req, url:bad }), /Downbeat/);
  const job = dl.handle(req).job;
  assert.equal(dl.handle(req).job.id, job.id);
  await settle();
  assert.equal(opened, 0);
  assert.equal(active.length, 1);
  const {args} = active[0];
  assert.deepEqual(args.slice(-2), ['--',req.url]);
  assert.equal(args[0], '--ignore-config');
  assert.ok(args.includes('--no-playlist') && args.includes('--extract-audio'));
  assert.equal(args[args.indexOf('--format')+1], 'bestaudio/best');
  assert.equal(args[args.indexOf('--audio-quality')+1], '0');
  assert.equal(args[args.indexOf('--audio-format')+1], 'mp3');
  assert.ok(!args.includes('--cookies') && !args.includes('--limit-rate'));
  active[0].finish();
  await settle();
});

test('ordinary anonymous preloads get Downbeat audio selection and honor provider pause', async t => {
  const { dl, active, options } = controlled(t);
  const job = start(dl, 'Ab_123456-7', false);
  await settle();
  assert.ok(active[0].args.includes('bestaudio/best'));
  assert.ok(!active[0].args.includes('--audio-format'));
  active[0].finish(); await settle();
  assert.equal(dl.handle({ op:'jobs' }).jobs.find(j => j.id===job.id).source, 'downbeat');
  options.youtubeBackoff = { until: () => Date.now()+5000 };
  assert.throws(() => start(dl, 'Ab_123456-8', false), /paused/);
  assert.equal(active.length, 1);
});

test('a stale Windows preload start reuses the new local file during provider cooldown and reports eviction', async t => {
  const { dl, active, options } = controlled(t);
  const events = [], changes = [];
  options.reuseLocal = true;
  options.onJobEvent = e => events.push([e.url, e.state]);
  options.onAvailabilityChange = u => changes.push(u);
  const link = url('local-cache');
  start(dl, 'local-cache'); await settle();
  active[0].finish(); await settle();
  options.youtubeBackoff = { until: () => Date.now() + 100000 };
  const hit = dl.handle({op:'start', url:link, tool:'yt-dlp', format:'original', cache:true, background:true});
  assert.equal(hit.cached, true);
  assert.equal(hit.file.bytes, 20);
  assert.equal(hit.job, null);
  assert.equal(active.length, 1);
  assert.deepEqual(events, [[link, 'ready'], [link, 'ready']]);
  await dl.handle({ op: 'evict', url: link });
  assert.deepEqual(changes, [link]);
  assert.throws(() => start(dl, 'local-cache'), /paused/);
});

test('a cancelled cross-volume copy never displaces a ready song or publishes its own file', async t => {
  const { dl, active } = controlled(t);
  const limit = 256 * 1024 ** 2;
  keepAll(dl, 1, 'new', 'old');
  start(dl, 'old'); await settle();
  active[0].finish(limit); await settle();
  assert.equal(dl.hasLocal(url('old')), true);
  const next = start(dl, 'new'); await settle();
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dest) => {
    if (src.endsWith('song.opus')) throw Object.assign(new Error('cross drive'), { code: 'EXDEV' });
    return rename(src, dest);
  });
  t.mock.method(fs.promises, 'copyFile', async (src, dest) => {
    fs.copyFileSync(src, dest);
    dl.handle({ op: 'cancel', id: next.id });
  });
  active[1].finish(20); await settle();
  assert.equal(dl.handle({op:'jobs'}).jobs.find(j => j.id === next.id).state, 'cancelled');
  assert.equal(dl.hasLocal(url('old')), true);
  assert.equal(dl.hasLocal(url('new')), false);
  assert.equal(dl.cacheStatus().bytes, limit);
});

test('Windows reads the opened recording after a simultaneous eviction and leaves no seekable stale row', async t => {
  const { dl, active } = controlled(t);
  const { localAudioResponse } = require('./local-audio.cjs');
  const link = url('abcdefghijk'), alias = link.replace('music.', 'www.');
  start(dl, 'abcdefghijk'); await settle();
  active[0].finish(20); await settle();
  const data = Buffer.from('0123456789abcdefghij');
  fs.writeFileSync(dl.localFile(link), data);
  const play = (range, method = 'GET') => localAudioResponse(
    new Request('https://app.test/local-audio', { method, headers: range ? { range } : {} }), alias, dl);
  const head = play(undefined, 'HEAD');
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-length'), '20');
  assert.equal(play('bytes=20-').status, 416);
  assert.equal(play('bytes=-0').status, 416);
  assert.equal(await play('bytes=-3').text(), 'hij');
  const response = play('bytes=4-12');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 4-12/20');
  await dl.handle({ op: 'evict', url: link });
  assert.equal(await response.text(), '456789abc');
  assert.equal(play('bytes=0-').status, 404);
});

test('a temporarily locked cache entry cannot wipe later preloads on restart', async t => {
  const { dl, active, options } = controlled(t);
  start(dl, 'locked'); start(dl, 'next'); await settle();
  active[0].finish(); active[1].finish(); await settle();
  const locked = dl.localFile(url('locked'));
  const stat = fs.lstatSync;
  let blocked = true;
  t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (blocked && file === locked) throw Object.assign(Error('busy'), { code:'EBUSY' });
    return stat(file, ...args);
  });
  const again = createDownloads(options);
  assert.equal(again.localFile(url('locked')), null);
  assert.equal(again.hasLocal(url('next')), true);
  assert.equal(again.cacheStatus().bytes, 40);
  blocked = false;
  assert.equal(again.localFile(url('locked')), locked);
});

test('a truncated saved copy cannot mask a healthy queue copy after restart', async t => {
  const { dl, active, options } = controlled(t);
  const { localAudioResponse } = require('./local-audio.cjs');
  const link = url('copy');
  start(dl, 'copy'); await settle();
  active[0].finish(20); await settle();
  const queueFile = dl.localFile(link);
  await dl.handle({ op:'keep', url:link });
  const kept = dl.localFile(link);
  assert.notEqual(kept, queueFile);
  fs.truncateSync(kept, 2);
  const again = createDownloads(options);
  assert.deepEqual(again.handle({ op:'local-batch', urls:[link] }).items[link], { kept:false, cached:true });
  assert.equal(again.localFile(link), queueFile);
  const request = new Request('https://app.test/local-audio');
  assert.equal((await localAudioResponse(request, link, again).arrayBuffer()).byteLength, 20);
  await again.handle({ op:'evict', url:link });
  assert.equal(again.hasLocal(link), false);
  assert.equal(localAudioResponse(request, link, again).status, 404);
  assert.equal(fs.statSync(kept).size, 2, 'a damaged user file remains untouched');
});

test('a file truncated during open is refused even after an earlier successful size check', async t => {
  const { dl, active } = controlled(t);
  const { localAudioResponse } = require('./local-audio.cjs');
  const link = url('late');
  start(dl, 'late'); await settle();
  active[0].finish(20); await settle();
  const file = dl.localFile(link);
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (p, flags, ...args) => {
    if (p === file && flags === 'r') fs.truncateSync(p, 4);
    return open(p, flags, ...args);
  });
  const response = localAudioResponse(new Request('https://app.test/local-audio'), link, dl);
  assert.equal(response.status, 404);
  assert.equal(dl.hasLocal(link), false);
});

test('two libraries pace speculative YouTube starts together without occupying slots or delaying Play',async t=>{
  const first=controlled(t), second=controlled(t);
  const {createYoutubeBackoff}=require('./streams.cjs');
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
  const guard=createYoutubeBackoff();
  let reservations=0;
  for(const {options} of [first,second]){
    options.youtubeBackoff=guard;
    options.network={permitted:()=>true,track(){},untrack(){},update(){},
      slots:{acquire(){reservations++;return true},release(){reservations--}}};
  }
  start(first.dl,'aaaaaaaaaaa');
  start(second.dl,'bbbbbbbbbbb');
  start(second.dl,'ccccccccccc');
  await tick();
  assert.equal(first.active.length,1);
  assert.equal(second.active.length,0);
  assert.equal(reservations,1);
  start(second.dl,'ccccccccccc',false);
  await tick();
  assert.deepEqual(second.active.map(j=>j.url),[url('ccccccccccc')]);
  assert.equal(reservations,1);
  t.mock.timers.tick(1999);
  await tick();
  assert.equal(second.active.length,1);
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(second.active.map(j=>j.url),[url('ccccccccccc'),url('bbbbbbbbbbb')]);
  assert.equal(reservations,2);
  for(const transfer of [...first.active,...second.active])transfer.finish();
  await tick();
  assert.equal(reservations,0);
});

test('SoundCloud preloads require full renditions, bound retries and reject partial HLS',async t=>{
  const {dl,active}=controlled(t);
  const source='https://soundcloud.com/fixture/test';
  dl.handle({op:'start',url:source,tool:'yt-dlp',format:'original',cache:true,background:true});
  await tick();
  const {args,child}=active[0];
  assert.ok(args.includes('--abort-on-unavailable-fragments'));
  assert.equal(args[args.indexOf('--fragment-retries')+1],'2');
  assert.ok(args[args.indexOf('--format')+1].split('/').every(f=>f.includes('!*=preview')));
  child.stderr.emit('data','ERROR: fragment timed out');
  child.emit('close',1);await tick();
  assert.equal(dl.handle({op:'local',url:source}).file,null);
  dl.handle({op:'start',url:source,tool:'yt-dlp',format:'original',cache:true,background:true});
  await tick();active[1].finish();await tick();
  assert.ok(dl.hasLocal(source));
});

test('a stalled cache transfer releases its slot, excluding deliberate network pauses',async t=>{
  const net={gate:[0],permitted:()=>!net.gate[0],track(){},untrack(){}};
  const {dl,active}=controlled(t,net);
  let now=0,check;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(global,'setInterval',fn=>{check=fn;return {unref(){}}});
  const job=start(dl,'stalled');await tick();
  net.gate[0]=1;now=110000;check();net.gate[0]=0;
  now+=89999;check();assert.equal(dl.handle({op:'local',url:job.url}).running,true);
  now+=1;check();active[0].child.emit('close',null);await tick();
  assert.match(dl.handle({op:'local',url:job.url}).error,/timed out/);
  assert.equal(dl.busy(),false);
});

test('private queue imports recheck quota after another writer finishes, without evicting its song or leaking a job', async t => {
  const {dl, active} = controlled(t, undefined, true);
  const quota = 256 * 1024 * 1024;
  dl.handle({op:'cache-config',limitGb:0.25,wanted:[url('other'),url('phone')],protected:[]});
  const other = start(dl, 'other');
  await tick();
  assert.throws(() => dl.stageCache('other',url('other'),'wav',20), {code:409});
  const incoming = dl.stageCache('phone',url('phone'),'wav',20);
  try {
    fs.writeFileSync(incoming.file, Buffer.alloc(20));
    assert.equal(start(dl, 'phone'),null);
    assert.equal(dl.handle({op:'jobs'}).jobs.length,1);
    active[0].finish(quota - 10);
    assert.equal((await done(dl,other.id)).state,'done');
    await assert.rejects(incoming.publish(()=>{}),{code:507});
  } finally { await incoming.close(); }
  assert.equal(dl.hasLocal(url('other')),true);
  assert.equal(dl.hasLocal(url('phone')),false);
  assert.equal(dl.cacheStatus().bytes,quota-10);
  assert.equal(dl.busy(),false);
  assert.equal(fs.existsSync(incoming.file),false);
  assert.throws(() => dl.stageCache('phone',url('phone'),'wav',20),{code:507});
});

test('a clear during a phone transfer or an index write failure leaves no visible or unmetered song', async t => {
  const {dl,options} = controlled(t, undefined, true);
  for (const operation of ['clear','index']) {
    const incoming = dl.stageCache('phone',url('phone'),'wav',20);
    try {
      fs.writeFileSync(incoming.file,Buffer.alloc(20));
      if (operation === 'clear') await dl.handle({op:'cache-clear'});
      else fs.mkdirSync(path.join(options.cacheDir,'index.json.tmp'));
      await assert.rejects(incoming.publish(()=>{}),operation==='clear'?{code:409}:undefined);
    } finally { await incoming.close(); }
    assert.equal(dl.hasLocal(url('phone')),false);
    assert.equal(dl.cacheStatus().bytes,0);
    assert.equal(dl.busy(),false);
    assert.deepEqual(fs.readdirSync(options.cacheDir).filter(name=>/\.(wav|part)$/.test(name)),[]);
  }
});

test('turning preloading off stops automatic work but preserves manual and foreground songs', async t => {
  const { dl, active } = controlled(t);
  const automatic = start(dl, 'auto'), manual = start(dl, 'manual'), playing = start(dl, 'playing', false);
  await tick();
  dl.handle({ op: 'cache-config', limitGb: 1, manualOnly: true, wanted: [url('manual')], protected: [] });
  assert.throws(() => start(dl, 'late'), /preloading is off/);
  for (const j of active) j.finish();
  assert.equal((await done(dl, manual.id)).state, 'done');
  assert.equal((await done(dl, playing.id)).state, 'done');
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find(j => j.id === automatic.id).state, 'cancelled');
});

test('two background slots and independent foreground slot; queued background promotes without duplicates', async t => {
  const { dl, active } = controlled(t);
  const a = start(dl, 'a'), b = start(dl, 'b'), c = start(dl, 'c');
  await tick();
  assert.deepEqual(active.map(j => j.url), [url('a'), url('b')]);
  assert.equal(start(dl, 'c', false).id, c.id);
  assert.equal(start(dl, 'a', false).id, a.id);
  start(dl, 'd', false);
  await tick();
  // Two foreground slots (DL-FAST-001): d starts beside the promoted c instead of after it.
  assert.deepEqual(active.map(j => j.url).sort(), [url('a'), url('b'), url('c'), url('d')]);
  for (const j of active) j.finish();
  assert.equal((await done(dl, b.id)).state, 'done');
  await tick();
});

test('a new tap starts at once beside the song the listener left, and the newest queued tap goes first', async t => {
  // DL-FAST-001: with one foreground slot a tap waited for the previous song's download to finish.
  const { dl, active } = controlled(t);
  keepAll(dl, undefined, 'left', 'tapped', 'older', 'newest');
  const running = (id) => active.find(j => j.url === url(id));
  start(dl, 'left', false); await settle();
  start(dl, 'tapped', false); await settle();
  assert.deepEqual(active.map(j => j.url), [url('left'), url('tapped')], 'the second tap does not wait for the first');
  start(dl, 'older', false); start(dl, 'newest', false);
  await settle();
  assert.equal(active.length, 2, 'two foreground downloads at once');
  running('left').finish(); await settle();
  assert.equal(active[2].url, url('newest'), 'a freed slot goes to the newest tap');
  running('tapped').finish(); await settle();
  assert.equal(active[3].url, url('older'));
  running('newest').finish(); running('older').finish();
  await settle();
});


test('background quota never churns wanted songs; foreground can evict wanted but not protected', async t => {
  const { dl } = fixture(t, 170 * 1024 * 1024);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: [url('a'), url('b')] });
  assert.equal((await done(dl, start(dl, 'a').id)).state, 'done');
  const failed = await done(dl, start(dl, 'b').id);
  assert.equal(failed.state, 'failed'); assert.match(failed.error, /cache limit/i);
  assert.ok(dl.localFile(url('a')));
  assert.equal((await done(dl, start(dl, 'b', false).id)).state, 'done');
  assert.equal(dl.localFile(url('a')), null);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [url('b')], wanted: [url('a'), url('b')] });
  assert.equal((await done(dl, start(dl, 'a', false).id)).state, 'failed');
  assert.ok(dl.localFile(url('b')));
});

test('rejected quota leaves evictable files untouched and simultaneous completions respect quota', async t => {
  const { dl, active } = controlled(t);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: [url('a'), url('b')] });
  const a = start(dl, 'a'), b = start(dl, 'b'); await tick();
  active[0].finish(170 * 1024 * 1024); active[1].finish(170 * 1024 * 1024);
  assert.equal((await done(dl, a.id)).state, 'done');
  assert.equal((await done(dl, b.id)).state, 'failed');
  const config = dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [url('a')], wanted: [] });
  assert.ok(config.bytes <= config.limitBytes);
  const c = start(dl, 'c'); await tick(); active[2].finish(20 * 1024 * 1024); await done(dl, c.id);
  const d = start(dl, 'd', false); await tick(); active[3].finish(100 * 1024 * 1024);
  assert.equal((await done(dl, d.id)).state, 'failed');
  assert.ok(dl.localFile(url('c')), 'failed insertion must not partially evict');
});


// DL-KEEP-RUNNING-001 (owner, 2026-12-17): a change of list cancels only QUEUED obsolete work; a running transfer
// finishes (before this, `b` at 80% was cancelled the moment it left the list).
test('latest configuration cancels obsolete QUEUED jobs, lets a running one finish, and starts the wanted one', async t => {
  const { dl, active } = controlled(t);
  const a = start(dl, 'a'), b = start(dl, 'b'), c = start(dl, 'c'), far = start(dl, 'far');
  await tick();
  assert.deepEqual(active.map(j => j.url), [url('a'), url('b')], 'two run, c and far are queued');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [url('a')], wanted: [url('far')] });
  assert.throws(() => dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: Array(10001).fill(url('a')) }), /wanted/i);
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find(j => j.id === c.id).state, 'cancelled', 'queued and unwanted: cancelled');
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find(j => j.id === b.id).state, 'running', 'running and unwanted: left to finish');
  active[1].finish(); await tick();
  assert.equal((await done(dl, b.id)).state, 'done');
  assert.ok(dl.localFile(url('b')), 'the finished bytes are kept until the cache needs the room');
  assert.equal(active[2].url, url('far'));
  active[0].finish(); active[2].finish();
  assert.equal((await done(dl, a.id)).state, 'done');
  assert.equal((await done(dl, far.id)).state, 'done');
});

// Several ticks: a finished job resolves its spawn promise, finalizes, then releases its slot.
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const keepAll = (dl, parallel, ...ids) => dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ids.map(url), ...(parallel === undefined ? {} : { parallel }) });

test('a source deferred while queued releases its slot to the next row without another provider attempt', async t => {
  const {dl, active, options} = controlled(t);
  const events = [];
  options.onCacheEvent = (action, data) => events.push([action,data.url]);
  keepAll(dl, 1, 'first', 'blocked', 'last');
  start(dl, 'first'); start(dl, 'blocked'); start(dl, 'last');
  await settle();
  options.cacheRetryAt = u => u === url('blocked') ? Date.now() + 90000 : 0;
  active[0].finish();
  await settle();
  assert.deepEqual(active.map(j => j.url), [url('first'),url('last')]);
  assert.deepEqual(events.filter(([,u])=>u===url('blocked')), [['cancelled',url('blocked')]]);
  assert.equal(dl.handle({op:'local',url:url('blocked')}).error, 'Background retry deferred.');
  active[1].finish();
  await settle();
});

test('an empty output never appears ready and its failure cannot reappear after a successful retry is evicted', async t => {
  const {dl,active} = controlled(t);
  const source=url('retry');
  start(dl,'retry'); await settle();
  active[0].finish(0); await settle();
  assert.match(dl.handle({op:'local',url:source}).error,/empty/);
  assert.equal(dl.hasLocal(source),false);
  start(dl,'retry',false); await settle();
  active[1].finish(20); await settle();
  assert.equal(dl.hasLocal(source),true);
  await dl.handle({op:'evict',url:source});
  assert.equal(dl.handle({op:'local',url:source}).error,null);
});

test('truncated private queue entries disappear from both badge and playback probes', async t => {
  const {dl,active,options} = controlled(t);
  const source=url('truncated');
  start(dl,'truncated'); await settle();
  active[0].finish(20); await settle();
  fs.truncateSync(dl.localFile(source),5);
  assert.equal(dl.hasLocal(source),false);
  assert.equal(dl.handle({op:'local-batch',urls:[source]}).items[source].cached,false);
  assert.equal(dl.exportFile(source),null);
  const restarted=createDownloads(options);
  assert.equal(restarted.hasLocal(source),false);
  assert.equal(restarted.localFile(source),null);
  assert.equal(dl.localFile(source),null);
});

test('releases the next slot in current queue order after a reorder or an out-of-order lookup', async t => {
  const { dl, active } = controlled(t);
  keepAll(dl, 1, 'first', 'last', 'middle', 'second');
  for (const id of ['first', 'last', 'middle', 'second']) start(dl, id);
  await settle();
  assert.deepEqual(active.map(j => j.url), [url('first')]);
  keepAll(dl, 1, 'first', 'second', 'last', 'middle');
  active[0].finish(); await settle();
  assert.equal(active[1].url, url('second'));
  // A linked device changed the committed queue while a tab still listed
  // the previous order. Dispatch follows the committed queue first.
  dl.setQueueOrder([url('middle'), url('last')]);
  active[1].finish(); await settle();
  assert.equal(active[2].url, url('middle'));
  active[2].finish(); await settle();
  assert.equal(active[3].url, url('last'));
  active[3].finish(); await settle();
});

test('raising parallel starts more queued downloads at once, without waiting for one to finish', async t => {
  const { dl, active } = controlled(t);
  for (const id of ['a', 'b', 'c', 'd', 'e']) start(dl, id);
  await settle();
  assert.deepEqual(active.map(j => j.url), [url('a'), url('b')], 'the default is two background downloads');
  assert.equal(keepAll(dl, 4, 'a', 'b', 'c', 'd', 'e').parallel, 4);
  await settle();
  assert.deepEqual(active.map(j => j.url), [url('a'), url('b'), url('c'), url('d')], 'raising starts the queued songs immediately');
  for (const j of active) j.finish();
  await settle();
});

test('lowering parallel below the running count keeps those downloads and starts nothing new', async t => {
  const { dl, active } = controlled(t);
  const ids = ['a', 'b', 'c', 'd'];
  keepAll(dl, 3, ...ids);
  const jobs = ids.map(id => start(dl, id));
  await settle();
  assert.equal(active.length, 3);
  keepAll(dl, 1, ...ids);
  await settle();
  const running = () => dl.handle({ op: 'jobs' }).jobs.filter(j => j.state === 'running').map(j => j.url);
  assert.deepEqual(running(), [url('a'), url('b'), url('c')], 'lowering must not cancel or orphan running downloads');
  assert.equal(active.length, 3, 'nothing new starts while the count is over the new limit');
  active[0].finish(); await settle();
  assert.equal(active.length, 3, 'two still running: still over the limit');
  active[1].finish(); await settle();
  assert.equal(active.length, 3, 'one still running: already at the limit');
  active[2].finish(); await settle();
  assert.equal(active.length, 4, 'the last queued song starts once the count drops under the limit');
  active[3].finish();
  for (const j of jobs) assert.equal((await done(dl, j.id)).state, 'done');
});

test('parallel is rejected rather than clamped, and an absent parallel keeps the current limit', async t => {
  const { dl, active } = controlled(t);
  for (const bad of [0, 7, 2.5, '2', null, true, NaN, Infinity, -1]) {
    assert.throws(() => dl.handle({ op: 'cache-config', limitGb: 0.25, parallel: bad }), /parallel/i, `rejects ${String(bad)}`);
  }
  assert.equal(keepAll(dl, 6).parallel, 6);
  assert.equal(keepAll(dl, 1).parallel, 1);
  for (const id of ['a', 'b', 'c']) start(dl, id);
  await settle();
  assert.equal(active.length, 1, 'the configured limit of one is in force');
  assert.equal(keepAll(dl, undefined, 'a', 'b', 'c').parallel, 1, 'an absent parallel changes nothing');
  await settle();
  assert.equal(active.length, 1);
  for (let i = 0; i < 3; i++) { active[i].finish(); await settle(); }
});

test('Docker quota changes keep unplayed files and only reclaim a released song under pressure after restart', async t => {
  const network=require('../../docker-container/network.cjs').networkGate();
  t.after(()=>network.close());
  const {dl,active,options}=controlled(t,network,true);
  const config={op:'cache-config',limitGb:0.5,wanted:[url('first')],keepQueued:true};
  dl.handle(config);
  const first=start(dl,'first');
  await settle();
  const bytes=270*1024*1024;
  active[0].finish(bytes);
  assert.equal((await done(dl,first.id)).state,'done');
  dl.handle({...config,limitGb:0.25,wanted:[]});
  assert.ok(dl.localFile(url('first')));
  assert.throws(()=>start(dl,'blocked'),/cache limit/i);
  assert.equal(dl.health().cache_reclaimable_bytes,0);
  assert.equal(dl.handle({op:'evict',url:url('first'),ifNeeded:true}).removed,false);
  assert.ok(dl.localFile(url('first')));
  assert.equal(dl.health().cache_reclaimable_bytes,bytes);
  dl.shutdown();
  const reopened=createDownloads(options);
  reopened.handle({...config,limitGb:0.25});
  reopened.handle({...config,limitGb:0.25});
  assert.equal(reopened.health().cache_reclaimable_bytes,bytes,'a played song still listed after restart stays released');
  reopened.handle({...config,limitGb:0.25,wanted:[url('second')]});
  assert.equal(reopened.health().cache_reclaimable_bytes,bytes);
  const second=start(reopened,'second');
  await settle();active[1].finish();
  assert.equal((await done(reopened,second.id)).state,'done');
  assert.equal(reopened.localFile(url('first')),null);
  assert.ok(reopened.localFile(url('second')));
  reopened.handle({op:'evict',url:url('second'),ifNeeded:true});
  reopened.handle({...config,wanted:[]});
  reopened.handle({...config,wanted:[url('second')]});
  assert.equal(reopened.health().cache_reclaimable_bytes,0);
  assert.equal(reopened.handle({op:'evict',url:url('second')}).removed,true);
  reopened.shutdown();
});

test('Docker saves the cache index once per linked queue jump',async t=>{
  const {dl,active,options}=controlled(t,undefined,true);
  t.after(()=>dl.shutdown());
  const songs=['first','second','third'];
  for(const id of songs){
    const job=start(dl,id);
    await settle();
    active.at(-1).finish();
    assert.equal((await done(dl,job.id)).state,'done');
  }
  const writes=t.mock.method(fs,'renameSync');
  const index=path.join(options.cacheDir,'index.json');
  dl.updateReleases(songs.map(url),[]);
  dl.updateReleases(songs.map(url),[]);
  assert.equal(writes.mock.calls.filter(c=>c.arguments[1]===index).length,1);
  assert.equal(dl.health().cache_reclaimable_bytes,60);
  dl.updateReleases([],songs.slice(1).map(url));
  assert.equal(writes.mock.calls.filter(c=>c.arguments[1]===index).length,2);
  assert.equal(dl.health().cache_reclaimable_bytes,20);
});

test('Docker protects the active handoff window from stale releases and pressure after restart',async t=>{
  const network=require('../../docker-container/network.cjs').networkGate();
  t.after(()=>network.close());
  const {dl,active,options}=controlled(t,network,true);
  const config={op:'cache-config',limitGb:0.5,wanted:[],keepQueued:true};
  dl.handle(config);
  const job=start(dl,'next');
  await settle();
  const bytes=270*1024*1024;
  active[0].finish(bytes);
  assert.equal((await done(dl,job.id)).state,'done');
  dl.handle({op:'evict',url:url('next'),ifNeeded:true});
  dl.shutdown();
  const reopened=createDownloads(options);
  t.after(()=>reopened.shutdown());
  reopened.setQueueOrder([...Array.from({length:10},(_,i)=>url('song'+i)),url('next')],11);
  reopened.handle({...config,limitGb:0.25});
  reopened.handle({op:'evict',url:url('next'),ifNeeded:true});
  assert.equal(reopened.health().cache_reclaimable_bytes,0);
  assert.throws(()=>start(reopened,'archive'),/cache limit/i);
  assert.ok(reopened.hasLocal(url('next')));
  reopened.setQueueOrder([url('archive')],11);
  assert.equal(reopened.health().cache_reclaimable_bytes,bytes);
});

test('Docker supports a 300 GB queue without raising the desktop ceiling', t => {
  const network = require('../../docker-container/network.cjs').networkGate();
  t.after(() => network.close());
  const docker = controlled(t, network).dl;
  const desktop = controlled(t).dl;
  const config = { op: 'cache-config', limitGb: 300 };
  assert.equal(docker.handle(config).limitBytes, 300 * 1024 ** 3);
  assert.throws(() => docker.handle({ ...config, limitGb: 300.25 }), /300 GB/);
  assert.throws(() => desktop.handle(config), /20 GB/);
});

test('Docker admits ten simultaneous background jobs across clients without blocking a tap', async t => {
  const network = require('../../docker-container/network.cjs').networkGate();
  t.after(()=>network.close());
  const a = controlled(t,network), b = controlled(t,network);
  const ids = Array.from({length:11},(_,i)=>'item'+i);
  keepAll(a.dl,10,...ids);
  keepAll(b.dl,10,'waiting','tap');
  assert.throws(()=>keepAll(b.dl,11), /between 1 and 10/);
  for (const id of ids) start(a.dl,id);
  start(b.dl,'waiting');
  start(b.dl,'tap',false);
  await settle();
  assert.equal(a.active.length,10);
  assert.deepEqual(b.active.map(j=>j.url),[url('tap')]);
  a.active[0].finish();await settle();
  assert.equal(b.active[1].url,url('waiting'));
  assert.equal(network.slots.count(),10);
  for (const j of [...a.active.slice(1),...b.active])j.finish();
  await settle();
  assert.equal(a.active.length,11);
  a.active[10].finish();await settle();
  assert.equal(network.slots.count(),0);
});

test('Docker priority changes keep another client’s queued job and a quota update keeps the current song protected', async t => {
  const network = require('../../docker-container/network.cjs').networkGate();
  t.after(() => network.close());
  const { dl, active } = controlled(t, network);
  const config = { op: 'cache-config', limitGb: 0.25, parallel: 1, keepQueued: true };
  dl.handle(config);
  const playing = start(dl, 'playing'), waiting = start(dl, 'other-client');
  await settle();
  dl.handle({ ...config, protected: [url('playing')], wanted: [url('playing')] });
  dl.handle(config);
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find(job => job.id === waiting.id).state, 'queued');
  active[0].finish(170 * 1024 * 1024);
  await settle();
  assert.equal((await done(dl, playing.id)).state, 'done');
  assert.equal(active[1].url, url('other-client'));
  active[1].finish();
  assert.equal((await done(dl, waiting.id)).state, 'done');
  const tap = start(dl, 'tap', false);
  await settle();
  active[2].finish(100 * 1024 * 1024);
  assert.equal((await done(dl, tap.id)).state, 'failed');
  assert.ok(dl.localFile(url('playing')));
});

test('the foreground slot is additional to a full background set', async t => {
  const { dl, active } = controlled(t);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  keepAll(dl, 6, ...ids, 'now');
  for (const id of ids) start(dl, id);
  await settle();
  assert.equal(active.length, 6);
  start(dl, 'now', false);
  await settle();
  assert.equal(active.length, 7, 'the foreground download runs alongside six background downloads');
  assert.equal(active[6].url, url('now'));
  for (const j of active) j.finish();
  await settle();
});

// Rolling-cache retention (ROLLING-CACHE-001). A listening list longer than the quota must keep a
// window around the songs about to play: obsolete files go first, then the tail, never the next song.
const MB = 1024 * 1024;
/** Runs one background/foreground download to completion at a chosen size. */
const fill = async (dl, active, id, bytes, background = true) => {
  const job = start(dl, id, background);
  await settle();
  const process = active.find((a) => a.url === url(id) && !a.done);
  if (!process) return done(dl, job.id);
  process.done = true;
  process.finish(bytes);
  return done(dl, job.id);
};

test('switching lists evicts the songs left behind before anything on the new list', async (t) => {
  const { dl, active } = controlled(t);
  // 0.25 GiB holds four 60 MB songs with room to spare, five do not fit.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['a', 'b', 'c', 'd'].map(url) });
  for (const id of ['a', 'b', 'c', 'd']) assert.equal((await fill(dl, active, id, 60 * MB)).state, 'done', id);
  // The listener switches list: a and d are no longer wanted, b and c still are.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['b', 'c', 'e'].map(url) });
  assert.ok(dl.localFile(url('a')), 'a list switch alone evicts nothing: the files still fit');
  assert.ok(dl.localFile(url('d')));
  assert.equal((await fill(dl, active, 'e', 60 * MB)).state, 'done');
  assert.equal(dl.localFile(url('a')), null, 'the least recently used obsolete song goes first');
  assert.ok(dl.localFile(url('d')), 'only as much obsolete audio as needed is dropped');
  assert.ok(dl.localFile(url('b')) && dl.localFile(url('c')), 'songs on the new list are untouched');
});

test('an obsolete file goes before a wanted song even when it is the NEWEST in the cache', async (t) => {
  // The sibling test above has the obsolete song also be the oldest, so plain LRU would pick it
  // anyway and the ordering is never actually proven. This one inserts in the FOREGROUND, where
  // every wanted song is evictable, so the sort order alone decides: plain LRU would take 'a',
  // the song that plays next, because the left-behind song is the newest file in the cache.
  const { dl, active } = controlled(t);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['a', 'b', 'c', 'd'].map(url) });
  for (const id of ['a', 'b', 'c', 'd']) assert.equal((await fill(dl, active, id, 60 * MB)).state, 'done', id);
  // d was cached last, and the listener now leaves it behind; a is the oldest but still on the list.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['a', 'b', 'c', 'e'].map(url) });
  assert.equal((await fill(dl, active, 'e', 60 * MB, false)).state, 'done');
  assert.equal(dl.localFile(url('d')), null, 'the song left behind goes, newest or not');
  assert.ok(dl.localFile(url('a')), 'the oldest file stays because it is still on the list');
  assert.ok(dl.localFile(url('b')) && dl.localFile(url('c')));
});

test('a list longer than the quota rolls forward: the tail goes, the next songs stay', async (t) => {
  const { dl, active } = controlled(t);
  const order = ['b', 'c', 'e', 'f', 'g'];
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: order.map(url) });
  for (const id of ['b', 'c', 'e', 'f']) assert.equal((await fill(dl, active, id, 60 * MB)).state, 'done', id);
  // g is the last song on the list; it must not displace the songs that play before it.
  const tail = await fill(dl, active, 'g', 60 * MB);
  assert.equal(tail.state, 'failed');
  assert.match(tail.error, /cache limit/i);
  assert.ok(['b', 'c', 'e', 'f'].every((id) => dl.localFile(url(id))), 'no churn of the songs ahead');
  // The listener jumps to g, so g is now the next song and f is the far tail. Keeping every wanted
  // song would deadlock here; the plan drops the furthest-away song instead.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['g', 'b', 'c', 'e', 'f'].map(url) });
  assert.equal((await fill(dl, active, 'g', 60 * MB)).state, 'done', 'the cache rolls instead of deadlocking');
  assert.equal(dl.localFile(url('f')), null, 'the song furthest from playing is the one that goes');
  assert.ok(['b', 'c', 'e'].every((id) => dl.localFile(url(id))), 'the songs about to play are kept');
});

test('eviction never reaches a protected deck or a song kept in the Music folder', async (t) => {
  const { dl, active, dir } = controlled(t);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [url('a')], wanted: [url('a'), url('b')] });
  assert.equal((await fill(dl, active, 'a', 170 * MB)).state, 'done');
  await dl.handle({ op: 'keep', url: url('a') });
  assert.equal(dl.handle({ op: 'local', url: url('a') }).kept, true);
  // b is the next song and has to come from somewhere, but a is a live deck: the download fails
  // rather than silently cutting the audio playing on it.
  const blocked = await fill(dl, active, 'b', 170 * MB, false);
  assert.equal(blocked.state, 'failed');
  assert.ok(dl.localFile(url('a')), 'the protected deck keeps its file');
  // Once a is no longer protected or wanted, its cache copy is evictable - and the Music copy is not.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: [url('b')] });
  assert.equal((await fill(dl, active, 'b', 170 * MB, false)).state, 'done');
  const held = dl.handle({ op: 'local', url: url('a') });
  assert.equal(held.cached, false, 'the evictable cache entry is gone');
  assert.equal(held.kept, true, 'the kept copy in the Music folder survived');
  assert.equal(fs.readdirSync(path.join(dir, 'music')).filter((f) => f.endsWith('.opus')).length, 1);
});

test('a change of list cancels only obsolete QUEUED background work, never a running or manual download', async (t) => {
  const { dl, active } = controlled(t);
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: ['a', 'b', 'c', 'd'].map(url), parallel: 3 });
  const auto = start(dl, 'a');
  const manual = start(dl, 'b', false);
  const keeping = start(dl, 'c');
  await dl.handle({ op: 'keep', url: url('c') });
  await settle();
  const queued = start(dl, 'd'); // the three slots are taken: this one waits
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [], wanted: [url('zzzzzzzzzzz')], parallel: 3 });
  // DL-KEEP-RUNNING-001: the running background song is left to finish; only the queued one is dropped.
  assert.equal(dl.handle({ op: 'jobs' }).jobs.find((j) => j.id === queued.id).state, 'cancelled', 'a queued song nobody is waiting for is dropped');
  for (const a of active) if (!a.done) { a.done = true; a.finish(); }
  await settle();
  await done(dl, keeping.id);
  const state = (id) => dl.handle({ op: 'jobs' }).jobs.find((j) => j.id === id).state;
  assert.equal(state(auto.id), 'done', 'a background song already arriving finishes');
  assert.ok(dl.localFile(url('a')), 'its bytes are kept, first to go when room is needed');
  assert.equal(state(manual.id), 'done', 'a foreground download the listener asked for runs on');
  assert.equal(state(keeping.id), 'done', 'a download a Keep is riding on runs on');
  assert.equal(dl.handle({ op: 'local', url: url('c') }).kept, true, 'the Keep landed in the Music folder');
});

const scratch = require('node:os').tmpdir();
const url = (id) => `https://music.youtube.com/watch?v=${id}`;
const done = async (dl, id) => {
  for (let n = 0; n < 100; n++) {
    const job = dl.handle({ op: 'jobs' }).jobs.find((j) => j.id === id);
    if (['done', 'failed'].includes(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('download did not finish');
};
function fixture(t, bytes = 20) {
  const dir = fs.mkdtempSync(path.join(scratch, 'aw-cache-test-'));
  fs.writeFileSync(path.join(dir, 'yt-dlp.exe'), 'fixture');
  fs.writeFileSync(path.join(dir, 'ffmpeg.exe'), 'fixture');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = {
    toolsDir: dir, saveDir: path.join(dir, 'saved'), cacheDir: path.join(dir, 'cache'),
    tempRoot: path.join(dir, 'tmp'),
    // Stands in for the native directory dialog: always "picks" dir/MyMusic.
    chooseFolder: () => path.join(dir, 'MyMusic'),
    spawnImpl(_program, args) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.pid = 0; child.kill = () => {};
      process.nextTick(() => {
        // yt-dlp takes `--paths <dir>`; spotdl takes `--output <dir>/<template>`.
        const jobDir = args.includes('--paths')
          ? args[args.indexOf('--paths') + 1]
          : path.dirname(args[args.indexOf('--output') + 1]);
        fs.mkdirSync(jobDir, { recursive: true });
        fs.writeFileSync(path.join(jobDir, 'full-song.opus'), '');
        fs.truncateSync(path.join(jobDir, 'full-song.opus'), bytes);
        child.emit('close', 0);
      });
      return child;
    },
  };
  return { dir, dl: createDownloads(cfg) };
}

test('automatic full song stays in private quota cache; Keep copies it without deleting playback', async (t) => {
  const { dir, dl } = fixture(t);
  const source = url('dQw4w9WgXcQ');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [source] });
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  const firstResult = await done(dl, job.id);
  assert.equal(firstResult.state, 'done', firstResult.error);
  assert.equal(dl.handle({ op: 'local', url: source }).file.bytes, 20);
  assert.equal(fs.existsSync(path.join(dir, 'saved', 'full-song.opus')), false);
  const kept = (await dl.handle({ op: 'keep', url: source })).job;
  assert.equal(kept.state, 'done');
  assert.equal(fs.existsSync(path.join(dir, 'saved', 'full-song.opus')), true);
  assert.equal(dl.handle({ op: 'local', url: source }).file.bytes, 20);
  assert.equal(dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [] }).bytes, 20);
  dl.shutdown();
});

test('choosing a folder moves where music is kept, and the song is still tracked there', async (t) => {
  // The settings picker is only meaningful if the NEXT song actually lands in the chosen folder and
  // the app still knows it holds it (otherwise the duplicate bug returns the moment you move folders).
  const { dir, dl } = fixture(t);
  const chosen = path.join(dir, 'MyMusic');
  const source = url('dQw4w9WgXcQ');
  const picked = await dl.handle({ op: 'choose-folder' });
  assert.equal(picked.saves_to, chosen, 'the shell reports the new folder');
  assert.equal(fs.existsSync(chosen), true, 'the folder is created, not just recorded');
  // Cache a song, then Keep it: the permanent copy must go to the chosen folder.
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [source] });
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  assert.equal((await done(dl, job.id)).state, 'done');
  const kept = (await dl.handle({ op: 'keep', url: source })).job;
  assert.equal(kept.state, 'done');
  assert.deepEqual(fs.readdirSync(chosen).filter((f) => f.endsWith('.opus')), ['full-song.opus'], 'song is in the chosen folder');
  assert.equal(fs.existsSync(path.join(dir, 'saved', 'full-song.opus')), false, 'and not in the old one');
  // Still tracked, so a second Download reuses it instead of writing a duplicate.
  assert.equal(dl.handle({ op: 'local', url: source }).kept, true, 'the moved song is still known to be kept');
  // Songs kept BEFORE the move must stay known. The index lives at a fixed path for exactly this
  // reason: rebinding it to each chosen folder would strand every earlier record.
  const second = url('kJQP7kiw5Fk');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [second] });
  const j2 = dl.handle({ op: 'start', url: second, tool: 'yt-dlp', format: 'original', label: 'Two', cache: true }).job;
  assert.equal((await done(dl, j2.id)).state, 'done');
  await dl.handle({ op: 'keep', url: second });
  assert.equal(dl.handle({ op: 'local', url: source }).kept, true, 'the first song is still kept after a second');
  assert.equal(dl.handle({ op: 'local', url: second }).kept, true, 'and so is the second');
  dl.shutdown();
});

test('a finished spotdl download is registered, so pressing Download again does not refetch it', async (t) => {
  // The registration was gated on `tool === 'yt-dlp'`, so a spotdl song was never recorded: the app
  // did not know it already held the file and a second press wrote "Artist - Title (2).opus".
  const { dir, dl } = fixture(t);
  fs.writeFileSync(path.join(dir, 'spotdl.exe'), 'fixture');
  const track = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
  const first = dl.handle({ op: 'start', url: track, tool: 'spotdl', format: 'mp3', label: 'Song' }).job;
  assert.equal((await done(dl, first.id)).state, 'done');
  // The library index lives beside the songs, so count audio files only.
  const songs = () => fs.readdirSync(path.join(dir, 'saved')).filter((f) => f.endsWith('.opus') || f.endsWith('.mp3'));
  assert.deepEqual(songs(), ['full-song.opus'], 'one song after the first download');
  const held = dl.handle({ op: 'local', url: track });
  assert.ok(held.file, 'the shell knows it holds this song');
  assert.equal(held.kept, true, 'an explicit download is a kept copy');
  const response = require('./local-audio.cjs').localAudioResponse(new Request('https://app.test/local-audio'), track, dl);
  assert.equal(response.status, 200);
  assert.equal((await response.arrayBuffer()).byteLength, held.file.bytes);
  // Second press: the app can now see the file, and no duplicate is written.
  assert.deepEqual(songs(), ['full-song.opus'], 'no "Artist - Title (2).opus" duplicate');
  dl.shutdown();
});

test('local separates an evictable cache entry from a permanently kept copy', async (t) => {
  // The card badge reads `kept`, not `file`: `file` is true for a mere cache entry too, and calling
  // that "Kept in Music folder" would erase the distinction. Android already returns both flags.
  const { dir, dl } = fixture(t);
  const source = url('dQw4w9WgXcQ');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [source] });
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  assert.equal((await done(dl, job.id)).state, 'done');
  const cachedOnly = dl.handle({ op: 'local', url: source });
  assert.ok(cachedOnly.file, 'a cached song is still playable');
  assert.equal(cachedOnly.cached, true);
  assert.equal(cachedOnly.kept, false, 'a cache entry is NOT a kept copy');
  await dl.handle({ op: 'keep', url: source });
  const afterKeep = dl.handle({ op: 'local', url: source });
  assert.equal(afterKeep.kept, true, 'an explicit Keep is reported as kept');
  assert.equal(fs.existsSync(path.join(dir, 'saved', 'full-song.opus')), true);
  dl.shutdown();
});

test('local-batch reads up to 100 badges without changing LRU or pruning a missing kept file', async t => {
  const { dir, dl } = fixture(t);
  const cached = url('batchcached'), kept = url('batchkept'), gone = url('batchgone');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [cached, kept, gone] });
  for (const link of [cached, kept, gone]) {
    const { job } = dl.handle({ op: 'start', url: link, tool: 'yt-dlp', format: 'original', cache: true });
    assert.equal((await done(dl, job.id)).state, 'done');
  }
  await dl.handle({ op: 'keep', url: kept });
  await dl.handle({ op: 'keep', url: gone });
  const keepIndex = path.join(dir, 'saved', '.airwave-library.json');
  const keptFile = dl.handle({ op: 'local', url: gone }).file.name;
  fs.unlinkSync(path.join(dir, 'saved', keptFile));
  const cacheIndex = path.join(dir, 'cache', 'index.json');
  const beforeCache = fs.readFileSync(cacheIndex);
  const beforeKeep = fs.readFileSync(keepIndex);
  const items = dl.handle({ op: 'local-batch', urls: [cached, kept, gone, url('missing'), 'https://evil.example/audio'] }).items;
  assert.deepEqual(items[cached], { cached: true, kept: false });
  assert.deepEqual(items[kept], { cached: true, kept: true });
  assert.deepEqual(items[gone], { cached: true, kept: false });
  assert.deepEqual(items[url('missing')], { cached: false, kept: false });
  assert.equal(Object.hasOwn(items, 'https://evil.example/audio'), false);
  assert.deepEqual(fs.readFileSync(cacheIndex), beforeCache, 'badge lookup does not touch LRU');
  assert.deepEqual(fs.readFileSync(keepIndex), beforeKeep, 'badge lookup does not prune missing kept files');
  assert.throws(() => dl.handle({ op: 'local-batch', urls: Array(101).fill(cached) }), /100/);
  assert.throws(() => dl.handle({ op: 'local-batch', urls: 'not an array' }), /array/i);
  dl.shutdown();
});

test('manual Keep during an automatic download persists when it completes', async (t) => {
  const { dl } = fixture(t);
  const source = url('aaaaaaaaaaa');
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  assert.equal((await dl.handle({ op: 'keep', url: source })).job.id, job.id);
  const result = await done(dl, job.id);
  assert.equal(result.state, 'done');
  assert.match(result.saved_to, /saved/);
  dl.shutdown();
});

test('LRU evicts old cache to stay under 0.25 GiB; protected playing song is never removed', async (t) => {
  const { dl } = fixture(t, 170 * 1024 * 1024);
  const a = url('aaaaaaaaaaa'), b = url('bbbbbbbbbbb');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [] });
  const first = dl.handle({ op: 'start', url: a, tool: 'yt-dlp', format: 'original', label: 'A', cache: true }).job;
  assert.equal((await done(dl, first.id)).state, 'done');
  const second = dl.handle({ op: 'start', url: b, tool: 'yt-dlp', format: 'original', label: 'B', cache: true }).job;
  assert.equal((await done(dl, second.id)).state, 'done');
  assert.equal(dl.handle({ op: 'local', url: a }).file, null);
  assert.equal(dl.handle({ op: 'local', url: b }).file.bytes, 170 * 1024 * 1024);
  assert.ok(dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [b] }).bytes <= 0.25 * 1024 ** 3);
  const third = dl.handle({ op: 'start', url: a, tool: 'yt-dlp', format: 'original', label: 'A', cache: true }).job;
  assert.equal((await done(dl, third.id)).state, 'failed');
  assert.match(dl.handle({ op: 'local', url: a }).error, /protected songs/i);
  assert.ok(dl.handle({ op: 'local', url: b }).file);
  dl.shutdown();
});

test('health reports the queue cache usage and its limit, and reading it evicts nothing', async (t) => {
  const { dl } = fixture(t);
  const source = url('dQw4w9WgXcQ');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [source] });
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  assert.equal((await done(dl, job.id)).state, 'done');
  const health = dl.handle({ op: 'health' });
  assert.equal(health.cache_bytes, 20);
  assert.equal(health.cache_limit_bytes, Math.floor(0.25 * 1024 ** 3));
  assert.equal(dl.handle({ op: 'local', url: source }).file.bytes, 20);
  dl.shutdown();
});

/**
 * RESET-APP-001 — "reset everything back to default" has to include the songs the app downloaded,
 * or the promise in Settings is false. A copy the owner chose to KEEP lives in their Music folder
 * and is theirs; a reset must not touch it.
 */
test('cache-clear empties the evictable cache and leaves kept Music copies alone', async (t) => {
  const { dl, dir } = fixture(t);
  const saves = path.join(dir, 'saved');
  const a = url('aaaaaaaaaaa'), b = url('bbbbbbbbbbb');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [] });
  for (const u of [a, b]) {
    const { job } = dl.handle({ op: 'start', url: u, tool: 'yt-dlp', format: 'original', label: 'S', cache: true });
    assert.equal((await done(dl, job.id)).state, 'done');
  }
  assert.ok(dl.handle({ op: 'local', url: a }).file, 'cached before the reset');
  await dl.handle({ op: 'keep', url: b });
  const keptBefore = fs.readdirSync(saves).length;
  assert.ok(keptBefore > 0, 'a kept copy exists in the Music folder');

  const res = dl.handle({ op: 'cache-clear' });
  assert.ok(res.removed >= 1, `expected cached files removed, got ${res.removed}`);
  assert.equal(dl.handle({ op: 'health' }).cache_bytes, 0, 'the evictable cache is empty');
  assert.equal(dl.handle({ op: 'local', url: a }).file, null, 'a cache-only song is gone');
  // The kept song is still playable, because the copy in the owner's Music folder is theirs and
  // a reset does not touch it. That is the promise Settings makes.
  const keptAfter = dl.handle({ op: 'local', url: b });
  assert.ok(keptAfter.file, 'a kept song survives the reset and still plays');
  assert.equal(keptAfter.kept, true);
  assert.equal(fs.readdirSync(saves).length, keptBefore, 'kept Music copies must survive a reset');
  dl.shutdown();
});

test('cache-clear on an empty cache is a no-op, not an error', async (t) => {
  const { dl } = fixture(t);
  const res = dl.handle({ op: 'cache-clear' });
  assert.equal(res.removed, 0);
  assert.equal(dl.handle({ op: 'health' }).cache_bytes, 0);
  dl.shutdown();
});

/**
 * REMOVE-FOREVER-001 — removing a song from the queue removes the app's own downloaded copy of it. Only that song's
 * evictable cache copy goes; other songs and copies kept in the Music folder (the owner's files) stay.
 */
test('evict deletes one song from the cache and nothing else', async (t) => {
  const { dl, dir } = fixture(t);
  const saves = path.join(dir, 'saved');
  const a = url('aaaaaaaaaaa'), b = url('bbbbbbbbbbb'), c = url('ccccccccccc');
  dl.handle({ op: 'cache-config', limitGb: 0.25, protected: [] });
  for (const u of [a, b, c]) {
    const { job } = dl.handle({ op: 'start', url: u, tool: 'yt-dlp', format: 'original', label: 'S', cache: true });
    assert.equal((await done(dl, job.id)).state, 'done');
  }
  await dl.handle({ op: 'keep', url: c });
  const keptBefore = fs.readdirSync(saves).length;
  const before = dl.handle({ op: 'health' }).cache_bytes;
  assert.deepEqual(dl.handle({ op: 'evict', url: a }), { removed: true });
  assert.equal(dl.handle({ op: 'local', url: a }).file, null, 'the removed song is gone');
  assert.ok(dl.handle({ op: 'local', url: b }).file, 'another song stays');
  assert.ok(dl.handle({ op: 'health' }).cache_bytes < before);
  assert.deepEqual(dl.handle({ op: 'evict', url: a }), { removed: false }, 'twice is harmless');
  assert.deepEqual(dl.handle({ op: 'evict', url: c }), { removed: true }, 'its cache copy goes');
  assert.ok(dl.handle({ op: 'local', url: c }).file, 'but a copy kept in the Music folder is the owner\'s and stays');
  assert.equal(fs.readdirSync(saves).length, keptBefore);
  dl.shutdown();
});

test('200 completions retain only 50, and active polls drop old results', async t => {
  const { dl } = fixture(t);
  const source = url('dQw4w9WgXcQ');
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  await done(dl, job.id);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (let i = 0; i < 200; i++) await dl.handle({ op: 'keep', url: source });
  assert.equal(dl.handle({ op: 'jobs' }).jobs.length, 50);
  assert.equal(dl.handle({ op: 'jobs', active: true }).jobs.length, 50);
  Date.now.mock.mockImplementation(() => now + 10001);
  assert.equal(dl.handle({ op: 'jobs', active: true }).jobs.length, 0);
  assert.equal(dl.handle({ op: 'jobs' }).jobs.length, 50);
});

test('cache-config does not stat every song on each maintenance tick', async t => {
  const { dl } = fixture(t);
  const source = url('dQw4w9WgXcQ');
  const { job } = dl.handle({ op: 'start', url: source, tool: 'yt-dlp', format: 'original', label: 'Song', cache: true });
  await done(dl, job.id);
  const stat = t.mock.method(fs, 'statSync');
  const config = { op: 'cache-config', limitGb: 0.25, protected: [source] };
  for (let i = 0; i < 10; i++) assert.equal(dl.handle(config).bytes, 20);
  assert.equal(stat.mock.callCount(), 0);
});

test('a manual save supplies a playable source before completion and keeps the media URL private', async t => {
  const { createStreams } = require('./streams.cjs');
  const { PassThrough } = require('node:stream');
  const { dir } = fixture(t);
  const streams = createStreams({ toolsDir: dir, spawnImpl() { throw new Error('duplicate resolver'); } });
  let finish;
  const link = url('abcdefghijk');
  const source = 'https://cdn.example.test/audio.webm';
  const dl = createDownloads({ toolsDir: dir, saveDir: path.join(dir, 'music'), cacheDir: path.join(dir, 'other-cache'),
    tempRoot: path.join(dir, 'work'), downloading: streams.downloading,
    spawnImpl(_exe, args) {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      finish = () => {
        fs.writeFileSync(path.join(args[args.indexOf('--paths') + 1], 'test.opus'), 'test');
        child.stdout.end();
        child.emit('close', 0);
      };
      setImmediate(() => {
        if (!args.includes('--print')) return;
        child.stdout.write('JPLAY_STREAM:{"protocol":"https","acodec":"opus","vcodec":"none",');
        child.stdout.write('"ext":"webm","url":"' + source + '"}\n');
      });
      return child;
    } });
  const job = dl.handle({ op: 'start', url: link, tool: 'yt-dlp', format: 'original', cache: false }).job;
  await tick();
  try {
    assert.equal((await streams.resolve(link)).url, source);
    const jobs = dl.handle({ op: 'jobs' }).jobs;
    assert.equal(jobs.find(j => j.id === job.id).state, 'running');
    assert.equal(JSON.stringify(jobs).includes(source), false);
  } finally { finish(); }
  assert.equal((await done(dl, job.id)).state, 'done');
});

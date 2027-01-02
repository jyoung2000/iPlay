'use strict';
// STREAM-DL-001: playing a song from its source while its download runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createStreams, streamArgs, parseStream, streamable, isAgeRestricted, isYouTubeAgeFailure } = require('./streams.cjs');

const YT = 'https://music.youtube.com/watch?v=KavaUJxnNVU';
// The shape yt-dlp printed for that song on 2026-11-10 (link shortened).
const PRINTED = JSON.stringify({
  url: 'https://rr7---sn-x.googlevideo.com/videoplayback?expire=1794371146&itag=251&mime=audio%2Fwebm',
  http_headers: { 'User-Agent': 'Mozilla/5.0 Chrome/151', Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
  ext: 'webm', acodec: 'opus', protocol: 'https', duration: 184,
});

function fakeSpawn(stdout, code = 0, calls = []) {
  return (exe, args) => {
    calls.push({ exe, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      if (code === 0) child.stdout.emit('data', stdout);
      else child.stderr.emit('data', 'ERROR: [youtube] KavaUJxnNVU: Video unavailable\n');
      child.emit('close', code);
    });
    return child;
  };
}
function failingSpawn(stderr) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => { child.stderr.emit('data', stderr); child.emit('close', 1); });
    return child;
  };
}
const req = (range) => ({ headers: new Headers(range ? { range } : {}), signal: undefined });
const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];

test('asks yt-dlp for one progressive audio file, the link after --, downloading nothing', () => {
  const a = streamArgs(YT);
  assert.deepEqual(a.slice(-2), ['--', YT]);
  assert.ok(a.includes('--ignore-config') && a.includes('--no-playlist'));
  assert.equal(a[a.indexOf('-f') + 1], 'bestaudio[protocol=https]/bestaudio[protocol=http]/best[protocol=https]/best[protocol=http]');
  assert.ok(!a.includes('--exec') && !a.includes('-o') && !a.includes('--output'));
});

test('offers every yt-dlp downloader-approved platform; never Spotify or an arbitrary URL', () => {
  for (const link of [
    YT,
    'https://www.youtube.com/watch?v=jfKfPfyJRdk',
    'https://soundcloud.com/forss/flickermood',
    'https://audius.co/Lofibeat/stars-in-the-sky-lofi-beats-370899',
    'https://benprunty.bandcamp.com/track/giant-step',
    'https://hearthis.at/random1-ej/deep-by-random-creative-commons-royalty-free/',
    'https://archive.org/download/cold-funk-by-kevin-macleod/cold-funk-by-kevin-macleod.mp3',
  ]) assert.equal(streamable(link), true, link);
  for (const link of [
    'https://evil.example/watch?v=x',
    'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl',
    'http://music.youtube.com/watch?v=KavaUJxnNVU',
    'https://archive.org/download/item/evil.zip',
    'https://hearthis.at/a/song/../secret/',
  ]) assert.equal(streamable(link), false, link);
});

test('reads the printed file: link, headers and when it expires', () => {
  const s = parseStream(`[youtube] noise\n${PRINTED}\n`);
  assert.match(s.url, /^https:\/\/rr7---sn-x\.googlevideo\.com\/videoplayback\?/);
  assert.equal(s.headers['User-Agent'], 'Mozilla/5.0 Chrome/151');
  assert.equal(s.expiresAt, 1794371146000);
  assert.equal(s.duration, 184);
});

test('refuses a segment list, a non-web link and an empty answer', () => {
  assert.throws(() => parseStream(JSON.stringify({ url: 'https://x/playlist.m3u8', protocol: 'm3u8_native' })), /cannot be streamed/);
  assert.throws(() => parseStream(JSON.stringify({ url: 'file:///C:/Windows/win.ini', protocol: 'https' })), /no audio file/);
  assert.throws(() => parseStream(''), /no audio file/);
});

test('asks once for songs requested together, and reuses the answer until near its expiry', async () => {
  const calls = [];
  let t = 1794371146000 - 3600_000;
  const s = createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn(PRINTED, 0, calls), now: () => t });
  const [a, b] = await Promise.all([s.resolve(YT), s.resolve(YT)]);
  assert.equal(calls.length, 1);
  assert.equal(a, b);
  assert.match(calls[0].exe, /yt-dlp\.exe$/);
  await s.resolve(YT);
  assert.equal(calls.length, 1);
  t = 1794371146000 - 30_000; // inside the last minute before the link expires
  await s.resolve(YT);
  assert.equal(calls.length, 2);
});

test('Audius single MP3 format is playable even when yt-dlp labels its video codec unknown, but video is not', () => {
  const a = parseStream(JSON.stringify({ url: 'https://api.audius.co/v1/tracks/95wro/stream', ext: 'mp3', acodec: 'mp3', vcodec: 'unknown', protocol: 'https', duration: 71 }));
  assert.equal(a.ext, 'mp3');
  assert.throws(() => parseStream(JSON.stringify({ url: 'https://cdn.example/video.mp4', ext: 'mp4', acodec: 'aac', vcodec: 'h264', protocol: 'https' })), /video/);
  assert.throws(() => parseStream(JSON.stringify({ url: 'https://cdn.example/mute.mp3', ext: 'mp3', acodec: 'none', protocol: 'https' })), /audio/);
});

test('does not fetch a private resolved URL or follow a redirect to one', async () => {
  for (const url of ['http://127.0.0.1/private', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/private']) {
    assert.throws(() => parseStream(JSON.stringify({ url, protocol: 'http', acodec: 'mp3' })), /public/);
  }
  const fetched = [];
  const s = createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn(PRINTED), lookupImpl: publicLookup, fetchImpl: async (url) => {
    fetched.push(url);
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  } });
  assert.equal((await s.serve(req(), YT)).status, 502);
  assert.equal(fetched.length, 1);
});

test('refuses a public hostname resolving to a private address before fetching', async () => {
  let fetches = 0;
  const s = createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn(PRINTED), lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }], fetchImpl: async () => { fetches++; return new Response('audio'); } });
  assert.equal((await s.serve(req(), YT)).status, 502);
  assert.equal(fetches, 0);
});

test('a failed lookup is not remembered, and its reason is kept and logged', async () => {
  const calls = [];
  const lines = [];
  const s = createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn('', 1, calls), log: (l) => lines.push(l) });
  await assert.rejects(s.resolve(YT), /Video unavailable/);
  assert.match(lines[0], /^no stream for https:\/\/music\.youtube\.com\/watch\?v=KavaUJxnNVU after \d+ ms: .*Video unavailable/);
  await assert.rejects(s.resolve(YT), /Video unavailable/);
  assert.equal(calls.length, 2);
  await assert.rejects(s.resolve('https://soundcloud.com/forss/flickermood'), /Video unavailable/);
  assert.equal(calls.length, 3);
  await assert.rejects(s.resolve('https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl'), /Not a link this app streams/);
  assert.equal(calls.length, 3);
});

test('isAgeRestricted: explicit age verification only, never the bot challenge', () => {
  assert.equal(isAgeRestricted('ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.'), true);
  assert.equal(isAgeRestricted('This video may be inappropriate for some users'), true);
  assert.equal(isAgeRestricted('ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot'), false);
  assert.equal(isAgeRestricted("Sign in to confirm you're not a bot. confirm your age"), false);
  assert.equal(isAgeRestricted('ERROR: Video unavailable'), false);
  assert.equal(isAgeRestricted(''), false);
  assert.equal(isAgeRestricted(null), false);
});

test('an age-verification failure is a 404 carrying x-stream-error; no other failure carries it', async () => {
  const age = 'ERROR: [youtube] KavaUJxnNVU: Sign in to confirm your age. This video may be inappropriate for some users.\n';
  const bot = "ERROR: [youtube] KavaUJxnNVU: Sign in to confirm you're not a bot. Use --cookies-from-browser\n";
  const a = await createStreams({ toolsDir: 'C:/tools', spawnImpl: failingSpawn(age), log: () => {} }).serve(req(), YT);
  assert.equal(a.status, 404);
  assert.equal(a.headers.get('x-stream-error'), 'age-verification');
  assert.equal(a.headers.get('content-type'), 'text/plain');
  assert.match(await a.text(), /confirm your age/);
  const b = await createStreams({ toolsDir: 'C:/tools', spawnImpl: failingSpawn(bot), log: () => {} }).serve(req(), YT);
  assert.equal(b.status, 404);
  assert.equal(b.headers.get('x-stream-error'), null);
  const c = await createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn('', 1), log: () => {} }).serve(req(), YT);
  assert.equal(c.status, 404);
  assert.equal(c.headers.get('x-stream-error'), null);
  assert.match(await c.text(), /Video unavailable/);
});

test('serves the source\u2019s bytes at the app origin, passing the range and yt-dlp\u2019s headers through', async () => {
  const seen = [];
  const s = createStreams({
    toolsDir: 'C:/tools', spawnImpl: fakeSpawn(PRINTED), lookupImpl: publicLookup,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return new Response('OPUS', { status: 206, headers: { 'content-type': 'audio/webm', 'content-length': '4', 'content-range': 'bytes 0-3/3367064', 'set-cookie': 'x=1', 'access-control-allow-origin': 'https://music.youtube.com' } });
    },
  });
  const r = await s.serve(req('bytes=0-3'), YT);
  assert.equal(r.status, 206);
  assert.equal(await r.text(), 'OPUS');
  assert.equal(r.headers.get('content-range'), 'bytes 0-3/3367064');
  assert.equal(r.headers.get('content-type'), 'audio/webm');
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal(seen[0].init.headers.Range, 'bytes=0-3');
  assert.equal(seen[0].init.headers['User-Agent'], 'Mozilla/5.0 Chrome/151');
  // A malformed range is not forwarded.
  await s.serve(req('bytes=0-3, 9-'), YT);
  assert.equal(seen[1].init.headers.Range, undefined);
});

test("isYouTubeAgeFailure: only YouTube's own terminal age error counts", () => {
  const ageLine = 'ERROR: [youtube] KavaUJxnNVU: Sign in to confirm your age. This video may be inappropriate for some users.';
  assert.equal(isYouTubeAgeFailure(YT, ageLine), true);
  assert.equal(isYouTubeAgeFailure('https://youtu.be/KavaUJxnNVU', ageLine), true);
  assert.equal(isYouTubeAgeFailure('https://m.youtube.com/watch?v=KavaUJxnNVU', ageLine), true);
  assert.equal(isYouTubeAgeFailure('https://www.youtube.com/watch?v=KavaUJxnNVU', ageLine), true);
  assert.equal(isYouTubeAgeFailure('https://soundcloud.com/artist/track', 'ERROR: [soundcloud] 1: Sign in to confirm your age'), false);
  assert.equal(isYouTubeAgeFailure(YT, 'WARNING: [youtube] x: Sign in to confirm your age\nERROR: [youtube] x: HTTP Error 403: Forbidden'), false);
  assert.equal(isYouTubeAgeFailure(YT, 'WARNING: [youtube] x: Sign in to confirm your age'), false);
  assert.equal(isYouTubeAgeFailure(YT, null), false);
  assert.equal(isYouTubeAgeFailure(YT, 'Sign in to confirm your age'), false);
  assert.equal(isYouTubeAgeFailure(YT, 'ERROR: [youtube] x: Sign in to confirm your age\rERROR: [youtube] x: HTTP Error 403: Forbidden'), false);
  assert.equal(isYouTubeAgeFailure(YT, '  ERROR: [youtube] x: Sign in to confirm your age'), false);
  assert.equal(isYouTubeAgeFailure(YT, 'ERROR: [soundcloud] 1: Sign in to confirm your age\nERROR: [youtube] x: Sign in to confirm your age'), true);
});

test('a SoundCloud age message never sets the reason; a YouTube warning then a final 403 does not either', async () => {
  const sc = await createStreams({ toolsDir: 'C:/tools', spawnImpl: failingSpawn('ERROR: [soundcloud] 1: Sign in to confirm your age\n'), log: () => {} }).serve(req(), 'https://soundcloud.com/artist/track');
  assert.equal(sc.status, 404);
  assert.equal(sc.headers.get('x-stream-error'), null);
  assert.match(await sc.text(), /confirm your age/);
  const w = await createStreams({ toolsDir: 'C:/tools', spawnImpl: failingSpawn('WARNING: [youtube] KavaUJxnNVU: Sign in to confirm your age\nERROR: [youtube] KavaUJxnNVU: HTTP Error 403: Forbidden\n'), log: () => {} }).serve(req(), YT);
  assert.equal(w.status, 404);
  assert.equal(w.headers.get('x-stream-error'), null);
  assert.match(await w.text(), /403/);
});

test('an expired link is asked for afresh; a refused link is a 404 the page falls back from', async () => {
  const calls = [];
  let status = 403;
  const s = createStreams({ toolsDir: 'C:/tools', spawnImpl: fakeSpawn(PRINTED, 0, calls), lookupImpl: publicLookup, fetchImpl: async () => new Response('', { status }), log: () => {} });
  assert.equal((await s.serve(req(), YT)).status, 502);
  status = 200;
  assert.equal((await s.serve(req(), YT)).status, 200);
  assert.equal(calls.length, 2);
  assert.equal((await s.serve(req(), 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl')).status, 404);
});

test('a matching download supplies a checked stream, with a fallback for segmented media', async () => {
  const calls = [];
  const streams = createStreams({ toolsDir: '.', spawnImpl: fakeSpawn(PRINTED, 0, calls), now: () => 1000 });
  const offer = streams.downloading(YT);
  const play = streams.resolve(YT);
  offer(PRINTED);
  assert.deepEqual(await play, parseStream(PRINTED));
  assert.deepEqual(await streams.resolve(YT), parseStream(PRINTED));
  assert.equal(calls.length, 0);
  const other = 'https://music.youtube.com/watch?v=dQw4w9WgXcQ';
  const end = streams.downloading(other);
  const fallback = streams.resolve(other);
  end('{"protocol":"m3u8_native"}');
  assert.deepEqual(await fallback, parseStream(PRINTED));
  assert.equal(calls.length, 1);
});

test('a slow download does not hold the foreground resolver for eight seconds', async () => {
  const calls = [];
  const streams = createStreams({ toolsDir: '.', spawnImpl: fakeSpawn(PRINTED, 0, calls) });
  const finish = streams.downloading(YT);
  const before = Date.now();
  const selected = await streams.resolve(YT);
  const elapsed = Date.now() - before;
  finish(null);
  assert.deepEqual(selected, parseStream(PRINTED));
  assert.equal(calls.length, 1);
  assert.ok(elapsed < 2000, 'stream took ' + elapsed + ' ms');
});

test('download metadata arriving after stream lookup starts can win without restarting the audio', async () => {
  let killed = 0;
  const streams = createStreams({ toolsDir: '.', now: () => 1000, spawnImpl: () => {
    const child = new EventEmitter();
    child.kill = () => { killed++; child.emit('close', -1); };
    return child;
  } });
  const first = streams.resolve(YT);
  const second = streams.resolve(YT);
  const offer = streams.downloading(YT);
  offer(PRINTED);
  assert.deepEqual(await first, parseStream(PRINTED));
  assert.deepEqual(await second, parseStream(PRINTED));
  assert.deepEqual(await streams.resolve(YT), parseStream(PRINTED));
  assert.equal(killed, 1);
});

test('YouTube verification and 429 pause new extractor work without evicting warm streams',async()=>{
  const {createYoutubeBackoff}=require('./streams.cjs');
  let ms=1000,calls=0;
  const guard=createYoutubeBackoff(()=>ms);
  const other=YT.replace('music.','www.').replace('KavaUJxnNVU','fixture0002');
  const s=createStreams({toolsDir:'.',youtubeBackoff:guard,now:()=>ms,log:()=>{},
    spawnImpl:(...args)=>(++calls===2?failingSpawn("ERROR: [youtube] x: Sign in to confirm you're not a bot.\n"):fakeSpawn(PRINTED))(...args)});
  await s.resolve(YT);
  await assert.rejects(s.resolve(other));
  await assert.rejects(s.resolve(other),/temporarily paused/);
  assert.equal(guard.until('https://soundcloud.com/artist/song'),0);
  await s.resolve(YT);
  assert.equal(calls,2);
  ms+=300001;
  await s.resolve(other);
  assert.equal(calls,3);
  guard.observe(YT,'WARNING: [youtube] HTTP Error 429\nERROR: [youtube] x: not found');
  assert.equal(guard.until(YT),0);
  guard.observe(YT,'ERROR: [youtube] HTTP Error 429: Too Many Requests');
  assert.ok(guard.until(other)>ms);
});

test('a media 429 blocks repeated ranges and new YouTube work across restarts until Retry-After',async t=>{
  const {createYoutubeBackoff}=require('./streams.cjs');
  const fs=require('node:fs'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'jplay-media-pause-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'pause.json'), calls=[];
  let clock=1000000,fetches=0;
  const now=()=>clock;
  const open=()=>{
    const guard=createYoutubeBackoff(now,file);
    const streams=createStreams({toolsDir:'.',now,log:()=>{},youtubeBackoff:guard,
      spawnImpl:fakeSpawn(PRINTED,0,calls),lookupImpl:publicLookup,
      fetchImpl:async()=>++fetches===1
        ? new Response('private',{status:429,headers:{'retry-after':'731'}})
        : new Response('ok',{status:206})});
    return {guard,streams};
  };
  const first=open();
  const denied=await first.streams.serve(req('bytes=0-'),YT);
  assert.equal(denied.status,429);
  assert.equal(denied.headers.get('retry-after'),'731');
  assert.doesNotMatch(await denied.text(),/private/);
  assert.equal(first.guard.until(YT),clock+731000);
  assert.equal(first.guard.until('https://soundcloud.com/artist/song'),0);
  const alias=YT.replace('music.','www.');
  const burst=await Promise.all(Array.from({length:15},()=>first.streams.serve(req('bytes=10-'),alias)));
  assert.ok(burst.every(r=>r.status===429));
  assert.deepEqual(Object.values(JSON.parse(fs.readFileSync(file,'utf8'))).sort(),[0,1731000]);
  clock+=730500;
  const restarted=open();
  assert.equal((await restarted.streams.serve(req(),alias)).headers.get('retry-after'),'1');
  assert.equal(calls.length,1);
  assert.equal(fetches,1);
  clock+=500;
  assert.equal((await restarted.streams.serve(req(),alias)).status,206);
  assert.equal(fetches,2);
});

test('pinned HTTPS retains date-form Retry-After and keeps upstream cookies private',async()=>{
  const {createYoutubeBackoff}=require('./streams.cjs');
  const now=()=>1000000;
  const guard=createYoutubeBackoff(now);
  const requestImpl=(_url,_opts,onResponse)=>{
    const request=new EventEmitter();
    request.end=()=>{
      const response=require('node:stream').Readable.from([]);
      response.statusCode=429;
      response.headers={'retry-after':new Date(now()+510000).toUTCString(),'set-cookie':'private'};
      onResponse(response);
    };
    return request;
  };
  const s=createStreams({toolsDir:'.',now,youtubeBackoff:guard,log:()=>{},
    spawnImpl:fakeSpawn(PRINTED),lookupImpl:publicLookup,requestImpl});
  const response=await s.serve(req(),YT);
  assert.equal(response.status,429);
  assert.equal(response.headers.get('retry-after'),'510');
  assert.equal(response.headers.get('set-cookie'),null);
});

test('a queued Music download and a YouTube tap share one answer across public watch hosts', async () => {
  const calls=[];
  const streams=createStreams({toolsDir:'.',spawnImpl:fakeSpawn(PRINTED,0,calls),now:()=>1000});
  const site='https://www.youtube.com/watch?v=abcdefghijk';
  const music=site.replace('www.', 'music.');
  const offer=streams.downloading(music);
  const play=streams.resolve(site);
  offer(PRINTED);
  assert.deepEqual(await play,parseStream(PRINTED));
  assert.deepEqual(await streams.resolve(music),parseStream(PRINTED));
  assert.equal(calls.length,0);
});

test('a resident public result is validated and shared across YouTube hosts',async()=>{
  const calls=[];
  const streams=createStreams({publicResolver:{lookup:async url=>{calls.push(url);return JSON.parse(PRINTED)}},
    spawnImpl:()=>assert.fail('duplicate lookup')});
  const [a,b]=await Promise.all([streams.resolve(YT),streams.resolve(YT.replace('music.','www.'))]);
  assert.deepEqual(a,b);
  assert.equal(a.url,parseStream(PRINTED).url);
  assert.deepEqual(calls,[YT]);
});
test('resident provider refusals retain age checks and pause requests without retrying the CLI',async()=>{
  let reason='age-verification', lookups=0, launches=0;
  const backoff=require('./streams.cjs').createYoutubeBackoff();
  const streams=createStreams({publicResolver:{lookup:async()=>{lookups++;return {error:reason}}},
    youtubeBackoff:backoff,log:()=>{},spawnImpl:()=>{launches++;throw Error('unexpected')}});
  assert.equal((await streams.serve(req(),YT)).headers.get('x-stream-error'),'age-verification');
  reason='limited';
  await assert.rejects(streams.resolve(YT));
  assert.ok(backoff.until(YT)>Date.now());
  await assert.rejects(streams.resolve(YT),/temporarily paused/);
  assert.equal(lookups,2);
  assert.equal(launches,0);
});
test('resident lookup is never given signed-in requests, and busy workers leave the CLI available',async()=>{
  for(const cookies of [undefined,()=>null]){
    let lookups=0;
    const calls=[];
    const streams=createStreams({publicResolver:{lookup:()=>{lookups++;return null}},cookies,toolsDir:'tools',
      spawnImpl:fakeSpawn(PRINTED,0,calls)});
    await streams.resolve(YT);
    assert.equal(lookups,cookies?0:1);
    assert.equal(calls.length,1);
  }
});

'use strict';
// SC-STREAM-001: SoundCloud songs stream from SoundCloud's own HLS address, found without yt-dlp.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScResolver, soundCloudPage, allowedFetch, pickTranscoding, scriptUrls, clientIdIn } = require('./sc-hls.cjs');
const { createHls } = require('./hls.cjs');

const CID = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const PAGE = 'https://soundcloud.com/user-290523936/stayed-together';
const TRACK = {
  policy: 'ALLOW', track_authorization: 'auth.token',
  media: { transcodings: [
    { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/a/stream/hls', preset: 'aac_96k', format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' } },
    { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/b/stream/hls', preset: 'aac_160k', format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' } },
    { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/c/stream/hls', preset: 'opus_0_0', format: { protocol: 'hls', mime_type: 'audio/ogg; codecs="opus"' } },
  ] },
};
const PLAYLIST = 'https://playback.media-streaming.soundcloud.cloud/x/aac_160k/playlist.m3u8?expires=1';

function fakeFetch({ rotate = false } = {}) {
  const asked = [];
  let homeReads = 0;
  const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(), text: async () => body });
  const impl = async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.href === 'https://soundcloud.com/') { homeReads++; return reply(200, '<script crossorigin src="https://a-v2.sndcdn.com/assets/0-a.js"></script><script crossorigin src="https://a-v2.sndcdn.com/assets/49-b.js"></script>'); }
    if (u.hostname === 'a-v2.sndcdn.com') return reply(200, u.pathname.includes('49-b') ? `x={client_id:"${homeReads > 1 ? CID.replace('A', 'Z') : CID}"}` : 'nothing');
    if (u.pathname === '/resolve') {
      if (rotate && u.searchParams.get('client_id') === CID) return reply(401, '');
      return reply(200, JSON.stringify(TRACK));
    }
    if (u.pathname.endsWith('/b/stream/hls')) return reply(200, JSON.stringify({ url: PLAYLIST }));
    return reply(404, '');
  };
  return { impl, asked };
}

test('only SoundCloud song pages are resolved here', () => {
  assert.ok(soundCloudPage(PAGE));
  assert.ok(!soundCloudPage('https://soundcloud.com/blaccmass'));
  assert.ok(!soundCloudPage('https://music.youtube.com/watch?v=H4RELGc9su8'));
  assert.ok(!soundCloudPage('https://soundcloud.com.evil.example/a/b'));
  assert.ok(allowedFetch(PLAYLIST));
  assert.ok(!allowedFetch('http://api-v2.soundcloud.com/x'));
  assert.ok(!allowedFetch('https://127.0.0.1/x'));
});

test('the 160k AAC stream is chosen; a preview-only track has none', () => {
  assert.equal(pickTranscoding(TRACK), TRACK.media.transcodings[1].url);
  assert.equal(pickTranscoding({ ...TRACK, policy: 'SNIP' }), null);
  assert.equal(pickTranscoding({ media: { transcodings: [{ url: 'u', format: { protocol: 'progressive' } }] } }), null);
  assert.deepEqual(scriptUrls('<script crossorigin src="https://a-v2.sndcdn.com/assets/1-x.js"></script>'), ['https://a-v2.sndcdn.com/assets/1-x.js']);
  assert.equal(clientIdIn(`{client_id:"${CID}"}`), CID);
});

test('a song resolves to its playlist, and the client id is read once', async () => {
  const { impl, asked } = fakeFetch();
  const sc = createScResolver({ fetchImpl: impl });
  const first = await sc.resolve(PAGE);
  assert.equal(first.url, PLAYLIST);
  const stream = asked.find((u) => u.includes('/b/stream/hls'));
  assert.match(stream, /client_id=AbCdEf/);
  assert.match(stream, /track_authorization=auth.token/);
  const before = asked.filter((u) => u === 'https://soundcloud.com/').length;
  await sc.resolve(PAGE);
  assert.equal(asked.filter((u) => u === 'https://soundcloud.com/').length, before, 'the second song reuses the client id');
});

test('a rotated client id is read again once', async () => {
  const { impl, asked } = fakeFetch({ rotate: true });
  const sc = createScResolver({ fetchImpl: impl });
  assert.equal((await sc.resolve(PAGE)).url, PLAYLIST);
  assert.equal(asked.filter((u) => u === 'https://soundcloud.com/').length, 2);
});

test('hls.cjs asks SoundCloud directly and never starts yt-dlp for it', async () => {
  let spawned = 0;
  const hls = createHls({ toolsDir: '.', spawnImpl: () => { spawned++; throw new Error('no yt-dlp in this test'); }, soundcloud: { resolve: async () => ({ url: PLAYLIST, headers: {} }) } });
  const r = await hls.info(PAGE);
  assert.equal(r.status, 200);
  assert.match((await r.json()).url, /^\/hls-resource\?t=[0-9a-f]+&i=0$/);
  assert.equal(spawned, 0);
});

test('when SoundCloud cannot be asked directly, yt-dlp is still tried', async () => {
  let spawned = 0;
  const hls = createHls({ toolsDir: '.', spawnImpl: () => { spawned++; throw new Error('spawn failed'); }, soundcloud: { resolve: async () => { throw new Error('SoundCloud status 500.'); } } });
  const r = await hls.info(PAGE);
  assert.equal(r.status, 404);
  assert.equal(spawned, 1);
});

test('the client id is kept between runs', async () => {
  const saved = [];
  const { impl, asked } = fakeFetch();
  await createScResolver({ fetchImpl: impl, store: { load: () => null, save: (v) => saved.push(v) } }).resolve(PAGE);
  assert.equal(saved.length, 1);
  const before = asked.length;
  await createScResolver({ fetchImpl: impl, store: { load: () => saved[0], save: () => {} } }).resolve(PAGE);
  assert.ok(!asked.slice(before).includes('https://soundcloud.com/'), 'a new run reuses the saved id');
});

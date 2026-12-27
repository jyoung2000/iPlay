'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { APP_HOST, appProtocol, openPage, watchPage } = require('./app-page.cjs');

const origin = 'https://' + APP_HOST;
test('fresh local responses include asset failures and media range reads, never the external session', async () => {
  let available = false;
  const serve = appProtocol(async (request, url) => {
    if (url.pathname === '/throws') throw Error('private path');
    if (url.pathname === '/local-audio') return new Response('test', { status: 206, headers: { 'Content-Range': 'bytes 0-3/10' } });
    return available ? new Response('current') : new Response('missing', { status: 404 });
  }, () => new Response('external', { headers: { 'Cache-Control': 'max-age=60' } }));
  const get = path => serve(new Request(origin + path));
  const missing = await get('/assets/x.js');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'private, no-store');
  available = true;
  for (const file of ['/index.html', '/assets/x.js', '/assets/y.css', '/models/model.onnx']) {
    const response = await get(file);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(await response.text(), 'current');
  }
  const file = await get('/local-audio');
  assert.equal(file.headers.get('content-range'), 'bytes 0-3/10');
  assert.equal(file.status, 206);
  assert.equal(await file.text(), 'test');
  const error = await get('/throws');
  assert.equal(error.status, 500);
  assert.equal(error.headers.get('cache-control'), 'private, no-store');
  assert.doesNotMatch(await error.text(), /private path/);
  const outside = await serve(new Request('https://example.invalid/'));
  assert.equal(outside.headers.get('cache-control'), 'max-age=60');
});

test('a failed boot retries once within the trusted origin and never fights a newer navigation', async () => {
  let calls = [], failures = 0;
  const win = {
    webContents: { isCrashed: () => false }, isDestroyed: () => false,
    loadURL: async (url, options) => {
      calls.push([url, options.extraHeaders]);
      throw Error('app failed');
    },
  };
  const run = () => openPage(win, '2.0.0', () => false, () => { failures++; });
  await run();
  assert.deepEqual(calls.map(c => c[0]), [origin + '/index.html?build=2.0.0', origin + '/index.html?build=2.0.0&recover=1']);
  assert.ok(calls.every(c => c[1].includes('no-store')));
  assert.equal(failures, 1);
  calls = [];
  win.loadURL = async () => { calls.push('aborted'); throw Object.assign(Error(), { errno: -3 }); };
  await run();
  assert.equal(calls.length, 1);
  assert.equal(failures, 1);
  win.isDestroyed = () => true;
  await run();
  assert.equal(calls.length, 1);
});

function renderer({retry = false, playing = false, mounted = false} = {}) {
  const handlers = {}, links = [], reloads = [];
  watchPage({
    location: { href: origin + '/index.html?build=7' + (retry ? '&recover=1' : ''), replace: url => reloads.push(url) },
    document: {
      querySelector: () => mounted, querySelectorAll: () => playing ? [{ paused: false, ended: false }] : [],
      body: { append: link => links.push(link) }, createElement: () => ({ style: {} }),
    },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    setTimeout: fn => { handlers.timeout = fn; },
  });
  return { handlers, links, reloads };
}

test('a broken local module or empty startup page retries once and then offers manual reload', () => {
  const { handlers, reloads } = renderer();
  handlers.error({ target: { tagName: 'SCRIPT', src: 'https://example.invalid/assets/foo.js' } });
  handlers.error({ target: { tagName: 'IMG', src: '/assets/art.png' } });
  assert.equal(reloads.length, 0);
  handlers.error({ target: { tagName: 'SCRIPT', src: '/assets/foo.js' } });
  handlers['vite:preloadError']();
  handlers.timeout();
  assert.deepEqual(reloads, [origin + '/index.html?build=7&recover=1']);
  const empty = renderer();
  empty.handlers.timeout();
  assert.equal(empty.reloads.length, 1);
  for (const flags of [{ retry: true }, { mounted: true }, { playing: true }]) {
    const page = renderer(flags);
    page.handlers.error({ target: { tagName: 'LINK', rel: 'stylesheet', href: '/assets/file.css' } });
    page.handlers.timeout();
    assert.equal(page.reloads.length, 0);
    assert.equal(page.links.length, 1);
    assert.match(page.links[0].textContent, /Reload jPlay/);
  }
});

test('renderer loss resumes only a playing checkpoint in the same library and avoids a crash loop',()=>{
  let t=0;
  const state=require('./app-page.cjs').playbackRecovery(()=>t);
  assert.equal(state.take('a','one'),false);
  state.update(true,'a','one');
  assert.equal(state.lost(),250);
  assert.equal(state.take('a','one'),true);
  assert.equal(state.take('a','one'),false);
  state.update(true,'a','one');
  assert.equal(state.lost(),500);
  assert.equal(state.take('a','one'),false);
  assert.equal(state.lost(),1000);
  assert.equal(state.lost(),null);
  t+=61000;
  state.update(true,'a','one');
  assert.equal(state.lost(),250);
  assert.equal(state.take('a','two'),false);
  state.update(true,'a','one');
  state.lost();
  assert.equal(state.take('b','one'),false);
  state.update(true,'a','one');
  state.update(false,'a','one');
  state.lost();
  assert.equal(state.take('a','one'),false);
});

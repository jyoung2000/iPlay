'use strict';
/**
 * PLAY-FAST-WIN-001 (owner, 2026-12-06: "the time it takes to start a song that's downloaded or with a blue icon
 * takes to long"). Measured: the first `health` question ran yt-dlp, spotDL and ffmpeg with spawnSync, freezing the
 * main process for ~3.2 s, and the downloaded song's file (/local-audio) waited behind it. These tests hold the main
 * process free: a tool that takes seconds to answer must never delay `health`, `local` or anything else.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDownloads } = require('./downloads.cjs');

function setup(t, { delayMs = 1500, versions = { 'yt-dlp': '2026.12.06\n', spotdl: 'spotdl 4.2.11\n', ffmpeg: 'ffmpeg version 7.1 Copyright\n' } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-health-fast-'));
  for (const name of ['yt-dlp', 'spotdl', 'ffmpeg']) fs.writeFileSync(path.join(dir, `${name}.exe`), 'fixture');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spawned = [];
  const probeSpawn = (file, args) => {
    const name = path.basename(file, '.exe');
    spawned.push([name, args[0]]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    setTimeout(() => {
      if (args[0] === 'save') {
        // spotDL search: writes the songs it found to the --save-file it was given.
        fs.writeFileSync(args[args.indexOf('--save-file') + 1], JSON.stringify([{ name: 'Song', artists: ['A'] }]));
      } else child.stdout.emit('data', versions[name] ?? '');
      child.emit('close', 0);
    }, delayMs);
    return child;
  };
  const dl = createDownloads({ toolsDir: dir, saveDir: path.join(dir, 'saved'), cacheDir: path.join(dir, 'cache'), tempRoot: path.join(dir, 'tmp'), probeSpawn });
  t.after(() => dl.shutdown());
  return { dl, spawned };
}

test('health answers at once while the tools are still being checked, with no tool run on the main thread', (t) => {
  const { dl, spawned } = setup(t);
  const t0 = performance.now();
  const h = dl.handle({ op: 'health' });
  assert.ok(performance.now() - t0 < 100, 'answered without waiting for a tool');
  assert.equal(typeof h.cache_bytes, 'number');
  assert.equal(h.ready, true, 'tools on disk count as present until checked');
  assert.deepEqual(h.tools.map((x) => [x.id, x.method]), [['yt-dlp', 'checking'], ['spotdl', 'checking'], ['ffmpeg', 'checking']]);
  // The check started in the background, all three at once.
  assert.deepEqual(spawned.map(([n]) => n).sort(), ['ffmpeg', 'spotdl', 'yt-dlp']);
});

test('the Downloads screen (tools: true) gets the checked versions, and later answers reuse them', async (t) => {
  const { dl, spawned } = setup(t, { delayMs: 30 });
  const full = await dl.handle({ op: 'health', tools: true });
  assert.deepEqual(full.tools.map((x) => [x.id, x.present, x.version]), [['yt-dlp', true, '2026.12.06'], ['spotdl', true, '4.2.11'], ['ffmpeg', true, '7.1']]);
  const again = dl.handle({ op: 'health' });
  assert.equal(again.tools[0].version, '2026.12.06');
  assert.equal(spawned.length, 3, 'checked once');
});

test('a tool that will not run is reported missing once checked', async (t) => {
  const { dl } = setup(t, { delayMs: 10, versions: { 'yt-dlp': '2026.12.06\n', spotdl: '', ffmpeg: 'ffmpeg version 7.1\n' } });
  const full = await dl.handle({ op: 'health', tools: true });
  assert.equal(full.tools.find((x) => x.id === 'spotdl').present, false);
  assert.equal(full.ready, false);
});

test('local and every other request answer while a slow tool check or Spotify search is running', async (t) => {
  const { dl } = setup(t, { delayMs: 1500 });
  dl.handle({ op: 'health' });
  const search = dl.handle({ op: 'spotify-search', query: 'song', limit: 5 });
  assert.ok(search instanceof Promise, 'the search runs in the background');
  const t0 = performance.now();
  assert.equal(dl.handle({ op: 'local', url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ' }).file, null);
  assert.deepEqual(dl.handle({ op: 'jobs' }).jobs, []);
  assert.ok(performance.now() - t0 < 100, 'answered while the tools are busy');
  assert.deepEqual((await search).songs, [{ name: 'Song', artists: ['A'] }]);
});

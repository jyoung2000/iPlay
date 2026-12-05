'use strict';
// YT-COOKIES-RUNTIME-001: yt-dlp kept current in the profile; signed-in runs get a JavaScript runtime.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createYtdlp, newer, jsRuntime } = require('./ytdlp-tools.cjs');
const { withCookies, testArgs } = require('./yt-cookies.cjs');

test('yt-dlp date versions compare part by part', () => {
  assert.equal(newer('2026.11.23', '2026.10.26'), true);
  assert.equal(newer('2026.12.04.232701', '2026.12.04'), true);
  assert.equal(newer('2026.10.26', '2026.11.23'), false);
  assert.equal(newer('2026.11.23', '2026.11.23'), false);
  assert.equal(newer('2026.11.23', ''), true, 'anything beats a copy that does not start');
  assert.equal(newer('', '2026.11.23'), false);
});

/** A fake yt-dlp: answers --version from `versions[exe]`, records -U, can "update" by bumping the version. */
function fakeSpawn(versions, calls, onUpdate = () => {}) {
  return (exe, args) => {
    calls.push([path.basename(path.dirname(exe)), args[0]]);
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.kill = () => {};
    setImmediate(() => {
      if (args[0] === '--version') {
        const v = versions[exe] ?? (fs.existsSync(exe) ? fs.readFileSync(exe, 'utf8') : '');
        if (v) c.stdout.emit('data', `${v}\n`);
        c.emit('close', v ? 0 : 1);
      } else { onUpdate(exe); c.emit('close', 0); }
    });
    return c;
  };
}

test('the bundled yt-dlp is placed in the profile, then updated there; an older bundle never replaces a newer copy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-'));
  const bundled = path.join(root, 'bundle', 'yt-dlp.exe');
  fs.mkdirSync(path.dirname(bundled)); fs.writeFileSync(bundled, '2026.11.23');
  const dir = path.join(root, 'profile');
  const calls = [];
  const t = createYtdlp({ bundled, dir, spawnImpl: fakeSpawn({}, calls, (exe) => fs.writeFileSync(exe, '2026.12.01')) });
  assert.equal(t.path(), bundled, 'nothing in the profile yet');
  assert.equal(await t.prepare(), '2026.12.01');
  assert.equal(t.path(), path.join(dir, 'yt-dlp.exe'));
  assert.ok(calls.some(([d, a]) => d === 'profile' && a === '-U'));
  assert.ok(!calls.some(([d, a]) => d === 'bundle' && a === '-U'), 'the packaged copy is never asked to update');
  // A later start with an older bundle keeps the updated copy.
  fs.writeFileSync(bundled, '2026.10.26');
  const t2 = createYtdlp({ bundled, dir, spawnImpl: fakeSpawn({}, []) });
  await t2.prepare();
  assert.equal(fs.readFileSync(path.join(dir, 'yt-dlp.exe'), 'utf8'), '2026.12.01');
});

test('a profile copy that no longer starts falls back to the bundled one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-'));
  const bundled = path.join(root, 'bundle', 'yt-dlp.exe');
  fs.mkdirSync(path.dirname(bundled)); fs.writeFileSync(bundled, '2026.11.23');
  const dir = path.join(root, 'profile');
  const t = createYtdlp({ bundled, dir, spawnImpl: fakeSpawn({}, [], (exe) => fs.writeFileSync(exe, '')) });
  await t.prepare();
  assert.equal(t.path(), bundled);
});

test('signed-in runs carry the cookies and the runtime; signed-out runs carry neither', () => {
  const js = jsRuntime('C:/Apps/jPlay/jPlay.exe');
  assert.equal(js.arg, 'node:C:/Apps/jPlay/jPlay.exe');
  assert.deepEqual(js.env, { ELECTRON_RUN_AS_NODE: '1' });
  assert.deepEqual(withCookies(['-f', 'x', '--', 'u'], 'C:/c.txt', js.arg), ['-f', 'x', '--cookies', 'C:/c.txt', '--js-runtimes', js.arg, '--', 'u']);
  assert.deepEqual(withCookies(['-f', 'x', '--', 'u'], null, js.arg), ['-f', 'x', '--', 'u']);
  assert.deepEqual(testArgs('C:/c.txt', 'u', js.arg).slice(-5), ['C:/c.txt', '--js-runtimes', js.arg, '--', 'u']);
});

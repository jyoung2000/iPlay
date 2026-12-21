'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { submit } = require('./codex.cjs');
const events = ['2026-12-20T14:45:04.019Z discovery gathering 12 50 1 0'];

test('submits a bounded fixed Codex Cloud task without a shell', async () => {
  const run = (exe, args, opts, done) => {
    assert.equal(exe, 'codex.exe');
    assert.equal(opts.shell, false);
    assert.deepEqual(args.slice(0, 6), ['cloud', 'exec', '--env', 'env_test', '--branch', 'main']);
    assert.ok(args[6].includes(events[0]));
    done(null);
  };
  assert.deepEqual(await submit('env_test', events, 'dev', run, 'codex.exe'), { ok: true });
});
test('rejects arbitrary prompts, oversize diagnostics and command flags', async () => {
  for (const [env, lines] of [['--help', events], ['env_bad;test', events], ['id', ['https://private']], ['id', Array(201).fill(events[0])]]) {
    assert.equal((await submit(env, lines, 'dev', assert.fail, 'codex.exe')).ok, false);
  }
  assert.equal((await submit('id', events, 'dev', (_e, _a, _o, cb) => cb(new Error()), 'codex.exe')).ok, false);
});

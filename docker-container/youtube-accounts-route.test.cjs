'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./linked-audio.test.cjs');
const { randomBytes } = require('node:crypto');
const cookieOf = (response) => (response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie') || '').split(';')[0];

async function profile(t) {
  const base = await fixture(t);
  const home = await fetch(base + '/', { headers: { 'X-jPlay': 'guest' } });
  const guest = cookieOf(home);
  const reg = await fetch(base + '/hub/account', {
    method: 'POST', headers: { 'X-jPlay': 'guest', Origin: base, 'Content-Type': 'application/json', Cookie: guest },
    body: JSON.stringify({ action: 'register', name: 'Accounts tester', email: randomBytes(7).toString('hex') + '@example.test', password: randomBytes(18).toString('base64url') }),
  });
  const { mode } = await reg.json();
  const cookie = cookieOf(reg);
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'X-JPlay': mode, Origin: base, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  return { base, post, cookie, mode };
}

test('profile YouTube accounts route persists unlimited accounts, revisions, selection, auto-switch and removal', async (t) => {
  const { base, post } = await profile(t);
  const list = await post('/hub/youtube-accounts', { action: 'list' });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { rev: 0, accounts: [], tombstones: [], activeId: null, autoSwitch: true, lastAutoSwitch: null });

  let snap = await (await post('/hub/youtube-accounts', { action: 'add', rev: 0, label: 'First' })).json();
  assert.equal(snap.rev, 1);
  assert.equal(snap.activeId, snap.accounts[0].id);
  const ids = [snap.accounts[0].id];
  for (let i = 2; i <= 8; i++) {
    snap = await (await post('/hub/youtube-accounts', { action: 'add', rev: snap.rev, label: `Account ${i}` })).json();
    ids.push(snap.accounts.at(-1).id);
  }
  assert.equal(snap.accounts.length, 8, 'no fixed account cap');
  assert.ok(!JSON.stringify(snap).match(/cookie|token|secret/i));

  const conflict = await post('/hub/youtube-accounts', { action: 'add', rev: 1, label: 'Stale' });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).snapshot.rev, snap.rev);

  const selected = await post('/hub/youtube-accounts', { action: 'select', rev: snap.rev, accountId: ids[4] });
  assert.equal(selected.status, 200);
  snap = await selected.json();
  assert.equal(snap.activeId, ids[4]);

  const off = await (await post('/hub/youtube-accounts', { action: 'auto-switch', rev: snap.rev, enabled: false })).json();
  assert.equal(off.autoSwitch, false);
  const blocked = await post('/hub/youtube-accounts', { action: 'switch', rev: off.rev, fromAccountId: ids[4], toAccountId: ids[5] });
  assert.equal(blocked.status, 400);
  const on = await (await post('/hub/youtube-accounts', { action: 'auto-switch', rev: off.rev, enabled: true })).json();
  const switched = await (await post('/hub/youtube-accounts', { action: 'switch', rev: on.rev, fromAccountId: ids[4], toAccountId: ids[5], platform: 'android', reason: 'rate-limited' })).json();
  assert.equal(switched.activeId, ids[5]);
  assert.equal(switched.lastAutoSwitch.from, ids[4]);
  assert.equal(switched.lastAutoSwitch.to, ids[5]);

  const health = await (await post('/hub/youtube-accounts', {
    action: 'health', rev: switched.rev, accountId: ids[5], platform: 'android', state: 'temporarily_unavailable', scope: 'account', cooldownUntil: Date.now() + 60_000,
  })).json();
  assert.equal(health.accounts.find((a) => a.id === ids[5]).health.android.state, 'temporarily_unavailable');
  assert.ok(health.accounts.find((a) => a.id === ids[5]).health.android.cooldownUntil > Date.now());

  const removed = await (await post('/hub/youtube-accounts', { action: 'remove', rev: health.rev, accountId: ids[5] })).json();
  assert.equal(removed.accounts.length, 7);
  assert.equal(removed.tombstones.at(-1).id, ids[5]);
  assert.notEqual(removed.activeId, ids[5], 'removal picks a remaining active account');
  assert.ok(removed.accounts.some((a) => a.id === ids[4]), 'other accounts remain');
  assert.ok(removed.accounts.some((a) => a.id === ids[7]));

  const guest = await fetch(base + '/hub/youtube-accounts', { method: 'POST', headers: { 'X-JPlay': 'guest', Origin: base, 'Content-Type': 'application/json' }, body: '{"action":"list"}' });
  assert.ok([401, 403].includes(guest.status), 'guests do not edit shared account metadata');
});

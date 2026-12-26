'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { State } = require('./state.cjs');
const { youtubeAccounts, YoutubeAccountsError } = require('./youtube-accounts.cjs');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jplay-youtube-accounts-'));
  const state = new State(dir);
  t.after(() => { state.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return youtubeAccounts(state.db, { now: () => 1_800_000_000_000 });
}

test('profile account registry starts empty and uses optimistic revisions', (t) => {
  const registry = setup(t);
  assert.deepEqual(registry.snapshot('profile-a'), { rev: 0, accounts: [], tombstones: [], activeId: null, autoSwitch: true, spread: false, lastAutoSwitch: null });
  const one = registry.mutate('profile-a', 0, 'add', { label: '  Main   account ' });
  assert.equal(one.snapshot.rev, 1);
  assert.equal(one.added.label, 'Main account');
  assert.equal(one.snapshot.activeId, one.added.id);
  assert.throws(() => registry.mutate('profile-a', 0, 'add', { label: 'Stale' }), (error) =>
    error instanceof YoutubeAccountsError && error.code === 'conflict' && error.snapshot.rev === 1);
  assert.equal(registry.snapshot('profile-b').accounts.length, 0, 'profiles stay isolated');
});

test('adds as many labeled accounts as the listener wants and supports rename, select and auto-switch toggle', (t) => {
  const registry = setup(t);
  let snap = registry.snapshot('profile');
  const ids = [];
  for (let i = 0; i < 8; i++) {
    const result = registry.mutate('profile', snap.rev, 'add', { label: `Account ${i + 1}` });
    ids.push(result.added.id);
    snap = result.snapshot;
  }
  assert.equal(ids.length, 8);
  snap = registry.mutate('profile', snap.rev, 'add', { label: 'Ninth' }).snapshot;
  assert.equal(snap.accounts.length, 9);
  snap = registry.mutate('profile', snap.rev, 'select', { accountId: ids[3] }).snapshot;
  assert.equal(snap.activeId, ids[3]);
  snap = registry.mutate('profile', snap.rev, 'rename', { accountId: ids[3], label: 'Listening' }).snapshot;
  assert.equal(snap.accounts.find((a) => a.id === ids[3]).label, 'Listening');
  snap = registry.mutate('profile', snap.rev, 'rename', { accountId: ids[3], label: 'Listening', email: 'listener@example.com' }).snapshot;
  assert.equal(snap.accounts.find((a) => a.id === ids[3]).email, 'listener@example.com');
  assert.equal(snap.accounts.find((a) => a.id === ids[0]).email, undefined);
  snap = registry.mutate('profile', snap.rev, 'email', { accountId: ids[0], email: 'second@example.com' }).snapshot;
  assert.equal(snap.accounts.find((a) => a.id === ids[0]).email, 'second@example.com');
  assert.throws(() => registry.mutate('profile', snap.rev, 'email', { accountId: ids[0], email: 'not-an-email' }), /valid email/);
  assert.equal(snap.accounts.find((a) => a.id === ids[0]).email, 'second@example.com');
  snap = registry.mutate('profile', snap.rev, 'email', { accountId: ids[0], email: '' }).snapshot;
  assert.equal(snap.accounts.find((a) => a.id === ids[0]).email, undefined);
  snap = registry.mutate('profile', snap.rev, 'auto-switch', { enabled: false }).snapshot;
  assert.equal(snap.autoSwitch, false);
  snap = registry.mutate('profile', snap.rev, 'spread', { enabled: true }).snapshot;
  assert.equal(snap.spread, true);
  snap = registry.mutate('profile', snap.rev, 'spread', { enabled: false }).snapshot;
  assert.equal(snap.spread, false);
});

test('health observations are bounded and never contain cookie material', (t) => {
  const registry = setup(t);
  const one = registry.mutate('profile', 0, 'add', { label: 'Phone' });
  const snap = registry.mutate('profile', one.snapshot.rev, 'health', {
    accountId: one.added.id, platform: 'android', state: 'temporarily_unavailable', scope: 'account',
    cooldownUntil: 1_800_000_060_000, lastCheckedAt: 1_800_000_000_000,
  }).snapshot;
  const health = snap.accounts[0].health.android;
  assert.equal(health.state, 'temporarily_unavailable');
  assert.equal(health.scope, 'account');
  assert.equal(health.cooldownUntil, 1_800_000_060_000);
  assert.equal(health.seenAt, 1_800_000_000_000);
  assert.ok(!JSON.stringify(snap).match(/cookie|token|secret/i));
});

test('automatic switch is one explicit revisioned change and honors the toggle', (t) => {
  const registry = setup(t);
  const a = registry.mutate('profile', 0, 'add', { label: 'A' });
  const b = registry.mutate('profile', a.snapshot.rev, 'add', { label: 'B' });
  let snap = registry.mutate('profile', b.snapshot.rev, 'select', { accountId: a.added.id }).snapshot;
  snap = registry.mutate('profile', snap.rev, 'switch', { fromAccountId: a.added.id, toAccountId: b.added.id, reason: 'rate-limited', platform: 'android' }).snapshot;
  assert.equal(snap.activeId, b.added.id);
  assert.equal(snap.lastAutoSwitch.from, a.added.id);
  assert.equal(snap.lastAutoSwitch.to, b.added.id);
  assert.equal(snap.lastAutoSwitch.reason, 'rate-limited');
  assert.throws(() => registry.mutate('profile', snap.rev, 'switch', { fromAccountId: a.added.id, toAccountId: a.added.id }), /changed on another device|Already using/);
  snap = registry.mutate('profile', snap.rev, 'auto-switch', { enabled: false }).snapshot;
  assert.throws(() => registry.mutate('profile', snap.rev, 'switch', { fromAccountId: b.added.id, toAccountId: a.added.id }), /Automatic switching is off/);
});

test('removal tombstones accounts, keeps another active account and blocks stale resurrection', (t) => {
  const registry = setup(t);
  const a = registry.mutate('profile', 0, 'add', { label: 'A' });
  const b = registry.mutate('profile', a.snapshot.rev, 'add', { label: 'B' });
  const removed = registry.mutate('profile', b.snapshot.rev, 'remove', { accountId: a.added.id }).snapshot;
  assert.equal(removed.accounts.length, 1);
  assert.equal(removed.activeId, b.added.id);
  assert.equal(removed.tombstones[0].id, a.added.id);
  assert.throws(() => registry.mutate('profile', removed.rev, 'select', { accountId: a.added.id }), /Unknown YouTube account/);
  assert.equal(registry.snapshot('profile').tombstones[0].label, 'A');
});

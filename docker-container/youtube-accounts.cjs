'use strict';
/**
 * Profile-scoped YouTube account metadata. Credentials stay on the platform
 * that collected them; this registry only stores opaque account ids, labels,
 * optional account emails, the shared selection, the auto-switch setting,
 * safe health observations and tombstones.
 */
const { randomBytes } = require('node:crypto');

const MAX_ACCOUNTS = Number.POSITIVE_INFINITY;
const MAX_LABEL = 40;
const MAX_EMAIL = 254;
const STATES = new Set(['connected', 'needs_sign_in', 'expired', 'checking', 'available', 'temporarily_unavailable', 'unknown']);
const SCOPES = new Set(['account', 'project', 'network', 'unknown']);
const PLATFORMS = new Set(['android', 'windows', 'docker', 'web']);
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class YoutubeAccountsError extends Error {
  constructor(message, code = 'invalid', snapshot = null) {
    super(message);
    this.name = 'YoutubeAccountsError';
    this.code = code;
    this.snapshot = snapshot;
  }
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const blank = () => ({ rev: 0, accounts: [], tombstones: [], activeId: null, autoSwitch: true, spread: false, lastAutoSwitch: null });

function cleanLabel(value) {
  if (typeof value !== 'string') throw new YoutubeAccountsError('Enter an account label.');
  const label = value.trim().replace(/\s+/g, ' ');
  if (!label || label.length > MAX_LABEL || /[\x00-\x1f\x7f]/.test(label)) {
    throw new YoutubeAccountsError(`Use a label up to ${MAX_LABEL} characters.`);
  }
  return label;
}

function cleanId(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new YoutubeAccountsError('Unknown YouTube account.');
  return value;
}

function cleanEmail(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new YoutubeAccountsError('Enter a valid email address.');
  const email = value.trim();
  if (!email) return null;
  if (email.length > MAX_EMAIL || /[\x00-\x1f\x7f]/.test(email) || !EMAIL.test(email)) {
    throw new YoutubeAccountsError('Enter a valid email address up to 254 characters.');
  }
  return email;
}

function cleanReason(value) {
  if (typeof value !== 'string') return 'unavailable';
  const reason = value.trim().slice(0, 80);
  return reason && !/[\x00-\x1f\x7f]/.test(reason) ? reason : 'unavailable';
}

function normalize(raw) {
  const data = blank();
  if (!raw || typeof raw !== 'object') return data;
  if (Number.isSafeInteger(raw.rev) && raw.rev >= 0) data.rev = raw.rev;
  if (Array.isArray(raw.accounts)) data.accounts = raw.accounts.filter((a) => a && ID.test(a.id) && typeof a.label === 'string').map((a) => ({
    id: a.id,
    label: a.label.slice(0, MAX_LABEL),
    ...(typeof a.email === 'string' && a.email.trim() && EMAIL.test(a.email.trim()) ? { email: a.email.trim().slice(0, MAX_EMAIL) } : {}),
    createdAt: Number.isFinite(a.createdAt) ? a.createdAt : 0,
    ...(a.health && typeof a.health === 'object' ? { health: a.health } : {}),
  }));
  if (Array.isArray(raw.tombstones)) data.tombstones = raw.tombstones.filter((a) => a && ID.test(a.id) && typeof a.label === 'string').map((a) => ({
    id: a.id,
    label: a.label.slice(0, MAX_LABEL),
    ...(typeof a.email === 'string' && a.email.trim() && EMAIL.test(a.email.trim()) ? { email: a.email.trim().slice(0, MAX_EMAIL) } : {}),
  }));
  if (raw.activeId === null || (typeof raw.activeId === 'string' && ID.test(raw.activeId))) data.activeId = raw.activeId;
  if (data.activeId && !data.accounts.some((a) => a.id === data.activeId)) data.activeId = data.accounts[0]?.id || null;
  if (typeof raw.autoSwitch === 'boolean') data.autoSwitch = raw.autoSwitch;
  if (typeof raw.spread === 'boolean') data.spread = raw.spread;
  if (raw.lastAutoSwitch && typeof raw.lastAutoSwitch === 'object') data.lastAutoSwitch = raw.lastAutoSwitch;
  return data;
}

function youtubeAccounts(db, { now = Date.now } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS youtube_account_registry(account TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL)');
  const readStmt = db.prepare('SELECT rev, data FROM youtube_account_registry WHERE account=?');
  const saveStmt = db.prepare('INSERT OR REPLACE INTO youtube_account_registry VALUES(?,?,?)');

  function read(profile) {
    // Internal profile ids are opaque; labels and emails live inside the stored snapshot, never in the key.
    const row = typeof profile === 'string' && profile ? readStmt.get(profile) : null;
    if (!row) return blank();
    try {
      const data = normalize(JSON.parse(row.data));
      data.rev = Number(row.rev);
      return data;
    } catch {
      return blank();
    }
  }

  function snapshot(profile) {
    return clone(read(profile));
  }

  function mutate(profile, expectedRev, action, input = {}) {
    if (typeof profile !== 'string' || !profile || typeof action !== 'string') {
      throw new YoutubeAccountsError('Unknown account operation.');
    }
    if (!Number.isSafeInteger(expectedRev) || expectedRev < 0) throw new YoutubeAccountsError('A current revision is required.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new YoutubeAccountsError('Invalid account update.');

    db.exec('BEGIN IMMEDIATE');
    try {
      const current = read(profile);
      if (current.rev !== expectedRev) {
        throw new YoutubeAccountsError('YouTube accounts changed on another device.', 'conflict', clone(current));
      }
      const next = clone(current);
      const existing = (id) => next.accounts.find((a) => a.id === id);
      let added = null;
      switch (action) {
        case 'add': {
          let id;
          do id = randomBytes(12).toString('base64url'); while (next.accounts.some((a) => a.id === id) || next.tombstones.some((a) => a.id === id));
          const email = cleanEmail(input.email);
          added = { id, label: cleanLabel(input.label), ...(email ? { email } : {}), createdAt: now() };
          next.accounts.push(added);
          if (!next.activeId) next.activeId = id;
          break;
        }
        case 'rename': {
          const account = existing(cleanId(input.accountId));
          if (!account) throw new YoutubeAccountsError('Unknown YouTube account.');
          account.label = cleanLabel(input.label);
          if (input.email !== undefined) {
            const email = cleanEmail(input.email);
            if (email) account.email = email;
            else delete account.email;
          }
          break;
        }
        case 'email': {
          const account = existing(cleanId(input.accountId));
          if (!account) throw new YoutubeAccountsError('Unknown YouTube account.');
          const email = cleanEmail(input.email);
          if (email) account.email = email;
          else delete account.email;
          break;
        }
        case 'select': {
          const account = existing(cleanId(input.accountId));
          if (!account) throw new YoutubeAccountsError('Unknown YouTube account.');
          next.activeId = account.id;
          break;
        }
        case 'auto-switch': {
          if (typeof input.enabled !== 'boolean') throw new YoutubeAccountsError('Choose whether automatic switching is enabled.');
          next.autoSwitch = input.enabled;
          break;
        }
        case 'spread': {
          if (typeof input.enabled !== 'boolean') throw new YoutubeAccountsError('Choose whether searches are split across accounts.');
          next.spread = input.enabled;
          break;
        }
        case 'health': {
          const account = existing(cleanId(input.accountId));
          if (!account) throw new YoutubeAccountsError('Unknown YouTube account.');
          const platform = PLATFORMS.has(input.platform) ? input.platform : 'web';
          const state = STATES.has(input.state) ? input.state : 'unknown';
          const scope = SCOPES.has(input.scope) ? input.scope : 'unknown';
          const cooldownUntil = Number.isFinite(input.cooldownUntil) && input.cooldownUntil > 0 ? Math.floor(input.cooldownUntil) : null;
          const lastCheckedAt = Number.isFinite(input.lastCheckedAt) && input.lastCheckedAt > 0 ? Math.floor(input.lastCheckedAt) : now();
          account.health = {
            ...(account.health && typeof account.health === 'object' ? account.health : {}),
            [platform]: {
              state, scope, checkedAt: lastCheckedAt,
              seenAt: now(),
              ...(cooldownUntil && cooldownUntil > now() ? { cooldownUntil } : {}),
              ...(Number.isFinite(input.latencyMs) ? { latencyMs: Math.max(0, Math.min(120000, Math.floor(input.latencyMs))) } : {}),
            },
          };
          break;
        }
        case 'switch': {
          if (!next.autoSwitch) throw new YoutubeAccountsError('Automatic switching is off.', 'invalid', clone(current));
          const from = cleanId(input.fromAccountId);
          const to = cleanId(input.toAccountId);
          const target = existing(to);
          if (!target) throw new YoutubeAccountsError('The next YouTube account is unavailable.');
          if (next.activeId !== from) throw new YoutubeAccountsError('YouTube accounts changed on another device.', 'conflict', clone(current));
          if (from === to) throw new YoutubeAccountsError('Already using that YouTube account.');
          next.activeId = to;
          next.lastAutoSwitch = { from, to, reason: cleanReason(input.reason), platform: PLATFORMS.has(input.platform) ? input.platform : 'web', at: now() };
          break;
        }
        case 'remove': {
          const id = cleanId(input.accountId);
          const account = existing(id);
          if (!account) throw new YoutubeAccountsError('Unknown YouTube account.');
          next.accounts = next.accounts.filter((a) => a.id !== id);
          next.tombstones = [...next.tombstones.filter((a) => a.id !== id), { id, label: account.label, ...(account.email ? { email: account.email } : {}), removedAt: now() }].slice(-50);
          if (next.activeId === id) next.activeId = next.accounts[0]?.id || null;
          break;
        }
        default:
          throw new YoutubeAccountsError('Unknown account operation.');
      }
      next.rev = current.rev + 1;
      saveStmt.run(profile, next.rev, JSON.stringify(next));
      db.exec('COMMIT');
      return { snapshot: clone(next), ...(added ? { added } : {}) };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  return { snapshot, mutate, MAX_ACCOUNTS: Number.POSITIVE_INFINITY, MAX_LABEL, MAX_EMAIL };
}

module.exports = { youtubeAccounts, YoutubeAccountsError, MAX_ACCOUNTS, MAX_LABEL, MAX_EMAIL, STATES, SCOPES, PLATFORMS };

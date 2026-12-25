'use strict';
/**
 * YT-COOKIES-001 (owner, 2026-12-04): "paste in their YouTube cookies in settings to allow them to play age restricted
 * content and explicit music on YouTube. Ensure the users saved cookies persist and stay".
 *
 * The pasted cookies become the cookies.txt yt-dlp reads with `--cookies`. Three shapes are accepted: a cookies.txt
 * export, a JSON export (Cookie-Editor, EditThisCookie) and a copied `Cookie:` header. Only youtube.com cookies are
 * kept, and a paste without a YouTube sign-in is refused. Stored sealed (Electron safeStorage = Windows DPAPI, tied to
 * this Windows account) in the app's profile, so it survives restarts and updates; decrypted only into a private file
 * for one yt-dlp run, deleted afterwards. When YouTube refreshes a cookie during a run, the refreshed sign-in is kept.
 * The page may learn whether a sign-in is saved, never a cookie. Mirrors android YtCookieText.kt / YtCookieStore.kt.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_INPUT = 1_000_000;
const HEADER = '# Netscape HTTP Cookie File';
const AUTH = new Set(['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID']);
const NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/;
const SESSION_LIFE_S = 400 * 86400;
const YOUTUBE_HOSTS = new Set(['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

const youtube = (domain) => {
  const d = String(domain).replace(/^\./, '').toLowerCase();
  return d === 'youtube.com' || d.endsWith('.youtube.com');
};

/** A cookies.txt line's seven fields: tabs, or a copy whose tabs became spaces (no field holds a space). */
function netscapeFields(line) {
  const tabs = line.split('\t');
  if (tabs.length === 7) return tabs;
  const words = line.trim().split(/\s+/);
  return words.length === 7 && Number.isFinite(Number(words[4])) && words[0].includes('.') ? words : null;
}

function fromNetscape(raw) {
  const out = [];
  for (let line of raw.split('\n')) {
    line = line.replace(/\r$/, '');
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice('#HttpOnly_'.length); }
    if (!line.trim() || line.startsWith('#')) continue;
    const f = netscapeFields(line);
    if (!f) return null;
    const expires = Number(f[4].trim());
    if (!Number.isFinite(expires)) return null;
    out.push({ domain: f[0].trim(), path: f[2].trim() || '/', secure: f[3].trim().toUpperCase() === 'TRUE', expires: Math.max(0, Math.trunc(expires)), name: f[5].trim(), value: f[6], httpOnly });
  }
  return out;
}

function fromJson(raw) {
  try {
    const parsed = JSON.parse(raw);
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : null;
    if (!arr) return null;
    return arr.map((o) => {
      if (!o || typeof o.domain !== 'string' || typeof o.name !== 'string' || typeof o.value !== 'string') throw new Error('bad');
      // Cookie-Editor / EditThisCookie: expirationDate; Puppeteer / Playwright: expires (-1 = session); Selenium: expiry.
      const at = [o.expirationDate, o.expires, o.expiry].find((v) => typeof v === 'number') ?? 0;
      const session = o.session === true || at <= 0;
      return { domain: o.domain.trim(), path: typeof o.path === 'string' && o.path ? o.path : '/', secure: o.secure === true, expires: session ? 0 : Math.trunc(at), name: o.name.trim(), value: o.value, httpOnly: o.httpOnly === true };
    });
  } catch { return null; }
}

function fromHeader(raw, nowMs) {
  const body = raw.replace(/^cookie:/i, '').trim();
  if (body.includes('\n')) return null;
  const expires = Math.trunc(nowMs / 1000) + SESSION_LIFE_S;
  const out = [];
  for (const pair of body.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = pair.indexOf('=');
    if (eq <= 0) return null;
    out.push({ domain: '.youtube.com', path: '/', secure: true, expires, name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), httpOnly: false });
  }
  return out;
}

/** The pasted text as a cookies.txt to store: `{ ok: true, text, count, authExpiresAt }` or `{ ok: false, error }`. */
function parseCookies(input, nowMs = Date.now()) {
  if (typeof input !== 'string') return { ok: false, error: 'Paste your YouTube cookies first.' };
  if (input.length > MAX_INPUT) return { ok: false, error: 'That is too much text for YouTube cookies. Export only youtube.com.' };
  const raw = input.trim().replace(/^\uFEFF/, '');
  if (!raw) return { ok: false, error: 'Paste your YouTube cookies first.' };
  const all = raw.startsWith('[') || raw.startsWith('{') ? fromJson(raw)
    : raw.startsWith('#') || raw.split('\n').some((l) => netscapeFields(l.replace(/\r$/, ''))) ? fromNetscape(raw)
    : raw.includes('=') ? fromHeader(raw, nowMs) : null;
  if (!all) return { ok: false, error: 'These are not cookies jPlay can read. Paste a cookies.txt export, a JSON cookie export or a Cookie header.' };
  if (all.some((c) => /[\t\r\n]/.test(c.value) || !NAME.test(c.name))) return { ok: false, error: 'A cookie in that paste is malformed. Export the cookies again.' };
  const nowS = Math.trunc(nowMs / 1000);
  const seen = new Set();
  const kept = [];
  for (const c of all) {
    if (!youtube(c.domain) || c.value.length > 8192) continue;
    const id = `${c.domain}\t${c.path}\t${c.name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    kept.push(c.expires === 0 ? { ...c, expires: nowS + SESSION_LIFE_S } : c);
  }
  if (!kept.length) return { ok: false, error: 'No YouTube cookies were found. Export them while youtube.com is open.' };
  const auth = kept.filter((c) => AUTH.has(c.name));
  if (!auth.length) return { ok: false, error: 'These cookies are not signed in to YouTube. Sign in at youtube.com, then export them again.' };
  const live = auth.filter((c) => c.expires === 0 || c.expires > nowS);
  if (!live.length) return { ok: false, error: 'These YouTube cookies have expired. Sign in at youtube.com, then export them again.' };
  let text = `${HEADER}\n`;
  for (const c of kept) {
    text += `${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}\t${c.domain.startsWith('.') ? 'TRUE' : 'FALSE'}\t${c.path}\t${c.secure ? 'TRUE' : 'FALSE'}\t${c.expires}\t${c.name}\t${c.value}\n`;
  }
  const expiries = live.map((c) => c.expires).filter((e) => e > 0);
  return { ok: true, text, count: kept.length, authExpiresAt: expiries.length ? Math.min(...expiries) * 1000 : null };
}

/** True for the links the sign-in is for; other sources never get YouTube's cookies. */
function forUrl(url) {
  try { return YOUTUBE_HOSTS.has(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

/**
 * The saved sign-in. `seal` encrypts/decrypts strings (safeStorage in the app, a stand-in in tests).
 * `status()` never returns a cookie; `openFor(url)` gives one run's private file, which `close(run, keep)` deletes.
 */
function createCookieStore({ dir, seal, now = Date.now }) {
  const file = path.join(dir, 'yt-cookies.bin');
  const runs = path.join(dir, 'ytc-run');
  let version = 0;

  function read() {
    if (!fs.existsSync(file)) return null;
    try { return seal.decrypt(fs.readFileSync(file)); } catch { return null; }
  }
  function write(text) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, seal.encrypt(text), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function status() {
    const text = read();
    if (text == null) {
      return fs.existsSync(file)
        ? { saved: false, count: 0, saved_at: null, expires_at: null, problem: 'The saved YouTube sign-in could not be read on this PC. Paste your cookies again.' }
        : { saved: false, count: 0, saved_at: null, expires_at: null, problem: null };
    }
    const p = parseCookies(text, now());
    if (!p.ok) return { saved: false, count: 0, saved_at: null, expires_at: null, problem: 'The saved YouTube sign-in has expired. Paste fresh cookies.' };
    return { saved: true, count: p.count, saved_at: fs.statSync(file).mtimeMs, expires_at: p.authExpiresAt, problem: null };
  }
  function save(input) {
    const p = parseCookies(input, now());
    if (!p.ok) return { error: p.error };
    write(p.text);
    version++;
    return status();
  }
  function clear() {
    try { fs.rmSync(file, { force: true }); } catch { /* already gone */ }
    version++;
    try { for (const f of fs.readdirSync(runs)) fs.rmSync(path.join(runs, f), { force: true }); } catch { /* none */ }
    return status();
  }
  function openFor(url) {
    if (!forUrl(url) || !fs.existsSync(file)) return null;
    const text = read();
    if (text == null) return null;
    fs.mkdirSync(runs, { recursive: true });
    const p = path.join(runs, `${crypto.randomUUID()}.txt`);
    try { fs.writeFileSync(p, text, { mode: 0o600 }); } catch { return null; }
    return { path: p, before: text, seen: version, closed: false, dir };
  }
  function close(run, keep) {
    if (!run || run.closed || run.dir !== dir) return;
    run.closed = true;
    try {
      if (!keep) return;
      const after = fs.readFileSync(run.path, 'utf8');
      if (after === run.before || version !== run.seen) return;
      const p = parseCookies(after, now());
      if (p.ok && p.text !== read()) write(p.text);
    } catch { /* the run's file is optional */ } finally {
      try { fs.rmSync(run.path, { force: true }); } catch { /* best effort */ }
    }
  }
  return { status, save, clear, openFor, close };
}

/**
 * One account-keyed store over createCookieStore. The old single file remains
 * the legacy account. Every other opaque id gets its own sealed file under
 * youtube-sign-in/yt-accounts; removing one account never touches another.
 */
function createCookieAccounts({ dir, seal, now = Date.now }) {
  const ID = /^[A-Za-z0-9_-]{8,64}$/;
  const legacy = createCookieStore({ dir, seal, now });
  const none = createCookieStore({ dir: path.join(dir, 'yt-accounts', '__none__'), seal, now });
  const stores = new Map();
  const activeFile = path.join(dir, 'yt-active-account.json');
  let active = null;
  let explicitNone = false;
  try {
    const stored = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
    if (typeof stored.active === 'string' && ID.test(stored.active)) active = stored.active;
    else if (stored.active === null && stored.legacy === false) explicitNone = true;
  } catch { /* first use or unreadable marker: legacy stays selected */ }
  function remember(id, none = false) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(activeFile, JSON.stringify({ active: id, legacy: !none }));
  }
  function storeFor(id) {
    if (!id) return legacy;
    if (!ID.test(id)) throw new Error('Unknown YouTube account.');
    if (!stores.has(id)) {
      const accountDir = path.join(dir, 'yt-accounts', id);
      fs.mkdirSync(accountDir, { recursive: true, mode: 0o700 });
      stores.set(id, createCookieStore({ dir: accountDir, seal, now }));
    }
    return stores.get(id);
  }
  function current(id) { return id ? storeFor(id) : active ? storeFor(active) : explicitNone ? none : legacy; }
  function status(accountId) { return current(accountId).status(); }
  function save(text, accountId) { return current(accountId).save(text); }
  function clear(accountId) {
    const result = current(accountId).clear();
    if (accountId && active === accountId && !result.saved) {
      // Removing the selected account leaves no silent fallback to a different credential.
      active = null;
      explicitNone = true;
      try { remember(null, true); } catch { /* marker is only a convenience */ }
    }
    return result;
  }
  function openFor(url, accountId) { return current(accountId).openFor(url); }
  function close(run, keep) {
    // Runs created by current() always belong to a createCookieStore child.
    for (const store of [legacy, ...stores.values()]) store.close(run, keep);
  }
  function setActive(accountId) {
    if (accountId === null || accountId === undefined || accountId === '') {
      active = null;
      explicitNone = false;
      remember(null, false);
      return { active };
    }
    if (typeof accountId !== 'string' || !ID.test(accountId)) throw new Error('Unknown YouTube account.');
    active = accountId;
    explicitNone = false;
    remember(active);
    return { active };
  }
  function statuses() {
    const accounts = {};
    const legacyStatus = legacy.status();
    if (legacyStatus.saved || legacyStatus.problem) accounts.legacy = legacyStatus;
    for (const id of stores.keys()) accounts[id] = stores.get(id).status();
    try {
      for (const id of fs.readdirSync(path.join(dir, 'yt-accounts'))) {
        if (!ID.test(id) || accounts[id]) continue;
        accounts[id] = storeFor(id).status();
      }
    } catch { /* no per-account directory yet */ }
    return { active, accounts };
  }
  return { status, save, clear, openFor, close, setActive, statuses, active: () => active, forAccount: (id) => id ? storeFor(id) : active ? storeFor(active) : explicitNone ? none : legacy };
}

/**
 * YT-COOKIES-TEST-001: Settings' "Test sign-in". yt-dlp, with the saved cookies and the default clients playback uses,
 * is asked for an age-restricted video; what it says becomes one verdict. Mirrors android YtCookieCheck.kt. Measured
 * 2026-12-05 with the owner's export: "The provided YouTube account cookies are no longer valid. They have likely been
 * rotated in the browser" then an age refusal, the commonest failure, so it gets its own advice.
 */
const TEST_VIDEOS = ['https://www.youtube.com/watch?v=Tq92D6wQ1mg', 'https://www.youtube.com/watch?v=HtVdAasjOgU'];
const TEST_MESSAGES = {
  works: 'Works. YouTube accepted your sign-in and opened an age-restricted test video.',
  none: 'No YouTube sign-in is saved. Paste your cookies first.',
  rotated: 'YouTube has signed this sign-in out. Press Sign in again. (Pasted cookies: export them from a private (incognito) window and close that window straight away; a browser that keeps using them makes YouTube sign them out.)',
  age_unverified: 'You are signed in, but YouTube still refuses age-restricted videos for this account. Confirm your age on youtube.com (open any age-restricted video there), then test again.',
  bot: 'YouTube asked to confirm this is not a bot. Wait a while and test again, or paste fresh cookies.',
  gone: 'The test video is no longer on YouTube, so the sign-in could not be tested.',
  network: 'Could not reach YouTube. Check the connection and test again.',
  setup: 'jPlay is still setting up its YouTube tools. Test again in a minute.',
  no_audio: 'YouTube accepted your sign-in, but jPlay could not get the audio yet. Its YouTube tools may be updating; test again in a few minutes.',
  other: 'YouTube did not accept the sign-in.',
};

function classifyTest(ok, output) {
  const o = String(output).toLowerCase();
  if (ok && !o.includes('error:')) return 'works';
  if (o.includes('no longer valid') || o.includes('have likely been rotated')) return 'rotated';
  if (o.includes('not a bot')) return 'bot';
  if (o.includes('confirm your age') || o.includes('age-restricted') || o.includes('inappropriate for some users')) return 'age_unverified';
  if (o.includes('video unavailable') || o.includes('private video') || o.includes('has been removed')) return 'gone';
  if (o.includes('requested format is not available') || o.includes('only images are available')) return 'no_audio';
  if (/unable to download|getaddrinfo|timed out|failed to resolve|network is unreachable|connection refused|no address associated/.test(o)) return 'network';
  return 'other';
}

/** `{ ok, verdict, message }`; an unexplained refusal adds yt-dlp's own last error line (it names no cookie). */
function testResult(ok, output) {
  const verdict = classifyTest(ok, output);
  let message = TEST_MESSAGES[verdict];
  if (verdict === 'other') {
    const line = String(output).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('ERROR:')).pop();
    if (line) message += ` YouTube said: ${line.slice(6).trim().slice(0, 200)}`;
  }
  return { ok: verdict === 'works', verdict, message };
}

const testArgs = (cookiesPath, url, js) => ['--ignore-config', '--no-colors', '--no-cache-dir', '--no-playlist', '--skip-download', '--print', 'id', '--cookies', cookiesPath, ...(js ? ['--js-runtimes', js] : []), '--', url];

/**
 * Runs the test with `store`. `exec(args)` runs yt-dlp and resolves `{ code, output }` (stdout + stderr).
 * A working run keeps any cookies YouTube refreshed, as playback does.
 */
async function testSignIn(store, exec, now = Date.now, js = null) {
  const at = now();
  if (!store?.status().saved) return { ...testResult(false, ''), verdict: 'none', ok: false, message: TEST_MESSAGES.none, tested_at: at };
  let last = null;
  for (const url of TEST_VIDEOS) {
    const run = store.openFor(url);
    if (!run) return { ok: false, verdict: 'none', message: 'The saved YouTube sign-in could not be read. Paste your cookies again.', tested_at: at };
    let r;
    try {
      const { code, output } = await exec(testArgs(run.path, url, js));
      r = testResult(code === 0, output);
    } catch (e) {
      r = testResult(false, e?.message || String(e));
    }
    store.close(run, r.ok);
    last = r;
    if (r.verdict !== 'gone') break;
  }
  return { ...last, tested_at: at };
}

/**
 * Inserts `--cookies <file>` (and, YT-COOKIES-RUNTIME-001, `--js-runtimes <js>`: signed in, YouTube's stream links
 * need a JavaScript challenge solved) before the `--` that ends yt-dlp's options (the URL always follows it).
 */
function withCookies(args, cookiesPath, js = null, cacheDir = null) {
  if (!cookiesPath) return args;
  const at = args.indexOf('--');
  const a = [...args];
  a.splice(at < 0 ? a.length : at, 0, '--cookies', cookiesPath, ...(js ? ['--js-runtimes', js] : []));
  // YT-SIGNIN-FAST-001: a signed-in run keeps yt-dlp's cache of solved player challenges (measured 5.2 s -> 4.3 s a song).
  const nc = a.indexOf('--no-cache-dir');
  if (cacheDir && nc >= 0) a.splice(nc, 1, '--cache-dir', cacheDir);
  return a;
}

module.exports = { parseCookies, createCookieStore, createCookieAccounts, forUrl, withCookies, classifyTest, testResult, testArgs, testSignIn, TEST_VIDEOS, MAX_INPUT };

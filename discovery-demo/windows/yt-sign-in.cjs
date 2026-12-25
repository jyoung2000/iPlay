'use strict';
/**
 * YT-SIGNIN-001 (owner, 2026-12-05: "getting cookies is a bit too complex to reliably recommend"; chose an in-app
 * "Sign in to YouTube" on Windows and Android, keeping the cookie paste as an advanced option).
 *
 * A separate window with its own private storage (never the app's) shows YouTube's normal Google sign-in. Once
 * youtube.com holds a signed-in session, its youtube.com cookies are read once, stored sealed exactly like a pasted
 * export (yt-cookies.cjs), and the window's storage is wiped, so nothing but jPlay's own runs ever uses that session.
 * (Measured 2026-12-05: an export from a browser the owner kept using was signed out by YouTube within the hour.)
 * The window loads no jPlay code, has no preload, runs sandboxed and only navigates Google and YouTube sign-in pages.
 */
const { parseCookies } = require('./yt-cookies.cjs');

const PARTITION = 'persist:youtube-sign-in';
const START = 'https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue=' +
  encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=https%3A%2F%2Fwww.youtube.com%2F');
const AUTH = new Set(['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID']);

/** Pages the sign-in may show: Google's account pages (any country domain), YouTube, and their static hosts. */
function allowedPage(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return /(^|\.)youtube\.com$/.test(h) || /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h) || /(^|\.)(gstatic|googleusercontent|googleapis)\.com$/.test(h);
  } catch { return false; }
}

/** Electron cookie objects -> the cookies.txt jPlay stores (youtube.com only, via the paste parser). */
function fromSession(cookies, nowMs = Date.now()) {
  const list = cookies.map((c) => ({
    domain: c.domain, name: c.name, value: c.value, path: c.path || '/', secure: c.secure === true, httpOnly: c.httpOnly === true,
    session: c.session === true || typeof c.expirationDate !== 'number', ...(typeof c.expirationDate === 'number' ? { expirationDate: c.expirationDate } : {}),
  }));
  return parseCookies(JSON.stringify(list), nowMs);
}

/** True once the session's youtube.com cookies include a sign-in cookie. */
const signedIn = (cookies) => cookies.some((c) => AUTH.has(c.name) && /(^|\.)youtube\.com$/.test(String(c.domain).replace(/^\./, '')));

/** A Chrome user agent without Electron's or the app's name. */
function chromeAgent(chrome = process.versions.chrome) {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${String(chrome).split('.')[0]}.0.0.0 Safari/537.36`;
}

/**
 * Measured 2026-12-05: with a Chrome agent Google answered "Couldn't sign you in. This browser or app may not be
 * secure" (it recognises embedded Chromium, e.g. from its client-hint headers). The window therefore presents as
 * desktop Firefox, which sends no client hints, and the Chromium client hints are dropped from every request.
 */
const FIREFOX_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
const withoutClientHints = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !/^sec-ch-/i.test(k)));

/**
 * Opens the sign-in window. Resolves `{ status }` after saving, `{ cancelled: true }` when the listener closes it, or
 * `{ error }`. `store` is the yt-cookies store; `electron` supplies BrowserWindow and session.
 */
function openSignIn({ electron, parent, store, accountId }) {
  const { BrowserWindow, session } = electron;
  const ses = session.fromPartition(PARTITION);
  return new Promise((resolve) => {
    let done = false;
    let w = null;
    const finish = async (out) => {
      if (done) return;
      done = true;
      try { ses.cookies.removeListener('changed', onChanged); } catch { /* gone */ }
      // The sign-in now lives only in jPlay's sealed store; this window's copy is wiped so nothing else uses it.
      try { await ses.clearStorageData(); } catch { /* best effort */ }
      if (w && !w.isDestroyed()) w.destroy();
      resolve(out);
    };
    let timer = null;
    const capture = async () => {
      if (done) return;
      const url = w && !w.isDestroyed() ? w.webContents.getURL() : '';
      let host = '';
      try { host = new URL(url).hostname; } catch { /* none */ }
      if (!/(^|\.)youtube\.com$/.test(host)) return;
      const cookies = await ses.cookies.get({ domain: 'youtube.com' });
      if (!signedIn(cookies)) return;
      const parsed = fromSession(cookies);
      if (!parsed.ok) return finish({ error: parsed.error });
      const status = store.save(parsed.text, accountId);
      if (status.error) return finish({ error: status.error });
      finish({ status });
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => void capture(), 1500); };
    const onChanged = (_e, cookie) => { if (AUTH.has(cookie.name)) soon(); };
    (async () => {
      try {
        await ses.clearStorageData();
        ses.setUserAgent(FIREFOX_AGENT);
        ses.webRequest.onBeforeSendHeaders((details, cb) => cb({ requestHeaders: { ...withoutClientHints(details.requestHeaders), 'User-Agent': FIREFOX_AGENT } }));
        ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
        ses.cookies.on('changed', onChanged);
        w = new BrowserWindow({
          parent, modal: false, width: 520, height: 720, title: 'Sign in to YouTube', autoHideMenuBar: true,
          webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
        });
        w.removeMenu();
        w.webContents.setWindowOpenHandler(({ url }) => {
          if (allowedPage(url)) w.loadURL(url);
          return { action: 'deny' };
        });
        w.webContents.on('will-navigate', (e, url) => { if (!allowedPage(url)) e.preventDefault(); });
        w.webContents.on('will-redirect', (e, url) => { if (!allowedPage(url)) e.preventDefault(); });
        w.webContents.on('did-navigate', soon);
        w.webContents.on('did-navigate-in-page', soon);
        w.on('closed', () => void finish({ cancelled: true }));
        await w.loadURL(START);
      } catch (e) {
        finish({ error: e && e.message ? e.message : String(e) });
      }
    })();
  });
}

/** Removes any sign-in left in the window's storage (the saved copy is cleared by the cookie store). */
async function clearSignInWindow(electron) {
  try { await electron.session.fromPartition(PARTITION).clearStorageData(); } catch { /* none */ }
}

module.exports = { openSignIn, clearSignInWindow, fromSession, signedIn, allowedPage, chromeAgent, withoutClientHints, FIREFOX_AGENT, PARTITION, START };

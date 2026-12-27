'use strict';

// Keep the existing origin for the user's IndexedDB and preferences. Only
// Chromium's copy of each app response is disposable, including a cached 404.
const APP_HOST = 'appassets.androidplatform.net';
const ORIGIN = 'https://' + APP_HOST;
function appProtocol(serve, passthrough) {
  return async req => {
    const url = new URL(req.url);
    if (url.origin !== ORIGIN) return passthrough(req);
    let response;
    try { response = await serve(req, url); }
    catch { response = new Response('App resource unavailable', { status: 500 }); }
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  };
}

// A rejected navigation may never reach the preload. Share one retry marker
// with the renderer so a failed retry cannot start a second recovery cycle.
async function openPage(win, version, stopped, onFailure) {
  const url = new URL('/index.html', ORIGIN);
  url.searchParams.set('build', version);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (stopped() || win.isDestroyed()) return;
    try {
      await win.loadURL(url.href, { extraHeaders: 'Cache-Control: no-cache, no-store\n' });
      return;
    } catch (error) {
      // A superseding navigation or the crash handler owns the next page.
      if (error?.code === 'ERR_ABORTED' || error?.errno === -3 || stopped() ||
          win.isDestroyed() || win.webContents.isCrashed()) return;
      url.searchParams.set('recover', '1');
    }
  }
  onFailure();
}

function watchPage(win) {
  const page = new URL(win.location.href);
  if (page.origin !== ORIGIN || page.pathname !== '/index.html') return;
  const doc = win.document;
  const mounted = () => !!doc.querySelector('#root > .app #main');
  let failed = false;
  function recover() {
    if (failed) return;
    failed = true;
    const show = () => {
      // An optional view may fail while a song plays. Keep the current
      // session intact and let the user choose when to reopen it.
      if (!page.searchParams.has('recover') && !mounted() &&
          !Array.from(doc.querySelectorAll('audio,video')).some(a => !a.paused && !a.ended)) {
        page.searchParams.set('recover', '1');
        win.location.replace(page.href);
        return;
      }
      const link = doc.createElement('a');
      link.href = page.href;
      link.textContent = 'jPlay could not load part of the app. Reload jPlay';
      link.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#202329;color:white;font:15px system-ui;padding:12px 18px;border-radius:14px';
      doc.body.append(link);
    };
    if (doc.body) show();
    else doc.addEventListener('DOMContentLoaded', show, { once: true });
  }
  win.addEventListener('error', event => {
    const el = event.target;
    if (el?.tagName !== 'SCRIPT' && !(el?.tagName === 'LINK' && el.rel === 'stylesheet')) return;
    const url = new URL(el.src || el.href, page);
    if (url.origin === ORIGIN && url.pathname.startsWith('/assets/')) recover();
  }, true);
  win.addEventListener('vite:preloadError', recover);
  // An invalid module or an empty error document might not emit an error.
  win.setTimeout(() => { if (!mounted()) recover(); }, 45000);
}

module.exports = { APP_HOST, appProtocol, openPage, watchPage };

// No credentials or track metadata cross the bridge. Resume at most once,
// only after an unexpected renderer loss and a matching local checkpoint.
function playbackRecovery(now = Date.now) {
  let active, pending, lastResume = -Infinity;
  const failures = [];
  return {
    update(playing, key, scope) {
      active = playing && typeof key === 'string' && key.length > 0 && key.length <= 1024 && scope != null
        ? {key,scope} : null;
    },
    lost() {
      const at = now();
      while (failures.length && failures[0] <= at-60000) failures.shift();
      pending = active && at-lastResume>=60000 ? {...active, until:at+30000} : null;
      active = null;
      if (failures.length >= 3) return null;
      const delay = 250 * 2 ** failures.length;
      failures.push(at);
      return delay;
    },
    take(key, scope) {
      const snapshot = pending;
      pending = null;
      if (!snapshot || now()>=snapshot.until || snapshot.key!==key || snapshot.scope!==scope) return false;
      lastResume = now();
      return true;
    },
  };
}
module.exports.playbackRecovery = playbackRecovery;

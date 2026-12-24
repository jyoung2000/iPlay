'use strict';
// Optional offline smoke: run with Electron and a disposable --user-data-dir.
// This opens only a hidden test window and serves fixtures from memory.
const { app, BrowserWindow, protocol, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const { appProtocol, openPage } = require('./app-page.cjs');
if (!app.commandLine.hasSwitch('user-data-dir')) throw Error('Supply an isolated profile');
app.commandLine.appendSwitch('disable-background-networking');
app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: 'https', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run() {
  await app.whenReady();
  const seen = [];
  let alwaysMissing = false;
  const html = '<!doctype html><script type="module" src="/assets/boot.js"></script><div id="root"></div>';
  const code = 'document.getElementById("root").innerHTML=\'<div class="app"><main id="main">loaded</main></div>\'';
  session.defaultSession.protocol.handle('https', appProtocol(async (_req, url) => {
    if (url.pathname === '/index.html') {
      seen.push(url.search);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    }
    if (url.pathname === '/assets/boot.js' && seen.length > 1 && !alwaysMissing)
      return new Response(code, { headers: { 'content-type': 'text/javascript' } });
    return new Response('missing', { status: 404 });
  }, () => new Response('offline', { status: 403 })));
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false,
  } });
  async function waitFor(predicate) {
    for (let i = 0; i < 100; i++) {
      await delay(50);
      if (await win.webContents.executeJavaScript(predicate).catch(() => false)) return;
    }
    throw Error('Timed out waiting for ' + predicate + ' after ' + seen);
  }
  const boot = version => openPage(win, version, () => false, () => assert.fail('navigation failed'));
  await boot('1');
  await waitFor("!!document.querySelector('#main')");
  assert.deepEqual(seen, ['?build=1', '?build=1&recover=1']);
  await win.webContents.executeJavaScript("localStorage.setItem('fixture','kept')");
  alwaysMissing = true;
  await boot('2');
  await waitFor("!!document.querySelector('body > a')");
  await delay(300);
  assert.deepEqual(seen.slice(2), ['?build=2', '?build=2&recover=1']);
  assert.equal(await win.webContents.executeJavaScript("localStorage.getItem('fixture')"), 'kept');
  win.destroy();
}
run().then(() => { console.log('Electron recovery, bounded failure and profile retention passed'); app.exit(0); },
  error => { console.error(error); app.exit(1); });

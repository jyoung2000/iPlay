'use strict';
// Gives the page the same AirwaveNative contract the Android WebView has, so the engine runs
// unchanged: request(id, json) -> window.__awHttp, downloads(id, json) -> window.__awDl.
// Nothing else is exposed.
const { contextBridge, ipcRenderer, webFrame } = require('electron');
if (process.isMainFrame) require('./app-page.cjs').watchPage(window);

const reply = (fn, id, out) => void webFrame.executeJavaScript(`window.${fn}(${id}, ${JSON.stringify(JSON.stringify(out))})`);

contextBridge.exposeInMainWorld('AirwaveNative', {
  localRanges: true,
  jobEvents: true,
  desktopHub: true,
  libraryScope: () => ipcRenderer.sendSync('aw:library-scope'),
  exportAudioAvailable: () => true,
  updateInfo: () => ipcRenderer.sendSync('aw:update-info'),
  version: () => ipcRenderer.sendSync('aw:version'),
  request: (id, json) => {
    const n = Number(id);
    if (!Number.isInteger(n) || typeof json !== 'string') return;
    ipcRenderer.invoke('aw:http', json, n).then((out) => reply('__awHttp', n, out));
  },
  sendToCodex: (env, events) => ipcRenderer.invoke('aw:codex', env, events),
  cancelRequest: id => { if (Number.isInteger(id)) ipcRenderer.send('aw:http-cancel', id); },
  playback: (playing, key) => {
    if (typeof playing === 'boolean') ipcRenderer.send('aw:playback', playing, key);
  },
  resumeAfterCrash: key => ipcRenderer.sendSync('aw:resume-after-crash', key),
  downloads: (id, json) => {
    const n = Number(id);
    if (!Number.isInteger(n) || typeof json !== 'string') return;
    ipcRenderer.invoke('aw:dl', json).then((out) => reply('__awDl', n, out));
  },
  // FAST-PLAY-002: name this song's source file before the listener clicks it, so the click does
  // not wait for yt-dlp. Fire and forget: the answer lands in the shell's stream cache.
  warmStream: (url) => {
    if (typeof url === 'string' && url.length <= 2048) ipcRenderer.send('aw:warm', url);
  },
  // FOLDER-IMPORT-001: the user's own music folders, imported as saved playlists (Windows only).
  folders: (id, json) => {
    const n = Number(id);
    if (!Number.isInteger(n) || typeof json !== 'string') return;
    ipcRenderer.invoke('aw:folders', json).then((out) => reply('__awFolders', n, out));
  },
});

ipcRenderer.on('aw:dl-event', (_, event) => {
  const json = JSON.stringify(JSON.stringify(event));
  void webFrame.executeJavaScript('window.__awDlEvent && window.__awDlEvent(' + json + ')').catch(() => {});
});

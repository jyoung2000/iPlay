/**
 * Packaging for the Windows jPlay app (appId unchanged so it updates earlier installs in place). One portable exe (no install, nothing left behind)
 * and an NSIS installer. The web app, the engine and the audio model are inside; the user needs no
 * Node, Python or uv. Signed when a codesign.properties (pfxFile, pfxPassword) exists in AIRWAVE_SIGNING_DIR or
 * ~/airwave-signing, kept outside the repo; unsigned otherwise. A self-signed certificate does not clear
 * Windows SmartScreen: it identifies the publisher once the user trusts airwave-discovery-codesign.cer.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function signingProps() {
  const dir = process.env.AIRWAVE_SIGNING_DIR || path.join(os.homedir(), 'airwave-signing');
  const file = path.join(dir, 'codesign.properties');
  if (!fs.existsSync(file)) return null;
  const props = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) props[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return props.pfxFile && props.pfxPassword ? props : null;
}
const sign = signingProps();

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.nowplaying.discovery',
  productName: 'jPlay',
  directories: { output: 'release', app: __dirname },
  electronVersion: '44.1.1',
  files: ['main.cjs', 'desktop-hub.cjs', 'local-audio.cjs', 'preload.cjs', 'app-page.cjs', 'bridge.cjs', 'codex.cjs', 'metered.cjs', 'hosts.cjs', 'downloads.cjs', 'audio-export.cjs', 'zip-archive.cjs', 'streams.cjs', 'jplay-fallback.cjs', 'hls.cjs', 'sc-hls.cjs', 'radio.cjs', 'folder-import.cjs', 'folder-worker.cjs', 'brand-folders.cjs', 'yt-cookies.cjs', 'ytdlp-tools.cjs', 'yt-sign-in.cjs', 'package.json', '../launcher/jplay.ico'],
  asar: true,
  asarUnpack: ['folder-worker.cjs', 'folder-import.cjs'],
  extraResources: [
    { from: '../web/dist', to: 'web', filter: ['**/*'] },
    { from: '../.data/models', to: 'models', filter: ['model_epoch_36.onnx', 'model_epoch_36.onnx.data'] },
    // VOICE-SEARCH-001: speech to text for the search bar's mic (Whisper tiny.en, Apache-2.0).
    { from: '../.data/models/whisper-tiny.en', to: 'models/whisper-tiny.en', filter: ['encoder_model_quantized.onnx', 'decoder_model_quantized.onnx', 'vocab.json', 'generation_config.json'] },
    { from: '../docs/LICENSES.md', to: 'web/licenses/LICENSES.md' },
    // The window icon: main.cjs reads it from resources/launcher when packaged.
    { from: '../launcher/jplay.ico', to: 'launcher/jplay.ico' },
    // The downloaders, run as separate programs by downloads.cjs: yt-dlp, spotDL and ffmpeg.
    { from: '../.data/tools', to: 'tools', filter: ['yt-dlp.exe', 'spotdl.exe', 'ffmpeg.exe'] },
  ],
  npmRebuild: false,
  electronLanguages: ['en-US'],
  win: {
    icon: '../launcher/jplay.ico',
    ...(sign ? { signtoolOptions: { certificateFile: sign.pfxFile, certificatePassword: sign.pfxPassword, signingHashAlgorithms: ['sha256'] } } : {}),
    target: [{ target: 'portable', arch: ['x64'] }, { target: 'nsis', arch: ['x64'] }],
    // The portable exe and the installer must not share a file name: building both into one folder
    // made the installer overwrite the portable build, and the user downloaded whichever ran last.
    artifactName: 'jPlay-${version}-${arch}-portable.${ext}',
  },
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: 'jPlay-${version}-${arch}-setup.${ext}' },
};

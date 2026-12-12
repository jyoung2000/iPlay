'use strict';
/**
 * YT-COOKIES-RUNTIME-001 (measured 2026-12-05 with the owner's fresh JSON export): YouTube accepted the sign-in and
 * passed the age gate, yet yt-dlp 2026.10.26 got only storyboard images. Signed in, YouTube serves clients whose
 * stream links sit behind a JavaScript challenge; that build's solver crashed on the current player
 * ("a.addOnDisposeCallback is not a function") and the app gave yt-dlp no JavaScript runtime at all. yt-dlp
 * 2026.11.23 with a runtime returned opus audio and downloaded the full age-restricted song. So:
 *  - yt-dlp is kept current: the bundled copy is placed in the profile once and updated there with `-U`, because
 *    YouTube breaks old builds every few weeks and the packaged copy cannot change (the portable app is read-only);
 *  - a signed-in run gets jPlay itself as its JavaScript runtime (Electron runs as Node with ELECTRON_RUN_AS_NODE),
 *    so nothing extra is installed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

/** yt-dlp versions are dates ("2026.11.23", nightly "2026.12.04.232701"); compares them as numbers, part by part. */
function newer(a, b) {
  const pa = String(a || '').trim().split('.').map(Number);
  const pb = String(b || '').trim().split('.').map(Number);
  if (pa.some(Number.isNaN) || !pa.length || !String(a || '').trim()) return false;
  if (pb.some(Number.isNaN) || !String(b || '').trim()) return true;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Runs `exe args` and resolves its trimmed stdout ('' on failure or after `timeoutMs`). */
function capture(run, exe, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try { child = run(exe, args, { windowsHide: true }); } catch { resolve(''); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(''); }, timeoutMs);
    child.stdout?.on('data', (d) => { out += d; });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? out.trim() : ''); });
  });
}

/**
 * The yt-dlp every run uses. `path()` is the profile copy once it is in place, else the bundled one. `prepare()`
 * (call once, in the background) puts the bundled copy in the profile when the profile has none or an older one,
 * then asks yt-dlp to update itself; failures leave the working copy alone.
 */
function createYtdlp({ bundled, dir, spawnImpl = spawn, log = () => {} }) {
  const local = path.join(dir, 'yt-dlp.exe');
  let ready = fs.existsSync(local);
  const stamp = path.join(dir, 'last-check');
  let preparing = null;
  async function prepare() {
    if (preparing) return preparing;
    preparing = (async () => {
      try {
        const age = Date.now() - (fs.statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0);
        if (ready && age >= 0 && age < 86_400_000) return '';
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(stamp, '');
        const [have, ship] = await Promise.all([ready ? capture(spawnImpl, local, ['--version'], 30_000) : '', capture(spawnImpl, bundled, ['--version'], 30_000)]);
        if (!have || newer(ship, have)) {
          fs.mkdirSync(dir, { recursive: true });
          const tmp = `${local}.copy`;
          await fs.promises.copyFile(bundled, tmp);
          fs.renameSync(tmp, local);
          ready = true;
          log(`yt-dlp ${ship || '?'} placed in the profile`);
        }
        const before = await capture(spawnImpl, local, ['--version'], 30_000);
        await capture(spawnImpl, local, ['-U'], 180_000);
        const after = await capture(spawnImpl, local, ['--version'], 30_000);
        if (!after) { ready = false; log('the updated yt-dlp does not start; using the bundled copy'); }
        else if (after !== before) log(`yt-dlp updated ${before} -> ${after}`);
        return after || before;
      } catch (e) {
        log(`yt-dlp update skipped: ${e.message}`);
        return '';
      }
    })();
    return preparing;
  }
  return { path: () => (ready && fs.existsSync(local) ? local : bundled), prepare };
}

/** The JavaScript runtime a signed-in run gets: this app as Node (`node:<exe>`), and the env that makes it Node. */
function jsRuntime(execPath = process.execPath) {
  return { arg: `node:${execPath}`, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

module.exports = { createYtdlp, newer, jsRuntime };

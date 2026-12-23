import { useEffect, useRef, useState } from 'react';

type Installed = { version: string; code: number; kind: 'arm64' | 'universal' | 'setup' | 'portable' };
type Update = { name: string; version: string; code: number; tag: string; size: number; digest: string; url: string };
type Status = { state: 'idle' | 'downloading' | 'ready' | 'error'; version?: string; percent?: number; message?: string };
type Updater = {
  updateInfo(): string;
  downloadUpdate?(data: string): boolean;
  updateState?(): string;
  installUpdate?(): void;
};
const repo = 'jyoung2000/iPlay';
const isWindows = (app: Installed) => app.kind === 'setup' || app.kind === 'portable';
function compare(a: string, b: string) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

// The most recent release may be an APK-only prerelease. Match the installed format
// first, then use Android's monotonically increasing version code or the desktop version.
export function findUpdate(releases: unknown, current: Installed): Update | null {
  if (!Array.isArray(releases)) throw new Error('Unexpected release list');
  let best: Update | null = null;
  for (const release of releases) {
    const tag = release?.tag_name;
    if (release?.draft || typeof tag !== 'string' || !Array.isArray(release.assets)) continue;
    const version = /^v(\d+\.\d+\.\d+)(?:-rc\.\d+)?$/.exec(tag)?.[1];
    if (!version) continue;
    for (const asset of release.assets) {
      const name = asset?.name;
      if (typeof name !== 'string' || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) ||
          asset.size <= 0 || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) continue;
      const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name;
      if (asset.browser_download_url !== url) continue;
      let code = 0;
      if (isWindows(current)) {
        if (name !== 'jPlay-' + version + '-x64-' + current.kind + '.exe' ||
            compare(version, best?.version ?? current.version) <= 0) continue;
      } else {
        const apk = /^jplay-(\d+\.\d+\.\d+)-vc(\d+)-(arm64|universal)\.apk$/.exec(name);
        if (!apk || apk[1] !== version || (apk[3] !== 'universal' && current.kind !== apk[3])) continue;
        code = Number(apk[2]);
        if (!Number.isSafeInteger(code) || code <= current.code ||
            (best && (code < best.code || (code === best.code && apk[3] !== 'arm64')))) continue;
      }
      best = { name, version, code, tag, size: asset.size, digest: asset.digest, url };
    }
  }
  return best;
}

function readStatus(api?: Updater): Status {
  return api?.updateState ? JSON.parse(api.updateState()) : { state: 'idle' };
}

// A cached release list can lag behind a publication. Check GitHub's separate
// latest-release record before reporting no match, using the same asset checks.
async function checkReleases(app: Installed, signal: AbortSignal) {
  const endpoint = 'https://api.github.com/repos/' + repo + '/releases';
  const stamp = Date.now();
  const load = async (suffix: string, timeout: number) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = window.setTimeout(cancel, timeout);
    try {
      const result = await fetch(endpoint + suffix + 'checked=' + stamp,
        { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (!result.ok) throw new Error('Release check failed');
      return await result.json();
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  };
  let listChecked = false;
  try {
    const next = findUpdate(await load('?per_page=100&', 10000), app);
    if (next) return next;
    listChecked = true;
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const latest = await load('/latest?', 6000);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(latest?.tag_name)?.[1];
  if (!version || latest.draft || latest.prerelease || !Array.isArray(latest.assets)) {
    throw new Error('Invalid latest release');
  }
  const next = findUpdate([latest], app);
  if (next) return next;
  if (compare(version, app.version) > 0) {
    return 'GitHub lists ' + version + ', but no verified ' + app.kind +
      ' upgrade is available yet. Try again shortly.';
  }
  return listChecked
    ? 'You’re up to date. Installed ' + app.version + ' · Latest release ' + version + '.'
    : 'Latest release ' + version + '. Could not check prereleases. Try again later.';
}

export function UpdateSettings() {
  const [api] = useState(() => (window as unknown as { AirwaveNative?: Updater }).AirwaveNative);
  const [app] = useState<Installed | null>(() => api?.updateInfo ? JSON.parse(api.updateInfo()) : null);
  const [status, setStatus] = useState(() => readStatus(api));
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState<Update | null>(null);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (status.state !== 'downloading') return;
    const timer = window.setInterval(() => setStatus(readStatus(api)), 650);
    return () => window.clearInterval(timer);
  }, [api, status.state]);
  if (!api || !app) return null;

  const check = async () => {
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setMessage('');
    setUpdate(null);
    setStatus({ state: 'idle' });
    try {
      const result = await checkReleases(app, controller.signal);
      if (typeof result === 'string') setMessage(result);
      else {
        setUpdate(result);
        setMessage(result.tag + ' available (' + Math.ceil(result.size / 1048576) + ' MB)');
      }
    } catch {
      setMessage('Could not check GitHub. Check your connection and try again later.');
    } finally {
      setChecking(false);
    }
  };
  const download = () => {
    setMessage('');
    if (api.downloadUpdate?.(JSON.stringify(update))) setStatus(readStatus(api));
    else setMessage('Unable to start this download. Check for updates again.');
  };
  const busy = status.state === 'downloading';
  const ready = status.state === 'ready';
  return (
    <section className="discovery-settings" aria-labelledby="updates-h">
      <div className="discovery-settings__heading">
        <h3 id="updates-h">App updates</h3>
        <span className="note">Installed {app.version}</span>
      </div>
      <p className="note" role="status">{status.message || message ||
        (busy ? 'Downloading ' + status.version + ' (' + status.percent + '%). Discovery and music downloads are paused.' :
          ready ? 'Verified ' + status.version + '. Android will ask you to confirm installation.' :
          'Check GitHub for new releases, including prereleases.')}</p>
      {ready ? (
        <button className="push" type="button" onClick={() => {
          api.installUpdate?.();
          setStatus(readStatus(api));
        }}>Install update</button>
      ) : busy ? <progress value={status.percent} max={100} aria-label="Download progress" /> : <>
        {update && status.state !== 'error' && (isWindows(app) ? <>
          <a className="push" href={update.url} target="_blank" rel="noreferrer">Download {update.version}</a>
          <p className="note">{app.kind === 'portable' ? 'Close jPlay and replace the portable app with the download.' :
            'Open the downloaded installer to update jPlay.'}</p>
        </> : <button className="push" type="button" onClick={download}>Download {update.version}</button>)}
        <button className="push" type="button" disabled={checking} onClick={() => void check()}>
          {checking ? 'Checking GitHub...' : 'Check for updates'}
        </button>
      </>}
    </section>
  );
}

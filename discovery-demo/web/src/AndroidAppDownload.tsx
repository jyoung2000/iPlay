import { useEffect, useState } from 'react';

const REPO = 'jyoung2000/iPlay';
const RELEASES_PAGE = 'https://github.com/' + REPO + '/releases/latest';

type Asset = { name?: unknown; state?: unknown; size?: unknown; digest?: unknown; browser_download_url?: unknown };
type Release = { tag_name?: unknown; draft?: unknown; assets?: unknown };

export type AndroidDownload = { version: string; code: number; name: string; url: string; size: number };

/**
 * ANDROID-DOCKER-DOWNLOAD-001: the newest uploaded universal APK on GitHub.
 * Universal is the one build that installs on every Android phone. The asset must
 * be the release's own URL and carry GitHub's published SHA-256 digest.
 */
export function latestAndroidApk(releases: unknown): AndroidDownload | null {
  if (!Array.isArray(releases)) return null;
  let best: AndroidDownload | null = null;
  for (const item of releases) {
    const release = item as Release;
    if (!release || typeof release !== 'object' || release.draft) continue;
    const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
    const version = /^v(\d+\.\d+\.\d+)(?:-rc\.\d+)?$/.exec(tag)?.[1];
    if (!version || !Array.isArray(release.assets)) continue;
    for (const entry of release.assets) {
      const asset = entry as Asset;
      if (!asset || typeof asset !== 'object' || asset.state !== 'uploaded' || typeof asset.name !== 'string') continue;
      const match = /^jplay-(\d+\.\d+\.\d+)-vc(\d+)-universal\.apk$/.exec(asset.name);
      if (!match || match[1] !== version) continue;
      const code = Number(match[2]);
      const size = asset.size;
      if (!Number.isSafeInteger(code) || !Number.isSafeInteger(size) || (size as number) <= 0) continue;
      if (typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) continue;
      const url = 'https://github.com/' + REPO + '/releases/download/' + tag + '/' + asset.name;
      if (asset.browser_download_url !== url) continue;
      if (!best || code > best.code) best = { version, code, name: asset.name, url, size: size as number };
    }
  }
  return best;
}

/**
 * Settings → Android app, Docker only. Docker users listen on the web; the phone app
 * is a separate download. Resolve the latest release when the section is opened so the
 * button is one tap straight to the APK, with the GitHub release page as a fallback.
 */
export function AndroidAppDownload() {
  const [apk, setApk] = useState<AndroidDownload | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    // ANDROID-DOCKER-DOWNLOAD-001: the list can sort by a tag's old commit date, so ask for the
    // release GitHub marks latest as well and pick the highest version code from both.
    const stamp = '&checked=' + Date.now();
    const endpoints = [
      'https://api.github.com/repos/' + REPO + '/releases?per_page=30' + stamp,
      'https://api.github.com/repos/' + REPO + '/releases/latest?x=1' + stamp,
    ];
    const ask = (url: string) => fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal })
      .then(result => {
        if (!result.ok) throw new Error('Release check failed');
        return result.json();
      });
    Promise.allSettled(endpoints.map(ask))
      .then(results => {
        if (results.every(r => r.status === 'rejected')) throw new Error('Release check failed');
        const merged: unknown[] = [];
        for (const result of results) {
          if (result.status !== 'fulfilled') continue;
          const value = result.value;
          if (Array.isArray(value)) merged.push(...value);
          else if (value && typeof value === 'object') merged.push(value);
        }
        const found = latestAndroidApk(merged);
        if (found) setApk(found);
        else setFailed(true);
      })
      .catch(error => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => window.clearTimeout(timer));
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, []);
  const megabytes = apk ? Math.ceil(apk.size / 1048576) + ' MB' : '';
  return (
    <section className="discovery-settings" aria-labelledby="android-app-h">
      <div className="discovery-settings__heading">
        <h3 id="android-app-h">Android app</h3>
        {apk && <span className="note">Latest {apk.version}</span>}
      </div>
      {/* A same-tab link to the APK keeps Android's download prompt and install flow. */}
      <a className="push" href={apk?.url ?? RELEASES_PAGE}>Download Android app</a>
      <p className="note" role="status">
        {apk ? `Downloads the latest jPlay Android app (${megabytes}). Your phone will ask you to confirm installation.`
          : failed ? 'Could not check GitHub for the latest version. The button opens the releases page.'
          : 'Checking GitHub for the latest Android app…'}
      </p>
    </section>
  );
}

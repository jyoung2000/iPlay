// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AndroidAppDownload, latestAndroidApk } from './AndroidAppDownload';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const release = (version: string, code: number, kind = 'universal', rc = '') => {
  const tag_name = 'v' + version + rc;
  const name = `jplay-${version}-vc${code}-${kind}.apk`;
  return { tag_name, draft: false, assets: [{
    name, state: 'uploaded', size: 193768340, digest: 'sha256:' + 'a'.repeat(64),
    browser_download_url: 'https://github.com/jyoung2000/iPlay/releases/download/' + tag_name + '/' + name,
  }] };
};

it('picks the newest universal APK and ignores arm64, drafts and bad assets', () => {
  const newest = release('0.20.115', 178);
  const older = release('0.20.114', 177);
  const arm = release('0.20.116', 179, 'arm64');
  const bad = { ...release('0.20.117', 180), assets: [{ ...release('0.20.117', 180).assets[0], digest: null }] };
  expect(latestAndroidApk([older, newest, arm, { ...newest, draft: true }, bad])?.version).toBe('0.20.115');
  expect(latestAndroidApk([older, newest])?.url).toContain('/v0.20.115/jplay-0.20.115-vc178-universal.apk');
  expect(latestAndroidApk([arm])).toBeNull();
  expect(latestAndroidApk(null)).toBeNull();
});

it('shows a one-tap download for the latest Android app and falls back to the releases page', async () => {
  const list = [release('0.20.115', 178)];
  const latest = release('0.20.124', 184);
  const get = vi.fn().mockImplementation(async (url: string) => ({
    ok: true, json: async () => url.includes('/releases/latest') ? latest : list,
  }));
  vi.stubGlobal('fetch', get);
  render(<AndroidAppDownload />);
  const link = screen.getByRole('link', { name: 'Download Android app' });
  await screen.findByText(/Latest 0\.20\.124/);
  expect(link.getAttribute('href')).toBe(latest.assets[0]!.browser_download_url);
  expect(get.mock.calls[0]![0]).toContain('api.github.com/repos/jyoung2000/iPlay/releases');
  expect(get.mock.calls.some(call => String(call[0]).includes('/releases/latest'))).toBe(true);
});

it('keeps the button usable when GitHub cannot be reached', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  render(<AndroidAppDownload />);
  await screen.findByText(/Could not check GitHub/);
  expect(screen.getByRole('link', { name: 'Download Android app' }).getAttribute('href'))
    .toBe('https://github.com/jyoung2000/iPlay/releases/latest');
});

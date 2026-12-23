// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UpdateSettings, findUpdate } from './UpdateSettings';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const release = (version: string, name: string, rc = '') => {
  const tag_name = 'v' + version + rc;
  return { tag_name, draft: false, prerelease: !!rc, assets: [{
    name, state: 'uploaded', size: 140000000, digest: 'sha256:' + 'a'.repeat(64),
    browser_download_url: 'https://github.com/jyoung2000/iPlay/releases/download/' + tag_name + '/' + name,
  }] };
};
const phone = { version: '0.20.99', code: 162, kind: 'arm64' } as const;
const arm = release('0.20.100', 'jplay-0.20.100-vc163-arm64.apk', '-rc.1');
const universal = release('0.20.100', 'jplay-0.20.100-vc163-universal.apk', '-rc.1');
const win = release('0.21.0', 'jPlay-0.21.0-x64-setup.exe');

it('checks latest stable independently if the list is stale or unavailable', async () => {
  const stable = release('0.20.114', 'jplay-0.20.114-vc177-arm64.apk');
  const get = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({ ok: true, json: async () => stable })
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ ok: true, json: async () => stable });
  vi.stubGlobal('fetch', get);
  vi.stubGlobal('AirwaveNative', { updateInfo: () => JSON.stringify(phone) });
  render(<UpdateSettings />);
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await screen.findByRole('button', { name: 'Download 0.20.114' });
    expect(get.mock.calls[2 * i + 1]![0]).toContain('/releases/latest?checked=');
  }
});

it('distinguishes incompatible assets from already being up to date', async () => {
  const get = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => [win] })
    .mockResolvedValueOnce({ ok: true, json: async () => win })
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({ ok: true, json: async () => release(phone.version, 'jplay-0.20.99-vc162-arm64.apk') });
  vi.stubGlobal('fetch', get);
  vi.stubGlobal('AirwaveNative', { updateInfo: () => JSON.stringify(phone) });
  render(<UpdateSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  await screen.findByText(/no verified arm64 upgrade/);
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  await screen.findByText(/up to date.*0.20.99/);
});

it('uses version codes and native ABI even when the newest release is for another device', () => {
  const all = [win, universal, arm];
  expect(findUpdate(all, phone)?.name).toBe(arm.assets[0]!.name);
  expect(findUpdate(all, { ...phone, kind: 'universal' })?.name).toBe(universal.assets[0]!.name);
  expect(findUpdate([universal], phone)?.name).toBe(universal.assets[0]!.name);
  expect(findUpdate(all, { ...phone, code: 163 })).toBeNull();
  expect(findUpdate(all, { ...phone, kind: 'setup' })?.name).toBe(win.assets[0]!.name);
  expect(findUpdate(all, { ...phone, kind: 'portable' })).toBeNull();
  expect(findUpdate([win], { ...phone, kind: 'setup', version: '0.21.0' })).toBeNull();
  expect(findUpdate([release('0.20.100','jPlay-0.20.100-x64-portable.exe')], { ...phone, kind: 'portable' })?.version).toBe('0.20.100');
});

it('rejects drafts, foreign URLs, bad hashes and malformed assets', () => {
  const asset = arm.assets[0]!;
  expect(findUpdate([{...arm, draft: true}, { ...arm, assets: [
    { ...asset, browser_download_url: 'https://example.org/file.apk' },
    { ...asset, digest: null }, { ...asset, state: 'new' }, { ...asset, size: 0 },
  ] }], phone)).toBeNull();
});

it('checks only by request and asks for a separate download and installer action', async () => {
  const get = vi.fn().mockResolvedValue({ ok: true, json: async () => [arm] });
  const downloadUpdate = vi.fn(() => true), installUpdate = vi.fn();
  let state = 'idle';
  vi.stubGlobal('fetch', get);
  vi.stubGlobal('AirwaveNative', { version: () => phone.version, updateInfo: () => JSON.stringify(phone),
    updateState: () => JSON.stringify({ state, version: '0.20.100' }), downloadUpdate, installUpdate });
  render(<UpdateSettings />);
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  const download = await screen.findByRole('button', { name: /Download.*0.20.100/ });
  expect(downloadUpdate).not.toHaveBeenCalled();
  state = 'ready';
  fireEvent.click(download);
  expect(downloadUpdate).toHaveBeenCalledTimes(1);
  expect(installUpdate).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: /Install update/ }));
  expect(installUpdate).toHaveBeenCalledTimes(1);
});

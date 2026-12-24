// ANDROID-SYNC-CODE-001: the Android APK Settings shows a clear Accept sync code section that sends the
// entered code and server address to the server's pair/connect bridge.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({ ...(await orig<typeof import('./engine/downloads')>()), hubRequest }));
vi.mock('./DockerAdmin', () => ({ AdminUnlock: () => null }));

import { HubSettings } from './HubSettings';

afterEach(() => { cleanup(); hubRequest.mockReset(); delete (window as { AirwaveNative?: unknown }).AirwaveNative; });

it('Android Settings offers Accept sync code and submits the code with the server address', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { hubAvailable: () => true, downloads: () => undefined };
  hubRequest.mockResolvedValue({ connected: false });
  render(<HubSettings />);
  expect(screen.getByRole('heading', { name: 'Accept sync code' })).toBeTruthy();
  const addr = screen.getByLabelText('Server address') as HTMLInputElement;
  expect(addr.value).toBe('https://jplay.jymedia.cc');
  const input = screen.getByLabelText('Sync code') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'abc123code' } });
  fireEvent.click(screen.getByRole('button', { name: 'Accept sync code' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('connect', { url: 'https://jplay.jymedia.cc', code: 'abc123code' }));
});

it('Android Generate sync code creates a private library and shows the persistent code for Docker', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { hubAvailable: () => true, downloads: () => undefined };
  hubRequest.mockImplementation(async (action: string) => {
    if (action === 'connect') return { connected: true };
    if (action === 'info') return { connected: true, url: 'https://jplay.jymedia.cc' };
    if (action === 'show') return { code: 'persistent-sync-code-123' };
    return {};
  });
  render(<HubSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Generate sync code' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('connect', { url: 'https://jplay.jymedia.cc', code: 'new-private-library' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('show', {}));
  const code = await screen.findByLabelText('Persistent sync code') as HTMLInputElement;
  expect(code.value).toBe('persistent-sync-code-123');
});

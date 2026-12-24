// ANDROID-SYNC-CODE-GENERATE-001: the Docker web Settings can generate a code for Android too.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({ ...(await orig<typeof import('./engine/downloads')>()), hubRequest }));
vi.mock('./DockerAdmin', () => ({ AdminUnlock: () => null }));

import { HubSettings } from './HubSettings';

afterEach(() => { cleanup(); hubRequest.mockReset(); delete (window as { AirwaveNative?: unknown }).AirwaveNative; });

it('Docker guest Settings generates an Android sync code without an account', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { docker: true, hubMode: 'guest', downloads: () => undefined };
  hubRequest.mockImplementation(async (action: string) => action === 'ticket' ? { code: 'one-time-123' } : { connected: false, web: true });
  render(<HubSettings />);
  const btn = await screen.findByRole('button', { name: 'Generate Android code' });
  fireEvent.click(btn);
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('ticket', {}));
  const code = await screen.findByLabelText('One-time Android code') as HTMLInputElement;
  expect(code.value).toBe('one-time-123');
});

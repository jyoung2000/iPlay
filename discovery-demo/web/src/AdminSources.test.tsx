// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AdminSources } from './AdminSources';
import { api } from './api';

const { healthCalls } = vi.hoisted(() => ({ healthCalls: [] as boolean[] }));
vi.mock('./api', async (orig) => {
  const real = await orig<typeof import('./api')>();
  return {
    ...real,
    api: {
      ...real.api,
      health: (refresh = false) => {
        healthCalls.push(refresh);
        return Promise.resolve({
          providers: {
            deezer: { search: { state: 'working', detail: 'Live search answered' }, playback_link: { state: 'working', detail: 'Playback answered' } },
            ytmusic: { search: { state: 'degraded', detail: 'No results' }, playback_link: { state: 'working' } },
            soundcloud: { search: { state: 'unavailable', detail: 'Busy' } },
          },
          audio: {} as never,
          checked_at: 1_800_000_000,
        });
      },
    },
  };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); healthCalls.length = 0; });

it('shows every source status and force-refreshes all sources', async () => {
  await act(async () => { render(<AdminSources/>) });
  expect(await screen.findByText('Deezer')).toBeTruthy();
  expect(screen.getByText('YouTube Music')).toBeTruthy();
  expect(screen.getByText('SoundCloud')).toBeTruthy();
  expect(screen.getByText('Internet Archive')).toBeTruthy();
  expect(screen.getAllByText('Working').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Degraded').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
  expect(healthCalls).toEqual([false]);
  const button = screen.getByRole('button', { name: 'Force refresh all sources' });
  await act(async () => { fireEvent.click(button) });
  expect(healthCalls).toEqual([false, true]);
  expect(await screen.findByText('All sources were checked again.')).toBeTruthy();
});

it('reports a failed status check and retries', async () => {
  const spy = vi.spyOn(api, 'health').mockRejectedValueOnce(new Error('Source check timed out'));
  await act(async () => { render(<AdminSources/>) });
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Source check timed out Retry');
  expect(spy).toHaveBeenCalledWith();
});

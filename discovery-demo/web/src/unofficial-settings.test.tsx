// @vitest-environment happy-dom
/**
 * UNOFFICIAL-SONGS-001: the Discovery section offers the "Include unreleased songs, remixes and
 * mashups" checkbox, off by default, and reports a change to Settings.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsView } from './Settings';
import type { Settings } from './api';

vi.mock('./api', () => ({ api: { health: () => new Promise(() => {}), status: () => new Promise(() => {}), exportData: vi.fn() } }));
vi.mock('./MicSettings', () => ({ MicSettings: () => null }));
afterEach(cleanup);

const LABEL = 'Include unreleased songs, remixes and mashups';
const base: Settings = { fresh: false, adventurous: 0.5, audio: true, daily_mb: 100, request_mb: 20, sample_mode: false };
const show = (over: Partial<Settings> = {}, onSettings = vi.fn()) => {
  render(<SettingsView settings={{ ...base, ...over }} onSettings={onSettings} onReset={vi.fn()} onResetTaste={vi.fn()} />);
  return onSettings;
};

it('is off by default and explains what it does', () => {
  show();
  const box = screen.getByRole('checkbox', { name: LABEL }) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(screen.getByText(/publicly available YouTube uploads/i)).toBeTruthy();
});

it('reflects a stored on value', () => {
  show({ include_unofficial: true });
  expect((screen.getByRole('checkbox', { name: LABEL }) as HTMLInputElement).checked).toBe(true);
});

it('reports a change to Settings', () => {
  const onSettings = show();
  fireEvent.click(screen.getByRole('checkbox', { name: LABEL }));
  expect(onSettings).toHaveBeenCalledWith({ include_unofficial: true });
});

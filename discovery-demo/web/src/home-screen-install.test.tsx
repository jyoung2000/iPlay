// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HomeScreenInstall } from './HomeScreenInstall';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function device(userAgent: string, maxTouchPoints: number, coarse = false, standalone = false) {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints, standalone });
  vi.stubGlobal('AirwaveNative', { docker: true });
  const mode = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', (query: string) => query === '(display-mode: standalone)' ? mode : { matches: coarse });
  return mode;
}

it.each([
  ['iPhone', 5, true, 'iPhone'],
  ['iPad', 5, true, 'iPad'],
  ['Macintosh', 5, false, 'iPad'],
  ['Macintosh', 0, true, 'iPad'],
] as const)('shows accessible Safari steps on %s with %i touch points', (ua, points, coarse, label) => {
  device(ua, points, coarse);
  render(<HomeScreenInstall />);
  expect(screen.getByRole('heading').textContent).toBe('jPlay for ' + label);
  const button = screen.getByRole('button', { name: 'Add to Home Screen' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(button);
  const list = screen.getByRole('list');
  expect(list.id).toBe(button.getAttribute('aria-controls'));
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(list.textContent).toMatch(/Safari.*Share.*Add to Home Screen.*Open as Web App.*Add/);
  fireEvent.click(button);
  expect(screen.queryByRole('list')).toBeNull();
});

it('hides the action in native shells, desktop browsers and Home Screen windows', () => {
  device('Macintosh', 0);
  const view = render(<HomeScreenInstall />);
  expect(view.container.childElementCount).toBe(0);
  device('iPad', 5);
  vi.stubGlobal('AirwaveNative', { docker: false });
  view.rerender(<HomeScreenInstall />);
  expect(view.container.childElementCount).toBe(0);
  view.unmount();
  device('iPhone', 5, true, true);
  expect(render(<HomeScreenInstall />).container.childElementCount).toBe(0);
  const mode = device('Macintosh', 5);
  mode.matches = true;
  expect(render(<HomeScreenInstall />).container.childElementCount).toBe(0);
});

it('updates immediately when the app is installed or moves into standalone mode', () => {
  const mode = device('iPad', 5);
  render(<HomeScreenInstall />);
  expect(screen.getByRole('button')).toBeTruthy();
  act(() => { mode.matches = true; mode.dispatchEvent(new Event('change')); });
  expect(screen.queryByRole('button')).toBeNull();
  act(() => { mode.matches = false; mode.dispatchEvent(new Event('change')); });
  expect(screen.getByRole('button')).toBeTruthy();
  act(() => { window.dispatchEvent(new Event('appinstalled')); });
  expect(screen.queryByRole('button')).toBeNull();
});

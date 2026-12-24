import { afterEach, expect, it, vi } from 'vitest';
import { appleTouch } from './apple-touch';
import { mobileWeb } from './mobile-browser';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['iPad', 0, false, true],
  ['iPhone', 0, false, true],
  ['Macintosh', 5, false, true],
  ['Macintosh', 0, true, true],
  ['Macintosh', 0, false, false],
  ['Windows', 0, true, false],
] as const)('selects matching gestures and audio on %s with %i touch points and coarse pointer %s', (userAgent, maxTouchPoints, coarse, expected) => {
  vi.stubGlobal('navigator', {userAgent, maxTouchPoints});
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query === '(any-pointer: coarse)' }));
  vi.stubGlobal('window', {AirwaveNative: {docker: true}});
  expect(appleTouch()).toBe(expected);
  expect(mobileWeb()).toBe(expected);
});

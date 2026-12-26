// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PullRefresh } from './PullRefresh';

afterEach(() => { cleanup(); Object.defineProperty(window, 'innerWidth', { value: 1024, writable: true }); });

it('shows a rotating refresh arrow when a phone pulls down from the top of the page', () => {
  Object.defineProperty(window, 'innerWidth', { value: 390, writable: true });
  Object.defineProperty(window, 'scrollY', { value: 0, writable: true });
  const { container } = render(<PullRefresh />);
  fireEvent.touchStart(window, { touches: [{ clientX: 30, clientY: 10 }] });
  fireEvent.touchMove(window, { touches: [{ clientX: 30, clientY: 190 }] });
  expect(screen.getByText('Release to refresh')).toBeTruthy();
  const indicator = container.querySelector('.pullref')!;
  expect(indicator.classList.contains('is-on')).toBe(true);
  expect(indicator.getAttribute('aria-hidden')).toBe('false');
  expect(indicator.innerHTML).toContain('glyph');
  fireEvent.touchMove(window, { touches: [{ clientX: 30, clientY: 14 }] });
  expect(screen.getByText('Pull to refresh')).toBeTruthy();
});

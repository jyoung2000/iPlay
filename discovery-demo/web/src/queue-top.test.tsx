// @vitest-environment happy-dom
/**
 * QUEUE-TOP-001 (owner, 2026-12-08): "On the now playing queue can we make a button that takes the user back to the
 * top".
 * A round button with the up chevron, fixed above the player in the bottom-right corner. It appears only once the
 * queue's own heading has scrolled out of sight above the screen, and a press brings the page back to the top
 * (instantly when the listener asked for less motion) and puts keyboard focus on the queue's heading, so focus is
 * never lost when the button goes away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLYPH_PATHS } from '@now-playing/aqua-ui/icons';
import { QueueTop } from './QueueTop';

let host: HTMLDivElement;
let root: Root;
let headBottom = 200;
let reduced = false;
const scrollTo = vi.fn();
beforeEach(async () => {
  headBottom = 200;
  reduced = false;
  scrollTo.mockClear();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduced : false, media: q, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  const h = document.createElement('h2');
  h.id = 'queue-h';
  h.textContent = 'Now playing queue';
  h.getBoundingClientRect = () => ({ top: headBottom - 30, bottom: headBottom, left: 0, right: 300, width: 300, height: 30, x: 0, y: headBottom - 30, toJSON() {} }) as DOMRect;
  host.append(h);
  document.body.append(host);
  root = createRoot(host.appendChild(document.createElement('div')));
  await act(async () => root.render(<QueueTop headingId="queue-h" />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="Back to the top"]');
const scrollPast = async (bottom: number) => {
  headBottom = bottom;
  await act(async () => {
    window.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 40));
  });
};

describe('the Back to the top button on the now playing queue (QUEUE-TOP-001)', () => {
  it('is not there while the queue\u2019s heading is on screen', () => {
    expect(button()).toBeNull();
  });

  it('appears once the queue\u2019s heading has scrolled away above the screen', async () => {
    await scrollPast(-10);
    expect(button()).not.toBeNull();
    expect([...button()!.querySelectorAll('path')].map((p) => p.getAttribute('d'))).toContain(GLYPH_PATHS['chevron-up']);
    expect(button()!.title).toBe('Back to the top');
  });

  it('goes away again when the listener scrolls back up themselves', async () => {
    await scrollPast(-10);
    expect(button()).not.toBeNull();
    await scrollPast(120);
    expect(button()).toBeNull();
  });

  it('a press brings the page back to the top, smoothly', async () => {
    await scrollPast(-500);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('with reduced motion asked for, the jump is instant', async () => {
    reduced = true;
    await scrollPast(-500);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('keyboard focus lands on the queue\u2019s heading, not on nothing', async () => {
    await scrollPast(-500);
    button()!.focus();
    await act(async () => button()!.click());
    expect(document.activeElement?.id).toBe('queue-h');
  });

  it('is a 44px round target that sits above the player and the tab bar, never under them', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8');
    const rule = /\.queue-top\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/width:\s*44px/);
    expect(rule).toMatch(/height:\s*44px/);
    expect(rule).toMatch(/border-radius:\s*50%/);
    expect(css).toMatch(/\.app\.has-dock \.queue-top\s*\{[^}]*var\(--dock-h\)/);
    expect(css).toMatch(/\.app\.has-strip \.queue-top\s*\{[^}]*var\(--strip-h/);
  });
});

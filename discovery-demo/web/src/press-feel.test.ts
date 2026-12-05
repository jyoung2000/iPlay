// @vitest-environment happy-dom
// PRESS-FEEL-001: a press is marked the moment the finger goes down and stays marked long enough to be seen.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESS_MIN_MS, installPressFeel, nativeHaptic } from './press-feel';

let stop = () => {};
let clock = 0;
const haptic = vi.fn();
const fire = (el: Element, type: string, init: Record<string, unknown> = {}) => el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), init));
const pressed = (el: Element) => el.hasAttribute('data-press');

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1000;
  haptic.mockClear();
  document.body.innerHTML = `
    <div class="np"><button id="play" class="tbtn tbtn--main"><svg id="glyph"></svg></button><button id="next" class="tbtn"></button><button id="off" class="tbtn" disabled></button></div>
    <ul><li><button id="row" class="iconbtn"></button></li></ul><p id="text">words</p>`;
  stop = installPressFeel(document, { haptic, now: () => clock });
});
afterEach(() => { stop(); vi.useRealTimers(); });
const $ = (id: string) => document.getElementById(id)!;

describe('a press is seen', () => {
  it('marks the control under the finger at once, even when the finger lands on its icon', () => {
    fire($('glyph'), 'pointerdown');
    expect(pressed($('play'))).toBe(true);
  });

  it('a 2 ms tap stays marked for 140 ms, then clears', () => {
    fire($('play'), 'pointerdown');
    clock += 2;
    fire($('play'), 'pointerup');
    expect(pressed($('play'))).toBe(true);
    vi.advanceTimersByTime(PRESS_MIN_MS - 3);
    expect(pressed($('play'))).toBe(true);
    vi.advanceTimersByTime(2);
    expect(pressed($('play'))).toBe(false);
  });

  it('a long hold clears the moment the finger lifts', () => {
    fire($('next'), 'pointerdown');
    clock += 600;
    fire($('next'), 'pointerup');
    expect(pressed($('next'))).toBe(false);
  });

  it('a touch that turned into a scroll drops the mark at once', () => {
    fire($('row'), 'pointerdown');
    clock += 30;
    fire($('row'), 'pointercancel');
    expect(pressed($('row'))).toBe(false);
  });

  it('two quick taps on different controls never leave the first one marked', () => {
    fire($('play'), 'pointerdown'); clock += 5; fire($('play'), 'pointerup');
    clock += 20;
    fire($('next'), 'pointerdown');
    expect(pressed($('play'))).toBe(false);
    expect(pressed($('next'))).toBe(true);
    clock += 5; fire($('next'), 'pointerup');
    vi.advanceTimersByTime(PRESS_MIN_MS);
    expect(document.querySelectorAll('[data-press]').length).toBe(0);
  });

  it('ignores disabled controls, plain text, secondary buttons and extra fingers', () => {
    fire($('off'), 'pointerdown');
    fire($('text'), 'pointerdown');
    fire($('next'), 'pointerdown', { button: 2 });
    fire($('next'), 'pointerdown', { isPrimary: false });
    expect(document.querySelectorAll('[data-press]').length).toBe(0);
  });

  it('stopping removes the marks and the listeners', () => {
    fire($('play'), 'pointerdown');
    stop();
    expect(pressed($('play'))).toBe(false);
    fire($('next'), 'pointerdown');
    expect(pressed($('next'))).toBe(false);
  });
});

describe('a press is felt', () => {
  it('ticks for player controls only', () => {
    fire($('play'), 'pointerdown'); fire($('play'), 'pointerup');
    expect(haptic).toHaveBeenCalledTimes(1);
    fire($('row'), 'pointerdown');
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('uses the phone shell\'s tick when it has one, and survives one that throws', () => {
    const g = globalThis as { AirwaveNative?: unknown };
    expect(nativeHaptic()).toBeUndefined();
    const tick = vi.fn(() => { throw new Error('old shell'); });
    g.AirwaveNative = { haptic: tick };
    expect(() => nativeHaptic()!()).not.toThrow();
    expect(tick).toHaveBeenCalled();
    delete g.AirwaveNative;
  });
});

describe('the pressed look', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(here, 'press-feel.css'), 'utf8');
  it('is drawn for the transport, the small buttons and the heart, and comes with the module', () => {
    expect(css).toMatch(/\.tbtn\[data-press\]:not\(:disabled\) \{ background: rgb\(0 0 0 \/ 14%\); transform: scale\(0\.88\);/);
    expect(css).toMatch(/\.tbtn\.tbtn--main\[data-press\]:not\(:disabled\) \{ background: #0058b0; transform: scale\(0\.9\); box-shadow:/);
    expect(css).toMatch(/\.quiet-control\[data-press\]/);
    expect(css).toMatch(/\.artist-heart\[data-press\]:not\(:disabled\) \.artist-heart__disc/);
    expect(readFileSync(join(here, 'press-feel.ts'), 'utf8')).toContain("import './press-feel.css';");
    expect(readFileSync(join(here, 'main.tsx'), 'utf8')).toMatch(/installPressFeel\(document, \{ haptic: nativeHaptic\(\) \}\)/);
  });
  it('keeps the colour and drops the movement for reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*transform: none; \}\s*\}/);
  });
});

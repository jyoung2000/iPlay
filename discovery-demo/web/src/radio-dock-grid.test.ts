// RADIO-DOCK-GRID-001 (owner, 2026-12-13): "apply the UI fixes for the player on the now playing tab to the player on
// the radio tab". The phone song player (0.20.92) lays its controls on a fixed five-column grid: one row of transport
// with the mode toggles at the ends (shuffle | previous, play, next | repeat), one row of song actions beneath, every
// control 44px or more, the whole deck centred under 440px. The radio dock gets the same deck: shuffle | previous,
// pause, next | LIVE above, then rewind 15, the artist's star, Add to playlist and Download. Nothing is hidden.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'radio.css'), 'utf8').replace(/\r\n/g, '\n');
const tsx = readFileSync(join(here, 'RadioPlayer.tsx'), 'utf8').replace(/\r\n/g, '\n');
const block = css.slice(css.indexOf('/* RADIO-DOCK-GRID-001'));
const phone = /@media \(max-width:599px\) \{([\s\S]*?)\n\}/.exec(block)?.[1] ?? '';
const rule = (sel: string) => new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(phone)?.[1] ?? '';

describe('the phone radio player has the song player\u2019s two-row deck', () => {
  it('the controls and the song actions share one deck in the markup', () => {
    const deck = /<div className="radio-player__deck">([\s\S]*?)<div className="radio-player__status"/.exec(tsx)?.[1] ?? '';
    expect(deck).toContain('radio-player__controls');
    expect(deck).toContain('radio-player__side');
    expect(deck.indexOf('radio-player__controls')).toBeLessThan(deck.indexOf('radio-player__side'));
    // Wide layouts keep their own grid areas: the deck is transparent there.
    expect(css).toMatch(/\n\.radio-player__deck \{ display:contents; \}/);
  });
  it('is a five-column grid of two rows, 44px targets, centred under 440px, as the song dock', () => {
    const deck = rule('.np.radio-player .radio-player__deck');
    expect(deck).toMatch(/grid-template-columns:repeat\(5, minmax\(0,1fr\)\)/);
    expect(deck).toMatch(/grid-template-rows:54px 46px/);
    expect(deck).toMatch(/max-width:440px/);
    expect(deck).toMatch(/touch-action:manipulation/);
    expect(rule('.np.radio-player .radio-player__deck .radio-player__transport > .tbtn--main')).toMatch(/width:52px; max-width:52px; height:52px/);
    expect(phone).toMatch(/\.np\.radio-player \.radio-player__deck \.radio-player__transport \.tbtn \{ grid-row:1; height:50px; \}/);
  });
  it('puts shuffle | previous, pause, next | LIVE on the first row and rewind, artist, playlist, download on the second', () => {
    const col = (sel: string) => /grid-column:(\d)/.exec(rule(sel))?.[1];
    const row = (sel: string) => /grid-row:(\d)/.exec(rule(sel))?.[1];
    expect(col('.np.radio-player .radio-player__transport > .tbtn:nth-child(1)')).toBe('1');
    expect(col('.np.radio-player .radio-player__transport > .tbtn:nth-child(2)')).toBe('2');
    expect(col('.np.radio-player .radio-player__transport > .tbtn--main')).toBe('3');
    expect(col('.np.radio-player .radio-player__transport > .tbtn:nth-child(4)')).toBe('4');
    expect(col('.np.radio-player .radio-player__transport > .radio-player__live')).toBe('5');
    expect(row('.np.radio-player .radio-player__deck .radio-player__transport > .radio-player__rw')).toBe('2');
    expect(col('.np.radio-player .radio-player__deck .radio-player__transport > .radio-player__rw')).toBe('1');
    expect(col('.np.radio-player .radio-player__side > .artist-heart')).toBe('2');
    expect(col('.np.radio-player .radio-player__actions .radio-player__playlist')).toBe('3');
    expect(col('.np.radio-player .radio-player__actions .radio-player__download')).toBe('4');
  });
  it('hides nothing to fit, and comes after every older phone rule so it is the one that applies', () => {
    expect(phone).not.toMatch(/display:none/);
    expect(phone).not.toMatch(/visibility:hidden/);
    expect(css.indexOf('/* RADIO-DOCK-GRID-001')).toBeGreaterThan(css.indexOf('/* RADIO-CONTROLS-CLEAR-001'));
    expect(css.indexOf('/* RADIO-DOCK-GRID-001')).toBeGreaterThan(css.indexOf('/* RADIO-DOCK-SIZE-001'));
  });
});

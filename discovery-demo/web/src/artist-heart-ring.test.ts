// ARTIST-HEART-RING-001 (owner, 2026-12-05): "hearting an artist causes the blue outline not to follow the blue circle".
// The starred heart is a 36px blue disc inside a 44px button; the button also carries .quiet-control, whose pressed
// look is a blue 1px edge and a tint on the whole rounded square. The disc is the heart's only face.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'fav-artists.css'), 'utf8');
const flat = css.replace(/\s+/g, ' ');

it('the starred button draws no square of its own around the disc', () => {
  expect(flat).toMatch(/\.artist-heart\.artist-heart, \.artist-heart\.artist-heart\[aria-pressed='true'\], \.artist-heart\.artist-heart:active:not\(:disabled\) \{ background:transparent; border-color:transparent; border-radius:999px; box-shadow:none; \}/);
});

it('the keyboard ring goes round the disc, not the button', () => {
  expect(flat).toMatch(/:root \.artist-heart\.artist-heart:focus-visible \{ outline:none; box-shadow:none; \}/);
  expect(flat).toMatch(/\.artist-heart\.artist-heart:focus-visible \.artist-heart__disc \{ outline:2px solid var\(--focus, #0071e3\); outline-offset:2px; \}/);
});

it('outranks the shared pressed look it replaces', () => {
  // .quiet-control[aria-pressed='true'] is one class and one attribute; two classes and an attribute win wherever they load.
  const contract = readFileSync(join(here, 'button-contract.css'), 'utf8') + readFileSync(join(here, 'mobile-refinement.css'), 'utf8');
  expect(contract).toMatch(/\.quiet-control\[aria-pressed=.true.\]/);
  expect(flat).not.toMatch(/\.artist-heart\[aria-pressed='true'\] \{[^}]*border-color:(?!transparent)/);
});

it('the disc never sticks out of a button the docked player has squeezed', () => {
  expect(flat).toMatch(/\.artist-heart \.artist-heart__disc \{ width:min\(36px, 100%\); height:auto; aspect-ratio:1; \}/);
  // the column is sized by the button, not by the disc, or the percentage has nothing to measure against
  expect(flat).toMatch(/\.artist-heart\.artist-heart \{ grid-template-columns:minmax\(0, 1fr\); \}/);
});

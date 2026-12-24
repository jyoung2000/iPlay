// @vitest-environment happy-dom
/**
 * PLAYLIST-ROOM-001 (owner, 2026-11-28): "ensure the playlist ui and ux is tall enough and works and has
 * similar ui and ux to the discover now playing song queue".
 *
 * Measured in the running app on a 412 x 839 phone, an open playlist put its songs at y=694: ONE row on
 * screen, under 645 px of header (the list's action bar, its Sound card and its availability card). The
 * rows themselves were already the Discover queue's shape, so what was wrong was the room above them.
 *
 * The songs now come FIRST in the list's own section, and the two context cards (the list's sound, and what
 * is downloaded) follow them. Both are still there, and still for the open list; they just no longer stand
 * between the listener and the songs. happy-dom has no layout, so the contract asserted here is document
 * ORDER, which is what decides the offset; the pixel offset is re-measured on the device.
 *
 * PLAYLIST-PLAYED-001 (same message): a playlist on a phone never showed which songs had been played, while
 * the Discover queue does. The per-song Played / Not played marker now stays at every width.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as Api from './api';
import { SavedView } from './SavedView';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const listsCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'saved-lists.css'), 'utf8');

const mixFor = vi.fn();
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return { ...real, api: { ...real.api, playlistMix: (id: string) => mixFor(id) } };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  localStorage.clear();
  mixFor.mockReset();
});

const track = (n: number) => ({ key: `k${n}`, title: `Song ${n}`, artist: `Artist ${n}`, artists: [`Artist ${n}`], provider: 'deezer', platform_id: `${n}`, tags: [] });
const list = {
  id: 'L1', name: 'Late night', count: 2, unplayed: 1, discovery_ready: false,
  items: [{ key: 'k1', played: true }, { key: 'k2', played: false }],
};
const taste = {
  events: 2, positive: 2, skips: 0,
  genres: [{ name: 'r&b', score: 2, plays: 2, skips: 0, saves: 2, likes: 0, sound: 0 }],
  artists: [], audio: {}, top: { genre: 'r&b', artist: null }, mood: {}, era: null,
};

async function openList() {
  const el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  await act(() =>
    root!.render(
      <SavedView
        saved={[{ track: track(1), ts: 1 }, { track: track(2), ts: 2 }] as never}
        lists={[list] as never}
        onLists={() => undefined}
        onPreview={() => undefined}
        onRemoveSaved={() => undefined}
      />,
    ),
  );
  const chip = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Late night'));
  await act(async () => chip!.click());
  await act(async () => undefined);
}

/** Index of a node among the Saved view's own blocks, so "before" and "after" compare without layout. */
function orderOf(sel: string): number {
  const view = document.querySelector('section[aria-labelledby="saved-h"]');
  const el = document.querySelector(sel);
  if (!view || !el) return -1;
  return [...view.children].findIndex((child) => child === el || child.contains(el));
}

it('puts an open list\u2019s songs above its context cards, so the songs get the screen', { timeout: 20000 }, async () => {
  mixFor.mockResolvedValue({ id: 'L1', name: 'Late night', taste, songs: 2, placed: 2 });
  await openList();
  const songs = orderOf('ul.tracks--saved');
  const availability = orderOf('.list-availability, .list-download');
  expect(songs, 'the song list should be in the Saved section').toBeGreaterThan(-1);
  if (availability > -1) expect(songs, 'songs must come before the availability card').toBeLessThan(availability);
});

it('shows no sound card under an open list', { timeout: 20000 }, async () => {
  mixFor.mockResolvedValue({ id: 'L1', name: 'Late night', taste, songs: 2, placed: 2 });
  await openList();
  expect(mixFor).not.toHaveBeenCalled();
  expect(document.querySelector('section.sound')).toBeNull();
});

it('shows every song\u2019s played state in a list, as the Discover queue does', { timeout: 20000 }, async () => {
  mixFor.mockResolvedValue({ id: 'L1', name: 'Late night', taste, songs: 2, placed: 2 });
  await openList();
  const marks = [...document.querySelectorAll('ul.tracks--saved .track__played')].map((m) => m.textContent?.trim());
  expect(marks).toEqual(['Played', 'Not played']);
});

it('never hides the played marker on a narrow phone', () => {
  // The old rule dropped it below 480px, so a phone playlist showed no play state at all.
  const hidden = /\.tracks--saved \.track__played \{[^}]*display:\s*none/.test(listsCss);
  expect(hidden, 'the per-song played marker must not be display:none at any width').toBe(false);
});

it('gives the banner\u2019s Bring back button a 44px target', () => {
  expect(listsCss).toMatch(/\.banner--list > \.push \{[^}]*min-height: 44px;/);
});

it('gives the desktop Saved list a full-height queue beside its own playlist controls', async () => {
  await openList();
  expect(document.querySelector('.card.saved-library > .saved-queue > ul.tracks--saved')).not.toBeNull();
  expect(document.querySelector('.saved-browser .lists__search')).not.toBeNull();
  expect(document.querySelector('.saved-queue .queue__head .queue__actions')).not.toBeNull();
  expect(document.querySelector('.saved-queue__title')?.textContent).toContain('Late night');
  expect([...document.querySelectorAll('.saved-queue__number')].map(n=>n.textContent)).toEqual(['1','2']);
  const desktop = listsCss.split('@media (min-width: 900px) and (min-height: 520px)')[1] ?? '';
  expect(desktop).toMatch(/\.card\.saved-library\s*\{[^}]*--saved-height:[^;]*100dvh[^;]*var\(--player-space\)/);
  const songs = /\.saved-queue > ul\.tracks--saved\s*\{([^}]*)\}/.exec(desktop)?.[1];
  expect(songs).toMatch(/flex:\s*1;/);
  expect(songs).toMatch(/max-height:\s*none/);
  expect(songs).toMatch(/overflow:\s*auto/);
  expect(listsCss).toContain('@media (max-width: 899px), (max-height: 519px)');
});

/**
 * PLAYLIST-TALL-001 (owner, 2026-11-30): the open playlist's songs must fill the screen the way the
 * Discover now playing queue does.
 *
 * Measured in the built app, real Chromium, 412 x 839 Android phone viewport:
 *   before — ul.tracks--saved: max-height 420px, overflow-y auto, 418px box holding 3474px of songs,
 *            2 whole rows inside it, document scrollHeight 855 (one screen), last row unreachable
 *            by the page scroll;
 *   queue  — ol.recs: max-height none, no inner scroll, 2999px tall, all 18 rows inside it, the page
 *            scrolls (scrollHeight 3766).
 * The cap comes from the shared `.tracks` rule in styles.css (search results share it), so the
 * override is scoped to the saved list at phone widths. happy-dom has no layout, so the contract
 * asserted here is the CSS itself; the pixels are re-measured in the browser.
 */
/** The phone block (max-width: 899px) of saved-lists.css — the same breakpoint the list pills use. */
it('gives the remaining height to the saved songs, keeping the search input compact', () => {
  expect(listsCss).toMatch(/\.saved-browser \.lists__search\s*\{[^}]*height:\s*44px/);
  expect(listsCss).toMatch(/\.saved-queue > ul\.tracks--saved\s*\{[^}]*flex:\s*1/);
});
const phoneBlock = (() => {
  const at = listsCss.indexOf('@media (max-width: 899px)', listsCss.indexOf('PLAYLIST-TALL-001'));
  if (at < 0) return '';
  let depth = 0;
  for (let i = listsCss.indexOf('{', at); i < listsCss.length; i++) {
    if (listsCss[i] === '{') depth++;
    else if (listsCss[i] === '}' && --depth === 0) return listsCss.slice(at, i + 1);
  }
  return '';
})();

it('lets an open playlist\u2019s songs be as tall as the list on a phone, as the queue is', () => {
  const rule = /ul\.tracks--saved\s*\{([^}]*)\}/.exec(phoneBlock);
  expect(rule, 'saved-lists.css needs a phone rule for ul.tracks--saved (PLAYLIST-TALL-001)').not.toBeNull();
  expect(rule![1], 'the 420px cap from the shared .tracks rule must be lifted').toMatch(/max-height:\s*none/);
});

it('leaves an open playlist with no scrollbar of its own on a phone', () => {
  // A nested scroller is what trapped the songs: the page scroll could not reach them.
  const rule = /ul\.tracks--saved\s*\{([^}]*)\}/.exec(phoneBlock);
  expect(rule![1], 'the songs must not sit in their own scroll box').toMatch(/overflow:\s*(hidden|clip|visible)/);
  expect(rule![1]).not.toMatch(/overflow(-y)?:\s*(auto|scroll)/);
});

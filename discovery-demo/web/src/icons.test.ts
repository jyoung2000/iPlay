import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { REFRESH_ARROW_PATH, REFRESH_PATHS, REFRESH_ARROW_STROKE, SHUFFLE_PATHS } from './icons';

/** ICON-SPACING-001: the shuffle's two arrowheads sit well apart, and refresh has a single head. */
const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');

it('puts the shuffle arrowheads 12 units apart on the 24-unit grid', () => {
  const heads = SHUFFLE_PATHS.filter((d) => /^M17 \d+l3 3-3 3$/.test(d)).map((d) => Number(/^M17 (\d+)/.exec(d)![1]) + 3);
  expect(heads).toEqual([6, 18]);
  expect(heads[1]! - heads[0]!).toBeGreaterThanOrEqual(10);
});

it('draws the same single refresh arrow as Quick picks and New from favorite artists', () => {
  expect(REFRESH_PATHS).toEqual([REFRESH_ARROW_PATH]);
  expect(REFRESH_ARROW_PATH).toBe('M20 12A8 8 0 1 1 18.928 8M18.928 4V8h-4');
  expect(REFRESH_ARROW_STROKE).toBe(2.1);
});

it('uses these icons, not the shared kit\u2019s cramped ones, in the player, search and Settings', () => {
  for (const f of ['Player.tsx', 'Search.tsx', 'Settings.tsx']) {
    expect(src(f), f).not.toMatch(/<Glyph name="(shuffle|refresh)"/);
  }
  expect(src('Player.tsx')).toMatch(/<ShuffleGlyph/);
  expect(src('Search.tsx')).toMatch(/<RefreshGlyph/);
});

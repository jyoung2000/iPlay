/**
 * LISTEN-NEXT-NATIVE-001 (audit, 2026-11-30): on Android the native engine plays the song and this page can be asleep
 * for most of it, so the page's own meter reads almost nothing. `recordEnd` already merges what the engine heard, but
 * the Next button did not: pressing Next ten seconds before the end of a song the listener had heard in full recorded
 * a SKIP, and three skips of one song rest it for thirty days (engine.ts skip streak).
 *
 * The engine's own position/heard reading is the truth for a native playback; the page meter is the floor.
 */
import { describe, expect, it } from 'vitest';
import { classifyNext } from './util';
import { heardForNext } from './engine/play-state';

describe('a Next press reads what the engine heard (LISTEN-NEXT-NATIVE-001)', () => {
  it('takes the engine’s heard time when the page meter was asleep', () => {
    // 170-second song, the page saw 3 seconds of it, the engine played 160.
    const h = heardForNext({ listened: 3, coverage: 3 }, { positionMs: 160_000, soundingMs: 160_000 }, 170);
    expect(h.listened).toBeCloseTo(160, 6);
    expect(h.coverage).toBeCloseTo(160, 6);
    expect(classifyNext(h.listened, h.coverage, 170, 'full')).toBe('complete');
  });

  it('never shortens what the page measured', () => {
    const h = heardForNext({ listened: 120, coverage: 118 }, { positionMs: 5_000, soundingMs: 5_000 }, 170);
    expect(h.listened).toBeCloseTo(120, 6);
    expect(h.coverage).toBeCloseTo(118, 6);
  });

  it('is capped by the length of the song, so a seek to the end is not a full listen', () => {
    const h = heardForNext({ listened: 2, coverage: 2 }, { positionMs: 900_000, soundingMs: 900_000 }, 170);
    expect(h.coverage).toBeLessThanOrEqual(170);
  });

  it('changes nothing with no native engine state, or a state for another song', () => {
    expect(heardForNext({ listened: 9, coverage: 8 }, null, 170)).toEqual({ listened: 9, coverage: 8 });
    expect(heardForNext({ listened: 9, coverage: 8 }, { positionMs: 0, soundingMs: 0 }, 170)).toEqual({ listened: 9, coverage: 8 });
  });

  it('a Next press on a song the page barely saw is still a skip when the engine agrees', () => {
    const h = heardForNext({ listened: 1, coverage: 1 }, { positionMs: 4_000, soundingMs: 4_000 }, 170);
    expect(classifyNext(h.listened, h.coverage, 170, 'full')).toBe('skip');
  });
});

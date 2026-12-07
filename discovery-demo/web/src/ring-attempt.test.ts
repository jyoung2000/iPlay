import { describe, expect, it } from 'vitest';
import { FINISH_HOLD_MS, nextRings } from './useCardCache';

const url = 'https://music.youtube.com/watch?v=example';
const job = (id: string, state: string, percent: number | null) => ({ id, url, state, percent });

describe('download ring follows the newest attempt, not an older success (DL-RING-ATTEMPT-001)', () => {
  it('drops a failed retry rather than turning its older success into a 100% ring', () => {
    const prev = nextRings({}, [job('old', 'done', 100), job('retry', 'running', 12)], 1000);
    expect(prev[url]).toMatchObject({ id: 'retry', percent: 12, over: false });
    const next = nextRings(prev, [job('old', 'done', 100), job('retry', 'failed', 12)], 1300);
    expect(next[url]).toBeUndefined();
  });

  it('starts a new attempt at its actual percent, not the earlier attempt high-water mark', () => {
    const prev = nextRings({}, [job('old', 'running', 92)], 1000);
    const retry = nextRings(prev, [job('old', 'failed', 92), job('retry', 'running', 4)], 1300);
    expect(retry[url]).toMatchObject({ id: 'retry', percent: 4, over: false });
  });

  it('holds 100 only after the newest attempt succeeds and never after cancellation', () => {
    const prev = nextRings({}, [job('old', 'failed', 5), job('new', 'running', 76)], 1000);
    const done = nextRings(prev, [job('old', 'failed', 5), job('new', 'done', 100)], 1300);
    expect(done[url]).toMatchObject({ id: 'new', percent: 100, over: true, until: 1300 + FINISH_HOLD_MS });
    expect(nextRings(done, [job('old', 'failed', 5), job('new', 'done', 100)], 1301)[url]).toEqual(done[url]);
    expect(nextRings(done, [job('old', 'failed', 5), job('new', 'done', 100)], 1300 + FINISH_HOLD_MS)[url]).toBeUndefined();
    expect(nextRings(prev, [job('old', 'done', 100), job('new', 'cancelled', 76)], 1300)[url]).toBeUndefined();
  });
});

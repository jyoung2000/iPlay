// LAST-PLAYS-SEED-001 (owner, 2026-12-06): "maybe the songs the user played last time in the app become the
// starting songs for next time they open their app to better steer and inform their algorithim".
import { describe, expect, it } from 'vitest';
import { LAST_SESSION_SEEDS_MAX, lastSessionSeeds, type PlayRow } from './last-session';

const T = 1_765_000_000; // an evening
const row = (key: string, kind: string, ts: number, over: Partial<PlayRow> = {}): PlayRow =>
  ({ key, kind, ts, track: { key, title: key, artists: [key] }, ...over });

describe('last session’s plays steer the next open (LAST-PLAYS-SEED-001)', () => {
  it('returns the latest sitting’s finished songs, newest first, and stops at the four-minute gap', () => {
    const rows = [
      row('old|1', 'complete', T - 3600), // an earlier sitting, beyond the gap
      row('a|1', 'complete', T - 400),
      row('b|2', 'complete', T - 200),
      row('c|3', 'complete', T),
    ];
    expect(lastSessionSeeds(rows).map((t) => t['key'])).toEqual(['c|3', 'b|2', 'a|1']);
  });

  it('a like or save without a play cannot stand in for songs actually heard last session', () => {
    const rows = [
      row('played|1', 'complete', T - 90, { session: 's1' }),
      row('liked-not-played|2', 'like', T - 30, { session: 's1' }),
      row('saved-not-played|3', 'save', T - 10, { session: 's1' }),
    ];
    expect(lastSessionSeeds(rows).map((t) => t['key'])).toEqual(['played|1']);
  });

  it('a song whose last word was a skip is left out — the listener steered away', () => {
    const rows = [
      row('liked|1', 'complete', T - 100),
      row('skipped|2', 'complete', T - 60),
      row('skipped|2', 'skip', T - 30),
    ];
    expect(lastSessionSeeds(rows).map((t) => t['key'])).toEqual(['liked|1']);
  });

  it('half a song heard counts; a brief partial does not', () => {
    const rows = [
      row('half|1', 'partial', T - 60, { coverage: 0.6 }),
      row('brief|2', 'partial', T - 30, { coverage: 0.1 }),
    ];
    expect(lastSessionSeeds(rows).map((t) => t['key'])).toEqual(['half|1']);
  });

  it('recorded session ids beat the gap rule when both sides carry one', () => {
    const rows = [
      row('other|1', 'complete', T - 100, { session: 's1' }), // interleaved row from another session's late write
      row('mine|2', 'complete', T - 90, { session: 's2' }),
      row('mine|3', 'complete', T - 10, { session: 's2' }),
    ];
    expect(lastSessionSeeds(rows).map((t) => t['key'])).toEqual(['mine|3', 'mine|2']);
  });

  it('caps at five, dedupes replays, and skips rows without a stored track', () => {
    const rows = [
      row('bare|0', 'complete', T - 70, { track: null }),
      ...Array.from({ length: 8 }, (_, i) => row(`s|${i}`, 'complete', T - 60 + i)),
      row('s|7', 'replay', T + 1),
    ];
    const out = lastSessionSeeds(rows).map((t) => t['key']);
    expect(out).toHaveLength(LAST_SESSION_SEEDS_MAX);
    expect(new Set(out).size).toBe(out.length);
    expect(out[0]).toBe('s|7');
    expect(out).not.toContain('bare|0');
  });

  it('with no plays at all there is nothing to lead with', () => {
    expect(lastSessionSeeds([])).toEqual([]);
    expect(lastSessionSeeds([row('x|1', 'impression', T)])).toEqual([]);
  });
});

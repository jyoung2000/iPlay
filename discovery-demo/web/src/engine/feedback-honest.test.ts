/**
 * FEEDBACK-HONEST-001 (audit follow-up, 2026-11-30): four things the v2 reading of listening history got wrong, all
 * of them mirrored in the Python engine (`server/airwave_discovery/engine.py`) and tested in both runtimes.
 *
 *  1. `partial` — a song the listener heard a good part of before pressing Next — had NO weight at all, so the most
 *     common honest outcome of listening taught the ranking nothing. It now counts, weakly (1.0, below an imported
 *     play's 1.5), scaled by how much was really heard.
 *  2. A `partial` did not end a skip streak, so a song heard two thirds through could still earn the 30-day rest.
 *  3. Positives collapse per song-day (first full, second half, third ignored) but SKIPS did not, so a song that
 *     kept resurfacing in one sitting could be rested for thirty days by one mood.
 *  4. `origin` was written on every event and read by nothing: a song the listener went and chose themselves
 *     counted exactly as much as one autoplay handed them.
 */
import { describe, expect, it } from 'vitest';
import { buildFeedback2 } from './engine';
import { FEEDBACK_WEIGHTS } from './config';

const DAY = 86400;
const now = 1_700_000_000;
let n = 0;
const ev = (over: Record<string, unknown>) => ({
  event_id: `e${++n}`, key: 'deezer:1', kind: 'complete', artist: 'OsamaSon', ts: now - 60, ...over,
} as never);

describe('the v2 reading of listening history is honest (FEEDBACK-HONEST-001)', () => {
  it('a song heard most of the way through teaches something, weakly', () => {
    expect(FEEDBACK_WEIGHTS['partial']).toBeGreaterThan(0);
    expect(FEEDBACK_WEIGHTS['partial']!).toBeLessThan(FEEDBACK_WEIGHTS['qualified']!);
    const heard = buildFeedback2([ev({ kind: 'partial', duration: 170, coverage: 130 })], now);
    const barely = buildFeedback2([ev({ kind: 'partial', key: 'deezer:2', duration: 170, coverage: 20 })], now);
    expect(heard.track['deezer:1']!).toBeGreaterThan(0);
    expect(heard.track['deezer:1']!).toBeGreaterThan(barely.track['deezer:2']!);
    expect(heard.track['deezer:1']!).toBeLessThan(buildFeedback2([ev({ key: 'deezer:3', duration: 170, coverage: 170 })], now).track['deezer:3']!);
  });

  it('an imported play with a short known coverage is scaled like any other listen', () => {
    const full = buildFeedback2([ev({ kind: 'qualified', confidence: 1, duration: 170, coverage: 170 })], now);
    const third = buildFeedback2([ev({ kind: 'qualified', key: 'deezer:2', confidence: 1, duration: 170, coverage: 55 })], now);
    expect(third.track['deezer:2']!).toBeLessThan(full.track['deezer:1']!);
  });

  it('hearing most of a song ends a skip streak, like any other renewed interest', () => {
    const rows = [
      ev({ kind: 'skip', ts: now - 5 * DAY }),
      ev({ kind: 'skip', ts: now - 4 * DAY }),
      ev({ kind: 'partial', ts: now - 3 * DAY, duration: 170, coverage: 120 }),
      ev({ kind: 'skip', ts: now - 2 * DAY }),
    ];
    expect(buildFeedback2(rows, now).excluded.has('deezer:1')).toBe(false);
  });

  it('three skips of one song in a single sitting do not rest it for a month', () => {
    const sameDay = [
      ev({ kind: 'skip', ts: now - 3600 }),
      ev({ kind: 'skip', ts: now - 2400 }),
      ev({ kind: 'skip', ts: now - 1200 }),
    ];
    expect(buildFeedback2(sameDay, now).excluded.has('deezer:1')).toBe(false);
  });

  it('but three skips on three different days still rest it', () => {
    const spread = [
      ev({ kind: 'skip', ts: now - 3 * DAY }),
      ev({ kind: 'skip', ts: now - 2 * DAY }),
      ev({ kind: 'skip', ts: now - 1 * DAY }),
    ];
    expect(buildFeedback2(spread, now).excluded.has('deezer:1')).toBe(true);
  });

  it('a song the listener went and chose counts for more than one autoplay handed them', () => {
    const chosen = buildFeedback2([ev({ origin: 'explicit', duration: 170, coverage: 170 })], now);
    const given = buildFeedback2([ev({ key: 'deezer:2', origin: 'queue', duration: 170, coverage: 170 })], now);
    const unknown = buildFeedback2([ev({ key: 'deezer:3', duration: 170, coverage: 170 })], now);
    expect(chosen.track['deezer:1']!).toBeGreaterThan(given.track['deezer:2']!);
    // An event with no origin is read as it always was, so stored history does not change meaning.
    expect(unknown.track['deezer:3']!).toBeCloseTo(given.track['deezer:2']!, 9);
    // A skip of a song the listener chose themselves is not louder than any other skip.
    const skipChosen = buildFeedback2([ev({ key: 'deezer:4', kind: 'skip', origin: 'explicit' })], now);
    const skipGiven = buildFeedback2([ev({ key: 'deezer:5', kind: 'skip', origin: 'queue' })], now);
    expect(skipChosen.track['deezer:4']!).toBeCloseTo(skipGiven.track['deezer:5']!, 9);
  });

  it('an imported play is never treated as a song the listener chose in the app', () => {
    const imported = buildFeedback2([ev({ kind: 'qualified', origin: 'import:spotify', confidence: 1 })], now);
    const plain = buildFeedback2([ev({ key: 'deezer:2', kind: 'qualified', origin: null, confidence: 1 })], now);
    expect(imported.track['deezer:1']!).toBeCloseTo(plain.track['deezer:2']!, 9);
  });
});

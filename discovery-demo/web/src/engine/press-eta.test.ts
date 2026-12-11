// PRESS-PROGRESS-001 (owner, 2026-12-10): "a progress bar that accurately updates and gives the user a real expectation
// of how long it will take to find the 50 songs".
//
// Songs arrive in whole passes, not smoothly, so the estimate comes from what finished passes actually cost. Before one
// has finished there is nothing honest to say, and the answer is null rather than a made-up number.
import { describe, expect, it } from 'vitest';
import { pressEta, PRESS_ETA_MAX_S, PRESS_ETA_MIN_S } from './discovery';

describe('how long the rest of a press should take (PRESS-PROGRESS-001)', () => {
  it('says nothing until a pass has finished', () => {
    expect(pressEta({ added: 0, target: 50, passSecs: [] })).toBeNull();
    expect(pressEta({ added: 12, target: 50, passSecs: [] })).toBeNull();
  });

  it('predicts the rest from the pass that just finished', () => {
    // One pass: 20 songs in 15 seconds, 30 to go — that is two more passes at the rate it just managed.
    expect(pressEta({ added: 20, target: 50, passSecs: [15] })).toBe(30);
  });

  it('stops charging for time the pass in flight has already spent', () => {
    const cold = pressEta({ added: 20, target: 50, passSecs: [15] }) as number;
    const warm = pressEta({ added: 20, target: 50, passSecs: [15], passElapsedS: 10 }) as number;
    expect(warm).toBeLessThan(cold);
    expect(warm).toBeGreaterThanOrEqual(PRESS_ETA_MIN_S);
  });

  it('is zero the moment the fifty are in, and never negative', () => {
    expect(pressEta({ added: 50, target: 50, passSecs: [15, 14] })).toBe(0);
    expect(pressEta({ added: 74, target: 50, passSecs: [15, 14] })).toBe(0);
  });

  it('gets shorter as songs arrive, rather than drifting', () => {
    const early = pressEta({ added: 12, target: 50, passSecs: [18] }) as number;
    const later = pressEta({ added: 30, target: 50, passSecs: [18, 16] }) as number;
    expect(later).toBeLessThan(early);
  });

  it('a pass that brought nothing is not a promise of a quick finish', () => {
    // Nothing came in, so there is no rate to divide by: no estimate rather than an infinite one.
    expect(pressEta({ added: 0, target: 50, passSecs: [12] })).toBeNull();
  });

  it('ages an on-device ETA with observed whole-press time when the count is stalled', () => {
    const early = pressEta({ added: 18, target: 50, passSecs: [10, 10, 10], elapsedS: 40 }) as number;
    const later = pressEta({ added: 18, target: 50, passSecs: [10, 10, 10], elapsedS: 60 }) as number;
    expect(early).toBe(71);
    expect(later).toBe(107);
    expect(later).toBeGreaterThan(early);
  });

  it('re-estimates down as songs arrive after a slow start', () => {
    const early = pressEta({ added: 18, target: 50, passSecs: [10], elapsedS: 40 }) as number;
    const later = pressEta({ added: 27, target: 50, passSecs: [10, 10, 10, 10], elapsedS: 70 }) as number;
    expect(later).toBeLessThan(early);
  });

  it('never promises less than a few seconds or more than thirty minutes', () => {
    expect(pressEta({ added: 49, target: 50, passSecs: [90] })).toBeGreaterThanOrEqual(PRESS_ETA_MIN_S);
    expect(pressEta({ added: 1, target: 50, passSecs: [120] })).toBe(PRESS_ETA_MAX_S);
  });
});

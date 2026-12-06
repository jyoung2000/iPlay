/**
 * UNOFFICIAL-SONGS-001: the reserved place — a run that found unofficial candidates but chose none
 * keeps one, so a leak or a mashup is not lost to a batch made entirely of catalogue songs. Pure
 * function; no store, no network.
 */
import { describe, expect, it } from 'vitest';
import { reserveUnofficial } from './unofficial';

const s = (key: string, final: number, unofficial = false, extra: Record<string, unknown> = {}) => ({ track: { key, unofficial, ...extra }, final });
const keys = (xs: ReturnType<typeof s>[]) => xs.map((x) => x.track.key);

describe('reserveUnofficial', () => {
  it('puts the best unofficial candidate in place of the lowest-ranked chosen song', () => {
    const chosen = [s('a', 0.9), s('b', 0.5), s('c', 0.7)];
    const scored = [...chosen, s('u1', 0.6, true), s('u2', 0.8, true)];
    const out = reserveUnofficial(chosen, scored, 5);
    expect(out).toHaveLength(3);
    expect(keys(out)).toContain('u2');
    expect(keys(out)).not.toContain('b');
    expect(keys(out)).not.toContain('u1'); // only one place for a batch of five
  });

  it('leaves a batch that already holds an unofficial song alone', () => {
    const chosen = [s('a', 0.9), s('u9', 0.5, true)];
    const scored = [...chosen, s('u1', 0.8, true)];
    expect(reserveUnofficial(chosen, scored, 5)).toEqual(chosen);
  });

  it('never adds a key the batch already holds', () => {
    const chosen = [s('a', 0.9), s('b', 0.5)];
    const scored = [...chosen, s('a', 0.8, true)]; // same key as a chosen song
    expect(reserveUnofficial(chosen, scored, 5)).toEqual(chosen);
  });

  it('never displaces a song the listener added by hand (QUEUE-ADD-001)', () => {
    const chosen = [s('manual', 0.1, false, { added: true }), s('b', 0.5)];
    const scored = [...chosen, s('u1', 0.8, true)];
    const out = reserveUnofficial(chosen, scored, 5);
    expect(keys(out)).toContain('manual');
    expect(keys(out)).toContain('u1');
    expect(keys(out)).not.toContain('b'); // the lowest movable song made way instead
  });

  it('reserves one place per five songs of the batch', () => {
    const chosen = [s('a', 0.9), s('b', 0.5), s('c', 0.7), s('d', 0.4), s('e', 0.3)];
    const scored = [...chosen, s('u1', 0.6, true), s('u2', 0.8, true), s('u3', 0.55, true)];
    const out = reserveUnofficial(chosen, scored, 10);
    expect(keys(out)).toContain('u2');
    expect(keys(out)).toContain('u1');
    expect(keys(out)).not.toContain('u3'); // two places for a batch of ten
    expect(keys(out)).not.toContain('e');
    expect(keys(out)).not.toContain('d');
  });

  it('changes nothing without unofficial candidates or a batch', () => {
    const chosen = [s('a', 0.9), s('b', 0.5)];
    expect(reserveUnofficial(chosen, [...chosen, s('c', 0.7)], 5)).toEqual(chosen);
    expect(reserveUnofficial(chosen, [...chosen, s('u1', 0.8, true)], 0)).toEqual(chosen);
    expect(reserveUnofficial([], [s('u1', 0.8, true)], 5)).toEqual([]);
  });
});

// ERA-FIT-001 (owner, 2026-11-30): "finding artist in the similar genre niche, time period and size" — discovery
// should match the TIME PERIOD of the music the listener plays, not only its genre and its artists' size.
// Release years below are the real ones: Illmatic 1994, Ready to Die 1994, The Infamous 1995, Reasonable Doubt 1996,
// Moment of Truth 1998, Black Star 1998; modern rage: Playboi Carti's Whole Lotta Red 2020, Nettspend 2024.
import { describe, expect, it } from 'vitest';
import { ERA_FLOOR, ERA_MIN_PAD, eraBand, eraFit, releaseYear } from './era';

describe('the time period a listener plays (ERA-FIT-001)', () => {
  it('reads a release year at every precision the services give, and nothing else', () => {
    expect(releaseYear({ date: '1994-04-19', precision: 'day' })).toBe(1994);
    expect(releaseYear({ date: '1998-03', precision: 'month' })).toBe(1998);
    // A year-only release is the common case for older catalogue records; `freshness` ignores it, the era must not.
    expect(releaseYear({ date: '1996', precision: 'year' })).toBe(1996);
    expect(releaseYear(null)).toBeNull();
    expect(releaseYear({ date: 'soon', precision: 'year' })).toBeNull();
    expect(releaseYear({ date: '1312', precision: 'year' })).toBeNull();
  });

  it('the band is the middle of the listener’s own years, widened by how far they spread', () => {
    const tight = eraBand([1994, 1995, 1996, 1998]);
    expect(tight?.center).toBe(1995.5);
    // Four years of tolerance either side even for one era, so an album reissued a year later is not a mismatch.
    expect(tight?.from).toBe(1994.75 - ERA_MIN_PAD);
    expect(tight?.to).toBe(1996.5 + ERA_MIN_PAD);
    expect(tight?.evidence).toBe(4);
    const wide = eraBand([1975, 1988, 1999, 2012, 2024]);
    expect(wide?.center).toBe(1999);
    // A listener of every decade ends up with a band that covers them all.
    expect(wide!.to - wide!.from).toBeGreaterThan(50);
  });

  it('knows nothing from no years at all', () => {
    expect(eraBand([])).toBeNull();
    expect(eraBand([null, undefined])).toBeNull();
  });

  it('keeps the listener’s own period at full weight', () => {
    const band = eraBand([1994, 1995, 1996, 1998])!;
    for (const y of [1994, 1995, 1996, 1998, 1991, 1999]) expect(eraFit(y, band)).toBe(1);
  });

  it('pushes a brand-new song down for a listener of nineties rap, and a sixties record too', () => {
    const band = eraBand([1994, 1995, 1996, 1998])!;
    expect(eraFit(2026, band)).toBeLessThan(0.4);
    expect(eraFit(1965, band)).toBeLessThan(0.4);
    // Near the edge of the band it is a nudge, not a veto: 2006 is a decade out, not another world.
    const near = eraFit(2006, band)!;
    expect(near).toBeGreaterThan(0.45);
    expect(near).toBeLessThan(1);
  });

  it('never removes a song for its year alone', () => {
    const band = eraBand([1994, 1995, 1996, 1998])!;
    expect(eraFit(1920, band)).toBe(ERA_FLOOR);
    expect(ERA_FLOOR).toBeGreaterThan(0);
  });

  it('a listener who plays every decade is not told what period to like', () => {
    const band = eraBand([1975, 1988, 1999, 2012, 2024])!;
    expect(eraFit(2026, band)).toBeGreaterThan(0.8);
    expect(eraFit(1972, band)).toBeGreaterThan(0.8);
  });

  it('an unknown year changes nothing, and neither does an unknown band', () => {
    const band = eraBand([2020, 2024])!;
    expect(eraFit(null, band)).toBeNull();
    expect(eraFit(undefined, band)).toBeNull();
    expect(eraFit(2024, null)).toBeNull();
  });

  it('a modern listener keeps new music (a 2020s band on a 2026 song)', () => {
    const band = eraBand([2020, 2021, 2024])!;
    expect(eraFit(2026, band)).toBe(1);
    expect(eraFit(1994, band)).toBeLessThan(0.4);
  });
});

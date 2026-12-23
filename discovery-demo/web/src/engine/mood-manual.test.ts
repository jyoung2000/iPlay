// MOOD-SET-001: the listener sets, locks, unlocks or blanks the listening mood. Pure rules.
import { describe, expect, it } from 'vitest';
import { MOOD, buildMood, moodMatch, moodTags, type MoodSignal } from './mood-queue';
import { applyMoodPatch, blankMood, freezeMood, lockedMood, manualColours, manualTags, moodState, normaliseMoodGenres, readMoodManual, signalsWithManual, standingManual } from './mood-manual';
import { FAMILIES, SUBS } from './genre-table';

const fam = FAMILIES[0]!, fam2 = FAMILIES[1]!;
const sub = SUBS.find((s) => s.family === fam.slug)!, other = SUBS.find((s) => s.family === fam2.slug)!;
const now = 1_800_000_000;
const sig = (key: string, kind: MoodSignal['kind'], ts: number, s: typeof sub): MoodSignal => ({ key, kind, ts, tags: moodTags({ family: FAMILIES.find((f) => f.slug === s.family)!.name, subgenre: s.name }), vector: null });
const live = () => buildMood([sig('a', 'like', now - 60, other), sig('b', 'complete', now - 30, other)], now, { plan: 'v2' });

describe('choosing genres', () => {
  it('keeps known picker keys once, keeps selected styles alongside the family, at most twelve', () => {
    expect(normaliseMoodGenres([`sub:${sub.key}`, `family:${fam.slug}`, `family:${fam.slug}`, 'family:nope', 7, `sub:${other.key}`])).toEqual([`sub:${sub.key}`, `family:${fam.slug}`, `sub:${other.key}`]);
    expect(normaliseMoodGenres(SUBS.map((s) => `sub:${s.key}`)).length).toBe(12);
    expect(normaliseMoodGenres('x')).toEqual([]);
  });

  it('a subgenre stands for its own tag and its family, the names songs are tagged with', () => {
    const t = manualTags([`sub:${sub.key}`]);
    expect(t.mains).toEqual([`family:${fam.slug}`]);
    const song = moodTags({ family: fam.name, subgenre: sub.name });
    expect(song.subs.some((k) => t.subs.includes(k))).toBe(true);
    expect(song.mains).toContain(`family:${fam.slug}`);
  });
});

describe('set, lock, unlock, blank', () => {
  it('setting genres replaces the mood now and is not locked', () => {
    const m = applyMoodPatch(null, { genres: [`sub:${sub.key}`] }, live(), now)!;
    expect(m).toMatchObject({ genres: [`sub:${sub.key}`], locked: false, blank: false, since: now });
    const mood = buildMood(signalsWithManual([sig('old', 'like', now - 300, other), sig('new', 'complete', now + 5, other)], m), now + 10, { plan: 'v2' });
    expect(mood.pos.mains.get(`family:${fam.slug}`)).toBeGreaterThan(mood.pos.mains.get(`family:${fam2.slug}`) ?? 0); // the choice leads
    expect(mood.pos.mains.has(`family:${fam2.slug}`)).toBe(true); // listening since still counts
    expect(mood.confidence).toBeGreaterThanOrEqual(0.5);
    expect(moodState(m, mood).mode).toBe('set');
  });

  it('a set mood fades back to listening: it stands for as long as the mood remembers anything', () => {
    const m = applyMoodPatch(null, { genres: [`family:${fam.slug}`] }, live(), now)!;
    expect(standingManual(m, now + MOOD.maxAgeS)).toBe(m);
    expect(standingManual(m, now + MOOD.maxAgeS + 1)).toBeNull();
    expect(standingManual({ ...m, locked: true }, now + 10 * MOOD.maxAgeS)).not.toBeNull();
  });

  it('a locked mood is exactly the chosen genres whatever is heard', () => {
    const m = applyMoodPatch(null, { genres: [`sub:${sub.key}`], locked: true }, live(), now)!;
    const mood = lockedMood(m, live(), 'v2');
    expect([...mood.pos.mains.keys()]).toEqual([`family:${fam.slug}`]);
    expect(mood.confidence).toBe(1);
    expect(mood.active).toBeGreaterThan(0);
    expect(moodMatch({ key: 'x', tags: moodTags({ family: fam.name, subgenre: sub.name }), vector: null }, mood).m).toBe(1);
    expect(moodMatch({ key: 'y', tags: moodTags({ family: fam2.name, subgenre: other.name }), vector: null }, mood).m).toBe(0);
    expect(moodState(m, mood)).toMatchObject({ mode: 'locked', locked: true, blank: false });
    expect(moodState(m, mood).genres[0]).toMatchObject({ key: `sub:${sub.key}` });
  });

  it('Lock with nothing chosen keeps the mood as it stands; with no mood it locks blank', () => {
    const m = applyMoodPatch(null, { locked: true }, live(), now)!;
    expect(m.frozen?.mains[0]?.[0]).toBe(`family:${fam2.slug}`);
    expect(m).toMatchObject({ locked: true, blank: false, genres: [] });
    expect([...lockedMood(m, blankMood('v2'), 'v2').pos.mains.keys()]).toEqual([`family:${fam2.slug}`]);
    const none = applyMoodPatch(null, { locked: true }, blankMood('v2'), now)!;
    expect(none).toMatchObject({ locked: true, blank: true, frozen: null });
    expect(freezeMood(blankMood('v2'))).toBeNull();
  });

  it('a blank locked mood has nothing in it and stays that way', () => {
    const m = applyMoodPatch(null, { blank: true, locked: true }, live(), now)!;
    const mood = lockedMood(m, live(), 'v2');
    expect(mood.pos.weight).toBe(0);
    expect(mood.neg.weight).toBe(0);
    expect(moodState(m, mood)).toMatchObject({ mode: 'locked', blank: true, leading: [], confidence: 0 });
  });

  it('a blank mood that is not locked is a fresh start: earlier listening no longer counts', () => {
    const m = applyMoodPatch(null, { genres: [] }, live(), now)!;
    expect(m).toMatchObject({ blank: true, locked: false });
    expect(signalsWithManual([sig('old', 'like', now - 60, other), sig('new', 'like', now + 60, sub)], m).map((s) => s.key)).toEqual(['new']);
  });

  it('unlocking keeps chosen genres as a starting point from now; a frozen or blank lock goes back to listening', () => {
    const locked = applyMoodPatch(null, { genres: [`family:${fam.slug}`], locked: true }, live(), now)!;
    expect(applyMoodPatch(locked, { locked: false }, live(), now + 500)).toMatchObject({ locked: false, since: now + 500, genres: [`family:${fam.slug}`] });
    expect(applyMoodPatch(applyMoodPatch(null, { locked: true }, live(), now), { locked: false }, live(), now + 1)).toBeNull();
    expect(applyMoodPatch(applyMoodPatch(null, { blank: true, locked: true }, live(), now), { locked: false }, live(), now + 1)).toBeNull();
    expect(applyMoodPatch(locked, { auto: true }, live(), now)).toBeNull();
    expect(applyMoodPatch(locked, { genres: [], blank: true, locked: false }, live(), now + 1))
      .toEqual({ genres: [], locked: false, blank: true, since: now + 1, frozen: null });
  });

  it('new genres keep the lock that was on', () => {
    const locked = applyMoodPatch(null, { genres: [`family:${fam.slug}`], locked: true }, live(), now)!;
    expect(applyMoodPatch(locked, { genres: [`family:${fam2.slug}`] }, live(), now + 9)).toMatchObject({ locked: true, genres: [`family:${fam2.slug}`], since: now + 9 });
  });
});

describe('storage and discovery', () => {
  it('reads back only what it wrote', () => {
    const m = applyMoodPatch(null, { locked: true }, live(), now)!;
    expect(readMoodManual(JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(readMoodManual({ genres: ['family:nope'], locked: 'yes', since: 'x' })).toBeNull();
    expect(readMoodManual({ genres: ['family:nope', `family:${fam.slug}`], locked: 1, since: 5, blank: true })).toEqual({ genres: [`family:${fam.slug}`], locked: false, blank: false, since: 5, frozen: null });
    expect(readMoodManual(null)).toBeNull();
  });

  it('chosen genres lead the colours discovery asks the services for', () => {
    const c = manualColours([`family:${fam.slug}`, `sub:${sub.key}`], 0.8);
    expect(c.map((x) => x.name)).toEqual([fam.slug, sub.key]);
    expect(c.every((x) => x.score > 0.8)).toBe(true);
    expect(c[0]!.score).toBeGreaterThan(c[1]!.score);
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendDiscovery, appendFillPhase, LISTENING_LOW_WATER, needsListeningDiscovery, newDiscoveryTracks } from './discovery';

const track = (key: string) => ({ key, title: key, artists: [key], duration: 180 });
const item = (key: string) => ({ track: track(key), rank: 1 });
const keys = (xs: { track: { key: string } }[]) => xs.map((x) => x.track.key);

// QUEUE-FILL-KEEP-001 (owner, 2026-12-13: "the queue changes on android apk when i scroll down and come back up,
// ensure the now playing discover queue keeps continuity"). Measured on the emulator: a Find new music press showed
// 17 provisional rows, its metadata phase then took 4 of them away, and its final phase swapped 23 rows for 23
// others. A row a run has shown is the listener's now; a later phase of the same run may add rows and refresh the
// ones shown, never take them away or move them.
describe('QUEUE-FILL-KEEP-001: a later phase of one run keeps every row the run has shown', () => {
  const stored = [item('q1'), item('q2')];
  it('the first phase appends like any batch', () => {
    expect(keys(appendFillPhase(stored, [], [item('a'), item('b')], 5))).toEqual(['q1', 'q2', 'a', 'b']);
  });
  it('a later phase that chose differently keeps the shown rows in place and adds its own new rows after them', () => {
    const shown = appendFillPhase(stored, [], [item('a'), item('b'), item('c')], 5);
    const later = appendFillPhase(stored, shown, [item('c'), item('d'), item('a'), item('e')], 5);
    expect(keys(later)).toEqual(['q1', 'q2', 'a', 'b', 'c', 'd', 'e']);
    expect(later.map((x) => x.rank)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it('a shown row chosen again takes the later phase\'s data (genres, reasons) without moving', () => {
    const shown = appendFillPhase(stored, [], [item('a'), item('b')], 5);
    const richer = { ...item('b'), reasons: ['louder'], track: { ...track('b'), tags: ['Rap and Hip Hop'] } };
    const later = appendFillPhase(stored, shown, [richer], 5);
    expect(keys(later)).toEqual(['q1', 'q2', 'a', 'b']);
    expect(later[3]).toMatchObject({ reasons: ['louder'], rank: 4, track: { tags: ['Rap and Hip Hop'] } });
  });
  // DISCOVER-LEAN-001: measured on the emulator, 103 of 153 queue rows had no factors, release date or genre. They
  // were first-wave rows the later phases did not choose again, so they kept the first wave's blank copy for good.
  it('a shown row NOT chosen again still takes the later phase\'s reading of it from `refresh`', () => {
    const shown = appendFillPhase(stored, [], [item('a'), item('b')], 5);
    const scoredA = { ...item('a'), factors: { age: 0.4 }, track: { ...track('a'), release: { date: '1998-10-30' } } };
    const later = appendFillPhase(stored, shown, [item('c')], 5, { refresh: [scoredA, item('zz')] });
    expect(keys(later)).toEqual(['q1', 'q2', 'a', 'b', 'c']);
    expect(later[2]).toMatchObject({ rank: 3, factors: { age: 0.4 }, track: { release: { date: '1998-10-30' } } });
    expect(later[3]).toMatchObject({ rank: 4, track: { key: 'b' } });
  });
  it('a row in the batch wins over its `refresh` copy', () => {
    const shown = appendFillPhase(stored, [], [item('a')], 5);
    const with_ = (reasons: string[]) => ({ ...item('a'), reasons });
    const later = appendFillPhase(stored, shown, [with_(['chosen'])], 5, { refresh: [with_(['scored'])] });
    expect(later[2]).toMatchObject({ reasons: ['chosen'] });
  });
  it('the run as a whole still adds at most the limit', () => {
    const shown = appendFillPhase(stored, [], [item('a'), item('b'), item('c')], 4);
    const later = appendFillPhase(stored, shown, [item('d'), item('e'), item('f')], 4);
    expect(keys(later)).toEqual(['q1', 'q2', 'a', 'b', 'c', 'd']);
  });
  it('rows the listener removed from the stored queue meanwhile are not brought back by the run that showed them', () => {
    // The page shows the run's rows; the store is what Clear / X / a playlist load wrote since. Only the store's rows
    // plus the run's own additions survive, never a row the run showed that was then taken out of the store.
    const shown = appendFillPhase(stored, [], [item('a'), item('b')], 5);
    const later = appendFillPhase([item('q2')], shown, [item('c')], 5, { before: stored });
    expect(keys(later)).toEqual(['q2', 'a', 'b', 'c']);
  });
  it('a shown row the listener cleared or heard since is not kept either', () => {
    const shown = appendFillPhase(stored, [], [item('a'), item('b')], 5);
    const later = appendFillPhase(stored, shown, [item('c')], 5, { before: stored, drop: (x) => x.track.key === 'a' });
    expect(keys(later)).toEqual(['q1', 'q2', 'b', 'c']);
  });
  it('a chained pass whose earlier rows are already stored adds only what is new', () => {
    const pass1 = appendFillPhase(stored, [], [item('a'), item('b')], 5);
    // the first pass landed in the store; the second pass starts from it with the first pass's result still on the job
    const pass2 = appendFillPhase(pass1, pass1, [item('c')], 5);
    expect(keys(pass2)).toEqual(['q1', 'q2', 'a', 'b', 'c']);
  });
});

describe('DISCOVERY-001: one maximum for each search or listening batch', () => {
  it('keeps every existing song when the limit is reduced; adds at most the new limit', () => {
    const old = Array.from({ length: 30 }, (_, i) => item(`old-${i}`));
    const incoming = Array.from({ length: 20 }, (_, i) => item(`new-${i}`));
    const next = appendDiscovery(old, incoming, 5);
    expect(next).toHaveLength(35);
    expect(next.slice(0, 30).map((x) => x.track.key)).toEqual(old.map((x) => x.track.key));
    expect(next.map((x) => x.rank)).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
    expect(old[0]?.rank).toBe(1);
  });
  it('does not spend a slot on a duplicate or the same recording from another provider', () => {
    const old = track('old');
    const alias = { ...old, key: 'alias', isrc: 'US1234567890' };
    const withIsrc = { ...old, isrc: 'US1234567890' };
    expect(
      newDiscoveryTracks([old, alias, track('new'), track('new')], [withIsrc]).map((t) => t.key),
    ).toEqual(['new']);
    expect(
      appendDiscovery([item('old')], [item('old'), item('a'), item('a'), item('b')], 2).map(
        (x) => x.track.key,
      ),
    ).toEqual(['old', 'a', 'b']);
  });
  it('returns fewer if there are fewer unique matches; empty answers preserve the list', () => {
    expect(appendDiscovery([item('old')], [item('a')], 60)).toHaveLength(2);
    expect(appendDiscovery([item('old')], [], 5)).toEqual([item('old')]);
  });
  // QUEUE-KEEP-DISCOVER-001 (owner, 2026-11-20): "ensure the discover now playing queue keeps finding new songs".
  // A skip is listening too (skipping through a queue used to never top it up), and topping up starts at five songs
  // left so a discovery run (30-60 s) finishes before the queue runs dry.
  it('tops up after a finished or skipped song once five or fewer songs are left', () => {
    expect(LISTENING_LOW_WATER).toBe(5);
    for (const kind of ['complete', 'skip']) {
      expect(needsListeningDiscovery(true, kind, true, 5)).toBe(true);
      expect(needsListeningDiscovery(true, kind, true, 0)).toBe(true);
      expect(needsListeningDiscovery(true, kind, true, 6)).toBe(false);
      expect(needsListeningDiscovery(false, kind, true, 0)).toBe(false);
      expect(needsListeningDiscovery(true, kind, false, 0)).toBe(false);
    }
    for (const kind of ['replay', 'pause', 'seek', 'like'])
      expect(needsListeningDiscovery(true, kind, true, 0)).toBe(false);
  });
  it('the page asks after a skip as well as after a finished song', () => {
    const app = readFileSync(resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
    // WP3 (A3): a Next press mid-song (partial) asks as well.
    expect(app).toMatch(/if \(sample \|\| !result \|\| customActive\.current \|\| discoveryStarting\.current \|\| similarRef\.current \|\| \(kind !== 'complete' && kind !== 'skip' && kind !== 'partial'\)\) return;/);
  });
});

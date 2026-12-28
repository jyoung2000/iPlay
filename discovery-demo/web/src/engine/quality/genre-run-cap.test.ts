/**
 * Option 2 (0.20.18): same-genre runs in the mood plan are capped at about five.
 * Real buildMood / moodOrder with fixed timestamps and tags-only candidates (vector: null), as mood.quality.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { buildMood, capRuns, moodOrder, moodTags, type MoodCandidate, type MoodSignal, type MoodTags } from '../mood-queue';
import { longestRun } from './fixtures';

const NOW = 1_800_000_000;
const TAGS: Record<string, MoodTags> = {
  hiphop: moodTags({ genres: ['Rap'] }),
  electronic: moodTags({ genres: ['Electronic'] }),
  jazz: moodTags({ genres: ['Smooth jazz'] }),
  rock: moodTags({ genres: ['Rock'] }),
};
const genreOf = (key: string) => Object.keys(TAGS).find((g) => key.startsWith(g))!;
const cand = (key: string): MoodCandidate => ({ key, tags: TAGS[genreOf(key)]!, vector: null });
const sig = (key: string, kind: MoodSignal['kind'], ts: number): MoodSignal => ({ ...cand(key), kind, ts, listened: 200, duration: 200 });
const genres = (keys: string[]) => keys.map(genreOf);

// A rap-leaning listener: two starred rap songs, a starred electronic one, rap now playing.
const railSignals = (): MoodSignal[] => [sig('hiphop90', 'like', NOW - 600), sig('electronic91', 'like', NOW - 300), { ...cand('hiphop92'), kind: 'current', ts: NOW, listened: 0, duration: 200 }];

describe('option 2: same-genre runs are capped at five', () => {
  // The planner's top 12 rows are protected (owner decision): the grouped block sits after them, at row 13 on.
  const grouped = (): MoodCandidate[] => [
    ...Array.from({ length: 12 }, (_, i) => cand(`${['jazz', 'rock', 'electronic'][i % 3]}${i}`)),
    ...Array.from({ length: 8 }, (_, i) => cand(`hiphop${i}`)),
    ...Array.from({ length: 4 }, (_, i) => cand(`electronic${i + 12}`)),
    ...Array.from({ length: 4 }, (_, i) => cand(`jazz${i + 12}`)),
    ...Array.from({ length: 4 }, (_, i) => cand(`rock${i + 12}`)),
  ];

  it('a grouped rap block after the protected top 12 never runs more than five from row 13 on', () => {
    const upcoming = grouped();
    const plan = moodOrder(upcoming, buildMood(railSignals(), NOW, { plan: 'v2' }), 0.5, { version: 'v2' });
    expect(longestRun(genres(plan.order.slice(12)))).toBeLessThanOrEqual(5);
  });


  it('the cap keeps every track exactly once', () => {
    const upcoming = grouped();
    const plan = moodOrder(upcoming, buildMood(railSignals(), NOW, { plan: 'v2' }), 0.5, { version: 'v2' });
    expect([...plan.order].sort()).toEqual(upcoming.map((c) => c.key).sort());
  });

  it('control: an alternating queue already within the cap is not reordered by the cap (no mood, no churn)', () => {
    const alt = Array.from({ length: 16 }, (_, i) => cand(`${['hiphop', 'electronic', 'jazz', 'rock'][i % 4]}${i}`));
    const plan = moodOrder(alt, buildMood([], NOW, { plan: 'v2' }), 0.5, { version: 'v2' });
    expect(plan.order).toEqual(alt.map((c) => c.key));
  });

  it('a grouped twelve-song rap block after the protected top 12 never runs more than five from row 13 on, and keeps every track', () => {
    const upcoming = [
      ...Array.from({ length: 12 }, (_, i) => cand(`${['jazz', 'rock', 'electronic'][i % 3]}${i}`)),
      ...Array.from({ length: 12 }, (_, i) => cand(`hiphop${i}`)),
      ...Array.from({ length: 12 }, (_, i) => cand(`electronic${i + 12}`)),
    ];
    const plan = moodOrder(upcoming, buildMood(railSignals(), NOW, { plan: 'v2' }), 0.5, { version: 'v2' });
    expect(longestRun(genres(plan.order.slice(12)))).toBeLessThanOrEqual(5);
    expect([...plan.order].sort()).toEqual(upcoming.map((c) => c.key).sort());
  });

  describe('capRuns (unit)', () => {
    const keysOf = (cs: MoodCandidate[]) => cs.map((c) => c.key);
    const byKey = (cs: MoodCandidate[]) => new Map(cs.map((c) => [c.key, c] as const));


    it('reads each candidate once rather than scanning metadata for every tentative swap', () => {
      const cs = Array.from({ length: 72 }, (_, i) => cand(`${i < 45 ? 'hiphop' : 'rock'}${i}`));
      const table = byKey(cs);
      let reads = 0;
      const get = table.get.bind(table);
      table.get = key => { reads++; return get(key); };
      const order = capRuns(keysOf(cs), table, 12, 5);
      expect(order.slice(0, 12)).toEqual(keysOf(cs).slice(0, 12));
      expect(longestRun(genres(order.slice(12)))).toBeLessThanOrEqual(5);
      expect(reads).toBeLessThanOrEqual(cs.length);
    });

    it('preserves the minimum-excess swap and nearest tie, including adjacent and untagged partners', () => {
      // Deliberately slow independent oracle for short lists: try each swap and recount the entire result.
      function reference(keys: string[], fixed: number, limit: number) {
        const genre = (k: string) => k.split(':')[0];
        const excess = () => keys.reduce((sum, k, i) => sum + Number(i >= limit && !!genre(k) &&
          keys.slice(i - limit, i).every(x => genre(x) === genre(k))), 0);
        const swap = (p: number, q: number) => { [keys[p], keys[q]] = [keys[q]!, keys[p]!]; };
        for (;;) {
          const base = excess();
          let best = base, dist = Infinity, a = -1, b = -1;
          for (let p = Math.max(1, fixed); p < keys.length; p++) {
            const g = genre(keys[p]!);
            if (!g) continue;
            let start = p, end = p;
            while (start && genre(keys[start - 1]!) === g) start--;
            while (end + 1 < keys.length && genre(keys[end + 1]!) === g) end++;
            if (end - start < limit) continue;
            for (let q = Math.max(1, fixed); q < keys.length; q++) {
              if (genre(keys[q]!) === g) continue;
              swap(p, q);
              const cost = excess();
              swap(p, q);
              if (cost < base && (cost < best || (cost === best && Math.abs(p-q) < dist))) {
                best = cost; dist = Math.abs(p-q); a = p; b = q;
              }
            }
          }
          if (a < 0) return keys;
          swap(a, b);
        }
      }
      let seed = 23;
      const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
      for (let i = 0; i < 160; i++) {
        const keys = Array.from({length: 7 + i % 17}, (_, j) => `${['hiphop','hiphop','hiphop','rock','jazz',''][Math.floor(random()*6)]}:${j}`);
        const cs = keys.filter(k => !k.startsWith(':')).map(cand);
        const original = keys.slice();
        const fixed = i % 5, limit = [1, 2, 3, 5, 8][Math.floor(i / 5) % 5]!;
        expect(capRuns(keys, byKey(cs), fixed, limit)).toEqual(reference(original.slice(), fixed, limit));
        expect(keys).toEqual(original);
      }
    });
    it('breaks a same-genre tail that has no other genre after it', () => {
      const cs = [...Array.from({ length: 4 }, (_, i) => cand(`hiphop${i}`)), ...Array.from({ length: 8 }, (_, i) => cand(`electronic${i}`))];
      const out = capRuns(keysOf(cs), byKey(cs));
      expect(longestRun(genres(out))).toBeLessThanOrEqual(5);
      expect([...out].sort()).toEqual(keysOf(cs).sort());
    });

    it('never moves the head song, and the protected top 12 stay put when the cap is told to fix them', () => {
      const cs = [...Array.from({ length: 12 }, (_, i) => cand(`hiphop${i}`)), ...Array.from({ length: 12 }, (_, i) => cand(`electronic${i}`))];
      expect(capRuns(keysOf(cs), byKey(cs))[0]).toBe('hiphop0');
      expect(capRuns(keysOf(cs), byKey(cs), 12).slice(0, 12)).toEqual(keysOf(cs).slice(0, 12));
    });

    it('leaves a single-genre queue unchanged when no other genre exists to move in', () => {
      const cs = Array.from({ length: 10 }, (_, i) => cand(`hiphop${i}`));
      expect(capRuns(keysOf(cs), byKey(cs))).toEqual(keysOf(cs));
    });
  });

  it('missing genre metadata is never a run: untagged songs stay in engine order', () => {
    const untagged = Array.from({ length: 10 }, (_, i) => ({ key: `plain${i}`, tags: moodTags({}), vector: null }) as MoodCandidate);
    const plan = moodOrder(untagged, buildMood(railSignals(), NOW, { plan: 'v2' }), 0.5, { version: 'v2' });
    expect(plan.order).toEqual(untagged.map((c) => c.key));
  });
});

import { expect, it } from 'vitest';
import { listeningMix } from './listening-mix';
const row = (ts: number, kind: string, ...names: string[]) => ({
  ts, kind, key: 'track-' + ts, track: { tags: names.map(name => ({ name, label: name })) }
});
it('counts each classified play once, without likes, saves, skips or duplicate tags', () => {
  const mix = listeningMix([row(30, 'complete', 'rage', 'rage', 'house'), row(20, 'partial', 'rage'),
    row(18, 'like', 'jazz'), row(19, 'skip', 'rage'), row(22, 'save', 'jazz'), row(55, 'complete')]);
  expect(mix.count).toBe(2);
  expect(mix.genres.map(g => g.plays)).toEqual([1.5, 0.5]);
  expect(mix.recent.map(r => r.ts)).toEqual([20, 30]);
});
it('bounds the timeline without truncating the spectrum or following input order', () => {
  const mix = listeningMix(Array.from({length: 40}, (_, i) => row(40 - i, 'complete', i > 20 ? 'rage' : 'house')));
  expect(mix.recent).toHaveLength(16);
  expect(mix.recent[0]!.ts).toBe(25);
  expect(mix.count).toBe(40);
  expect(mix.genres.map(g => g.plays)).toEqual([21, 19]);
});

import { expect, it } from 'vitest';
import { keepTrying } from './playlist-delta';

it('a stopped playlist read cannot replace a newer phone or car snapshot', async () => {
  let resolve!: (v: string[]) => void;
  const delayed = new Promise<string[]>(r => { resolve = r; });
  const seen: string[][] = [];
  const stop = keepTrying(() => delayed, value => seen.push(value));
  stop();
  keepTrying(async () => ['current'], value => seen.push(value));
  await new Promise(r => setTimeout(r, 0));
  resolve(['stale']);
  await new Promise(r => setTimeout(r, 0));
  expect(seen).toEqual([['current']]);
});

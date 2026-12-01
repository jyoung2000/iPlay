/**
 * IMPRESSION-HYGIENE-001 (audit follow-up, 2026-11-30): impressions drive the exposure penalty ("you have been
 * shown this row five times and never played it"), and they were neither de-duplicated nor pruned except once at
 * start-up. A result list that re-rendered, or a screen reopened twice in a minute, counted as several showings and
 * pushed a song down for a week it had only been offered once; and a long session's table grew without bound.
 */
import { describe, expect, it } from 'vitest';
import { MemoryBackend, Store, IMPRESSION_DEDUPE_SECONDS } from './store';

describe('impressions count showings, not renders (IMPRESSION-HYGIENE-001)', () => {
  const at = (s: Store, ts: number, keys: string[]) => s.addImpressions(keys, ts);

  it('the same row shown twice in a few seconds is one showing', async () => {
    const s = await Store.open(new MemoryBackend());
    await at(s, 1000, ['deezer:1', 'deezer:2']);
    await at(s, 1005, ['deezer:1']);
    expect(s.impressions(0)).toEqual({ 'deezer:1': 1, 'deezer:2': 1 });
  });

  it('a genuine second showing later still counts', async () => {
    const s = await Store.open(new MemoryBackend());
    await at(s, 1000, ['deezer:1']);
    await at(s, 1000 + IMPRESSION_DEDUPE_SECONDS + 1, ['deezer:1']);
    expect(s.impressions(0)['deezer:1']).toBe(2);
  });

  it('rows older than the kept window are dropped as new ones arrive, not only at start-up', async () => {
    const s = await Store.open(new MemoryBackend());
    const old = 1_700_000_000;
    await at(s, old, ['deezer:old']);
    await at(s, old + 120 * 86400, ['deezer:new']);
    expect(s.impressions(0)).toEqual({ 'deezer:new': 1 });
  });

  it('keeps counting a row that is genuinely shown on many days', async () => {
    const s = await Store.open(new MemoryBackend());
    const base = 1_700_000_000;
    for (let d = 0; d < 5; d++) await at(s, base + d * 86400, ['deezer:1']);
    expect(s.impressions(0)['deezer:1']).toBe(5);
  });
});

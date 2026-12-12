import { expect, it, vi } from 'vitest';
import { Pipeline } from './pipeline';

it('overlaps independent seed lookups, caches only the combined answer', async () => {
  const store = { cacheGet: vi.fn(), cachePut: vi.fn() };
  let finish!: () => void;
  const dz = { findMatch: () => new Promise(resolve => { finish = () => resolve({ match: null, uncertain: [] }); }) };
  const ytm = { findMatch: vi.fn(async () => ({ match: { platform_id: 'v' } })) };
  const pipeline = new Pipeline(store as never, null as never, dz as never, ytm as never, null as never, null as never, null, null);
  const result = pipeline.profileSeed({ token: { check() {} }, sources: {} } as never, { id: 'a', provider: 'apple' });
  await Promise.resolve();
  expect(ytm.findMatch).toHaveBeenCalledOnce();
  expect(store.cachePut).not.toHaveBeenCalled();
  finish();
  expect(await result).toMatchObject({ dz: null, ytm_vid: 'v' });
  expect(store.cachePut).toHaveBeenCalledOnce();
});

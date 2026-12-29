import { expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

it('sends progress without repeating an acknowledged preview, but always sends new batches and the final queue', async () => {
  const store = await Store.open(new MemoryBackend());
  const port = { request: async () => { throw new Error('unexpected network'); } } as HttpPort;
  const api = new LocalApi({ store, port, encoder: null });
  const items = Array.from({ length: 1020 }, (_, i) => ({ track: { key: `song${i}`, title: 'Sample', tags: [] } }));
  const job = { id: 'one', started: 0, token: { cancelled: false }, phase: 'finding', progress: 'Searching',
    done: false, error: null, sources: {}, result: { items, phase: 'metadata' } };
  // Inject only the ongoing provider work; use the real route and response construction.
  (api as unknown as { jobs: Map<string, typeof job> }).jobs.set(job.id, job);
  const get = async (query = '') => (await api.handle('GET', '/api/jobs/one' + query)).body as typeof job;
  const seen = '?seenPhase=metadata&seenSize=1020';
  expect((await get()).result.items).toHaveLength(1020);
  job.progress = 'Checking';
  const progress = await get(seen);
  expect(JSON.stringify(progress).length).toBeLessThan(1024);
  expect(progress).toMatchObject({ progress: 'Checking', done: false, result: null });
  expect((await get()).result.items).toHaveLength(1020);
  expect((await get('?seenSize=1020')).result.items).toHaveLength(1020);
  job.result.phase = 'audio';
  expect((await get(seen)).result.items).toHaveLength(1020);
  job.result.phase = 'metadata';
  items.push({ track: { key: 'extra', title: 'Extra', tags: [] } });
  expect((await get(seen)).result.items).toHaveLength(1021);
  job.done = true;
  expect((await get('?seenPhase=metadata&seenSize=1021')).result.items).toHaveLength(1021);
});

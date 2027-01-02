// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueuePreparation } from './QueuePreparation';
import type { Track } from './api';
const rig = vi.hoisted(() => ({ states: new Map<string, string>(), started: [] as string[], changed: () => {}, configures: [] as { gb: number; protected_: string[]; wanted: number; parallel: number }[] }));
vi.mock('./engine/downloads', () => ({ downloadsAvailable: () => true }));
vi.mock('./engine/queue-audio', async () => {
  const { QueuePreloader } = await import('./engine/queue-preload');
  return { queueAudio: new QueuePreloader({
    configure: async (gb: number, protected_: string[], wanted: string[], parallel: number) => { rig.configures.push({ gb, protected_, wanted: wanted.length, parallel }); },
    resolve: async t => t.key,
    library: {
      subscribe: f => { rig.changed = f; return () => {}; },
      status: u => rig.states.get(u) ?? 'unknown', error: () => null,
      ensure: async u => { rig.started.push(u); rig.states.set(u, 'running'); },
    },
  }) };
});
afterEach(() => { cleanup(); rig.states.clear(); rig.started.length = 0; });
it('protects the current track and the next fifty as playback advances with a small preload setting', async () => {
  const tracks = Array.from({length:65}, (_,i)=>({key:'rolling'+i,title:'Track '+i,artist:'Test'} as Track));
  const {queueAudio} = await import('./engine/queue-audio');
  const renderQueue = (start:number) => <QueuePreparation tracks={tracks.slice(start)} parallel={1}
    preload={{target:'count',count:2}} playingKey={tracks[start]!.key} />;
  const view = render(renderQueue(0));
  const loader = queueAudio as import('./engine/queue-preload').QueuePreloader;
  const wanted = () => tracks.filter(t=>loader.cardFacts(t.key).inTarget);
  expect(wanted()).toEqual(tracks.slice(0,51));
  view.rerender(renderQueue(1));
  expect(wanted().slice(-51)).toEqual(tracks.slice(1,52));
});
it('waits for a Windows opt-in and keeps only requested downloads after opt-out', async () => {
  vi.stubGlobal('AirwaveNative', { downloads: vi.fn() });
  try {
    const { queueAudio } = await import('./engine/queue-audio');
    const tracks = ['first', 'second', 'third'].map(key => ({ key, title: key, artist: 'Test' } as Track));
    const view = render(<QueuePreparation tracks={tracks} parallel={1} />);
    await act(async () => { window.dispatchEvent(new Event('online')); await new Promise(r => setTimeout(r, 30)); });
    expect(rig.started).toEqual([]);
    view.rerender(<QueuePreparation tracks={tracks} parallel={1} windowsPreload />);
    await waitFor(() => expect(rig.started).toEqual(['first']));
    view.rerender(<QueuePreparation tracks={tracks} parallel={1} windowsPreload={false} />);
    await waitFor(() => expect(rig.configures.at(-1)?.wanted).toBe(0));
    act(() => queueAudio.downloadAll([tracks[2]!]));
    await waitFor(() => expect(rig.started).toEqual(['first', 'third']));
    act(() => { rig.states.set('third', 'ready'); rig.changed(); });
    await waitFor(() => expect(queueAudio.snapshot().bulkActive).toBe(false));
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
  } finally { vi.unstubAllGlobals(); }
});
it('starts without pressing Play and reaches far rows, drawing nothing above the player', async () => {
  const tracks = Array.from({ length: 8 }, (_, i) => ({ key: `s${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);
  // The slot count is stated rather than left to the device default, so this pins the two-at-a-time path.
  const { container } = render(<QueuePreparation tracks={tracks} parallel={2} />);
  await waitFor(() => expect(rig.started).toHaveLength(2));
  expect(container.textContent).toBe('');
  for (const t of tracks) {
    await waitFor(() => expect(rig.started).toContain(t.key));
    act(() => { rig.states.set(t.key, 'ready'); rig.changed(); });
  }
  expect(new Set(rig.started).size).toBe(8);
  expect(container.textContent).toBe('');
});

// QUEUE-CACHE-LIMIT-001 (owner, 2026-12-09): "fix the queue cache problem". The queue-audio storage limit is a
// Settings value, so it must reach the shell as soon as the app knows it — with nothing playing, which is exactly
// when the queue is preloading. It was only stated by the player while a song played, so a raised limit stayed at
// the shell's old size and songs were refused as "Cache full · Raise the cache limit".
it('states the queue-cache size with nothing playing, and again when the listener moves it', async () => {
  const tracks = Array.from({ length: 3 }, (_, i) => ({ key: `s${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);
  const { rerender } = render(<QueuePreparation tracks={tracks} parallel={2} cacheGb={1} />);
  await waitFor(() => expect(rig.configures.some((c) => c.gb === 1)).toBe(true));
  rerender(<QueuePreparation tracks={tracks} parallel={2} cacheGb={9} />);
  await waitFor(() => expect(rig.configures.some((c) => c.gb === 9)).toBe(true));
  // No song was ever played in this test: `started` holds background prefetch only, and the size still arrived.
  expect(rig.configures.at(-1)!.gb).toBe(9);
});
it('says nothing about the size when the page has not loaded settings yet', async () => {
  rig.configures.length = 0;
  const tracks = [{ key: 's0', title: 'Song', artist: 'Test' } as Track];
  render(<QueuePreparation tracks={tracks} parallel={2} />);
  await waitFor(() => expect(rig.started.length).toBeGreaterThan(0));
  expect(rig.configures.some((c) => c.gb === 0 || Number.isNaN(c.gb))).toBe(false);
});

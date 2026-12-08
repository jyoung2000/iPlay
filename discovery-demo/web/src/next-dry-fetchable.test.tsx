// @vitest-environment happy-dom
/**
 * AA-NEXT-DRY-001 parity (owner, 2026-11-30: "ensure queue and player status is on parity with android and Android
 * auto"). The Android engine answers a Next press that found no downloaded song by STREAMING an unheard one that is
 * still downloading (PlayQueue.advanceFetchable, called from EnginePlayer.queueSkip and the owed-Next path), and the
 * car's published timeline keeps one window ahead so the control stays live (PlayQueue.roundTimeline keepNext).
 *
 * The shared web engine drives the Windows app and the phone's foreground page, and it only ever stepped over songs
 * whose whole file is already held (`readyFilter`). So once the round's downloaded songs had played, Next went dead on
 * Windows while Android moved on: the exact divergence this file pins.
 *
 * Automatic advance reaches those songs too since QUEUE-PLAY-ALL-001 (see queue-plays-all-app.test.tsx); it still
 * prefers songs already held (SHUFFLE-STAY-001 / SEAMLESS-NEXT-001). This file is about the Next press.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RecItem, RecResult, Track } from './api';
import { api } from './api';
import { App } from './App';
import { resetShuffleNextForTests } from './util';

const letters = 'abcdef'.split('');
const tracks = letters.map((key, i) => ({ key, title: key.toUpperCase(), artists: [`Artist ${i}`], provider: 'deezer', platform_id: key, preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} } as unknown as RecItem));

/** Only 'a' is held in full; the rest are the top-up still downloading (a source exists, so they can be streamed). */
const ready = new Set(['a']);
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => true, useDownloads: () => ({ on: false, activeCount: 0, jobs: [], downloadTrack: () => undefined }) }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: () => () => {}, expiredKeys: () => new Set<string>(), cardOf: () => ({ state: 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: (t: Track) => ready.has(t.key), readyUrl: () => null, sourceHint: () => null,
  look: async () => undefined,
} }));
vi.mock('./QueuePreparation', () => ({ QueuePreparation: () => null }));
/** The native session the phone's lock screen and Android Auto read; the test watches what the page publishes. */
const pushed: { canNext?: boolean; canPrev?: boolean }[] = [];
vi.mock('./engine/media-native', async orig => ({ ...await orig<typeof import('./engine/media-native')>(),
  mediaNativeAvailable: () => true,
  pushMediaState: (p: { canNext?: boolean }) => { pushed.push(p); },
  pushMediaLibrary: () => undefined, pushMediaTracks: () => undefined, setMediaHandlers: () => undefined,
  installMediaCommands: () => undefined, pushSourceUpdates: () => undefined, pushQueueTopUp: () => undefined,
  pushCarUnsaved: () => undefined,
}));
vi.mock('./ListDownloadBar', () => ({ ListDownloadBar: () => null, ListDownloadButton: () => null, ListFolderButton: () => null, ListLoadedNote: () => null }));
vi.mock('./api', async orig => {
  const real = await orig<typeof import('./api')>();
  return { ...real, api: { ...real.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {}, events: 0, taste: null }), last: vi.fn(),
    playlists: vi.fn().mockResolvedValue({ lists: [] }), saved: vi.fn().mockResolvedValue({ items: [] }),
    impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
    mood: vi.fn(() => new Promise(() => {})), feedback: vi.fn().mockResolvedValue({}),
    rerank: vi.fn().mockRejectedValue(new Error('no pool')),
  } };
});
/** The player strip, reduced to the two facts this contract is about: what plays, and whether Next is live. */
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; onNext: (manual?: boolean) => void; canNext: boolean }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="cannext">{String(p.canNext)}</output>
  <button onClick={() => p.onNext(true)} disabled={!p.canNext}>Fixture Next</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: () => null }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: () => null }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void; items?: RecItem[] }) => {
  const shown = p.items?.length ? p.items : rows;
  return <div>{shown.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}</div>;
} }));

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const current = () => screen.getByTestId('current').textContent;
const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear(); pushed.length = 0;
  ready.clear(); ready.add('a');
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: rows.length, asked: rows.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it('does not replay either loaded song while an unheard song can still be fetched', async () => {
  ready.add('b');
  localStorage.setItem('airwave.shuffle', 'on');
  render(<App />);
  await screen.findByRole('button', { name: 'Queue a' });
  click('Queue a');
  await tick();
  click('Queue b');
  await tick();
  click('Fixture Next');
  await tick();
  expect(['a', 'b'], 'a new downloaded round must not outrank an unheard fetchable song').not.toContain(current());
});

describe.each(['on', 'off'])('AA-NEXT-DRY-001 parity, shuffle %s: Next reaches a song still downloading', (mode) => {
  it('moves on to an unheard streamable song once the held ones have played, and keeps Next live', async () => {
    localStorage.setItem('airwave.shuffle', mode);
    render(<App />);
    await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Queue a' });
    await tick(0);
    click('Queue a');
    expect(current()).toBe('a');
    await tick();

    // Every downloaded song of the round has now played: the car's Next still works, so Windows' must too.
    expect(screen.getByTestId('cannext').textContent).toBe('true');
    click('Fixture Next');
    await tick();
    const after = current()!;
    expect(after, 'Next must move off the played song').not.toBe('a');
    expect(letters).toContain(after);
  });

  it('tells the phone session and the car the same thing the app\u2019s own button says', async () => {
    localStorage.setItem('airwave.shuffle', mode);
    render(<App />);
    await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Queue a' });
    await tick(0);
    click('Queue a');
    await tick();
    // The native session drives the lock screen and Android Auto. A published canNext of false there is a dead car
    // control (Media3 decides from the published state), so it must equal what the app itself offers.
    const published = pushed.filter(p => 'canNext' in p).at(-1);
    expect(published, 'the native session must have been published').toBeTruthy();
    expect(published!.canNext).toBe(screen.getByTestId('cannext').textContent === 'true');
    expect(published!.canNext).toBe(true);
  });
});

// @vitest-environment happy-dom
/**
 * Regression: playing a row from the Discover queue must not re-deal the songs still to come.
 * Browsing the queue (playing a row in the middle) keeps the tail in the order it was shown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FeedbackKind, RecItem, RecResult, Track } from './api';
import { api } from './api';
import { App } from './App';
import { resetShuffleNextForTests } from './util';

const letters = 'abcdefghijklmnop'.split('');
const tracks = letters.map((key, i) => ({ key, title: key.toUpperCase(), artists: [`Artist ${i}`], provider: 'deezer', platform_id: key, preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} } as unknown as RecItem));
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => false }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: () => () => {}, expiredKeys: () => new Set<string>(), cardOf: () => ({ state: 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: () => false, readyUrl: () => null, sourceHint: () => null,
} }));
vi.mock('./QueuePreparation', () => ({ QueuePreparation: () => null }));
vi.mock('./ListDownloadBar', () => ({ ListDownloadBar: () => null, ListDownloadButton: () => null, ListFolderButton: () => null, ListLoadedNote: () => null }));
vi.mock('./api', async orig => {
  const real = await orig<typeof import('./api')>();
  return { ...real, api: { ...real.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {}, events: 0, taste: null }), last: vi.fn(),
    playlists: vi.fn().mockResolvedValue({ lists: [] }), saved: vi.fn().mockResolvedValue({ items: [] }),
    impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
    mood: vi.fn(), feedback: vi.fn().mockResolvedValue({}),
    rerank: vi.fn().mockRejectedValue(new Error('no pool')),
  } };
});
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; upNext: { key: string }[]; onNext: (manual?: boolean) => void; canNext: boolean }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="upnext">{p.upNext.map(x => x.key).join(',')}</output>
  <button onClick={() => p.onNext(true)} disabled={!p.canNext}>Fixture Next</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: (p: { onPreview: (t: Track, listId: string) => void }) =>
  <button onClick={() => p.onPreview(tracks[3]!, 'fixture-list')}>Play saved row</button> }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: () => null }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void; onFeedback: (r: RecItem, kind: FeedbackKind) => Promise<void>; items?: RecItem[] }) => {
  const shown = p.items?.length ? p.items : rows;
  return <div>
    <output data-testid="shown">{shown.map(x => x.track.key).join(',')}</output>
    {shown.map(r => <span key={r.track.key}>
      <button onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>
    </span>)}
  </div>;
} }));

const shown = () => screen.getByTestId('shown').textContent!.split(',').filter(Boolean);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tailOf = (order: string[], playing: string) => order.slice(order.indexOf(playing) + 1);

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  localStorage.setItem('airwave.shuffle', 'on');
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: rows.length, asked: rows.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe('browsing the queue does not re-deal the songs to come', () => {
  it('playing from Saved and returning does not turn off or redeal the shuffled queue', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Queue a' });
    click('Queue a');
    const before = shown();
    const deal = localStorage.getItem('airwave.shuffle-order');
    expect(JSON.parse(deal!).order.length).toBeGreaterThan(4);
    click('Playlist');
    fireEvent.click(await screen.findByRole('button', { name: 'Play saved row' }));
    expect(screen.getByTestId('current').textContent).toBe('d');
    click('Discover');
    expect(localStorage.getItem('airwave.shuffle-order')).toBe(deal);
    expect(shown()).toEqual(before);
    const pick = before[4]!;
    click(`Queue ${pick}`);
    expect(shown()).toEqual(before);
    expect(screen.getByTestId('current').textContent).toBe(pick);
  });

  it('resumes a cached song immediately when its paused native row is selected again', async () => {
    const native = await import('./engine/native-engine');
    native.resetEngineForTests();
    const sent: { op: string }[] = [];
    (window as unknown as { AirwaveNative?: unknown }).AirwaveNative = { engine: (json: string) => sent.push(JSON.parse(json)) };
    try {
      render(<App />);
      await screen.findByRole('button', { name: 'Queue a' });
      click('Queue a');
      (window as unknown as { __awEngine: (json: string) => void }).__awEngine(JSON.stringify({ rev: 0, id: 'a', mediaId: 'a', playing: false, playWhenReady: false, waiting: false, positionMs: 1000, durationMs: 180000 }));
      sent.length = 0;
      click('Queue a');
      expect(sent.some(x => x.op === 'play'), 'reselecting the same paused row is a play request, not passive state restoration').toBe(true);
      (window as unknown as { __awEngine: (json: string) => void }).__awEngine(JSON.stringify({ rev: 0, id: 'a', mediaId: 'a', playing: false, playWhenReady: true, ended: true, positionMs: 180000, durationMs: 180000 }));
      sent.length = 0;
      click('Queue a');
      expect(sent.some(x => x.op === 'play'), 'an ended song restarts even with pending play intent').toBe(true);
    } finally {
      delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
      native.resetEngineForTests();
    }
  });

  it('playing a row in the middle keeps the rest of the tail in the order shown', async () => {
    render(<App />);
    await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Queue a' });
    await new Promise(r => setTimeout(r, 0));
    click('Queue a');
    expect(screen.getByTestId('current').textContent).toBe('a');
    await new Promise(r => setTimeout(r, 50));

    const before = shown();
    const oldTail = tailOf(before, 'a');
    const pick = oldTail[5]!;
    click(`Queue ${pick}`);
    expect(screen.getByTestId('current').textContent).toBe(pick);
    await new Promise(r => setTimeout(r, 50));

    const after = shown();
    expect(after).toEqual(before);
    expect(after.indexOf(pick)).toBe(before.indexOf(pick));
  });
});

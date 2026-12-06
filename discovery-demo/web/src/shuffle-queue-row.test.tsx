// @vitest-environment happy-dom
/**
 * Probe: picking a row in the Now Playing "Up next" list (the real Player -> onPickUpNext -> play path)
 * must not re-deal the songs still to come. The Results mock is kept; the Player mock renders the
 * up-next rows as buttons wired to the same onPickUpNext prop the real Player uses.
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
    // mood stays pending (not on this path); rerank answers like a real skip/complete does: the same songs, re-ranked.
    mood: vi.fn(() => new Promise(() => {})), feedback: vi.fn().mockResolvedValue({}),
    // A partial re-rank: two songs further down the list trade places, as a new engine score can do.
    rerank: vi.fn(async () => ({ items: [...rows.slice(0, 3), rows[4]!, rows[3]!, ...rows.slice(5)], count: rows.length, taste: null })),
  } };
});
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; upNext: { key: string }[]; onPickUpNext: (k: string) => void; onNext: (manual?: boolean) => void; canNext: boolean }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="upnext">{p.upNext.map(x => x.key).join(',')}</output>
  {p.upNext.map(u => <button key={u.key} onClick={() => {
    // Real Player reports the song being left (a skip) before the picked row starts; that drives feedback -> rerank.
    (p as unknown as { onListen: (k: string, t: Track, l: number, m: unknown) => void }).onListen('skip', p.playing!.track, 0, { instance: 'probe', medium: 'preview', duration: 30, coverage: 0 });
    p.onPickUpNext(u.key);
  }}>Now {u.key}</button>)}
</div> }));
vi.mock('./SavedView', () => ({ SavedView: () => null }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: () => null }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void; onFeedback: (r: RecItem, kind: FeedbackKind) => Promise<void>; items?: RecItem[] }) => {
  const shown = p.items?.length ? p.items : rows;
  return <div>
    <output data-testid="shown">{shown.map(x => x.track.key).join(',')}</output>
    {shown.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}
  </div>;
} }));

const shownOrder = () => screen.getByTestId('upnext').textContent!.split(',').filter(Boolean);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: rows.length, asked: rows.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe.each(['on', 'off'])('Now Playing up-next row pick, shuffle %s', (mode) => {
  it('keeps the tail in the order it was shown', async () => {
    localStorage.setItem('airwave.shuffle', mode);
    render(<App />);
    await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Queue a' });
    await tick(0);
    click('Queue a');
    expect(screen.getByTestId('current').textContent).toBe('a');
    await tick();

    // The Player shows the first four songs still to come; wait until they are on screen.
    await waitFor(() => expect(shownOrder().length).toBeGreaterThanOrEqual(4));
    const before = shownOrder();
    const pick = before[1]!;
    click(`Now ${pick}`);
    expect(screen.getByTestId('current').textContent).toBe(pick);
    await tick();

    const after = shownOrder();
    const rerankCalls = vi.mocked(api.rerank).mock.calls.length;
    (await import('node:fs')).appendFileSync('C:/Users/jalon/AppData/Local/hermes/cache/scratch/jplay-probe/row-evidence.txt',
      `EVIDENCE shuffle=${mode} rerankCalls=${rerankCalls} before=${before.join(',')} pick=${pick} after=${after.join(',')}\n`);
    // Songs visible both before and after keep the order they had before the pick. Songs that fell out of
    // the window are allowed; an empty overlap means the whole visible tail was replaced, which must fail.
    const both = after.filter(k => before.includes(k));
    expect(both.length).toBeGreaterThanOrEqual(2);
    expect(both).toEqual(before.filter(k => k !== pick && after.includes(k)));
  });
});

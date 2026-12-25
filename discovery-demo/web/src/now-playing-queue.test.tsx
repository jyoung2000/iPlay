// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { addedRow } from './engine/queue-context';
import { api, type RecResult, type Track } from './api';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const account = vi.hoisted(() => ({ library: '' }));
vi.mock('./HubSettings', async (original) => ({
  ...await original<typeof import('./HubSettings')>(), useLinkedLibrary: () => account.library,
}));
// Mock persistence only: render the real shared app, headings, rows and clear control.
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return { ...actual, api: { ...actual.api,
    seeds: vi.fn(), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {} }), last: vi.fn(),
    playlists: vi.fn().mockResolvedValue({ lists: [] }),
    impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    clearQueue: vi.fn().mockResolvedValue({ ok: true }),
    openFill: vi.fn().mockResolvedValue({ job: null }),
    refill: vi.fn().mockResolvedValue({ job: null }), job: vi.fn(),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
  } };
});
const track = { key: 'queue-label-fixture', title: 'Queue label fixture', artist: 'Test artist', provider: 'deezer', platform_id: '1' } as Track;
afterEach(() => { cleanup(); account.library = ''; vi.unstubAllGlobals(); });
beforeEach(() => {
  // Unrelated app background reads must not reach a real sidecar or the network.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No sidecar in queue UI tests')));
  vi.mocked(api.clearQueue).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.refill).mockReset().mockResolvedValue({ job: null });
  vi.mocked(api.seeds).mockResolvedValue({ seeds: [track] });
  vi.mocked(api.last).mockRejectedValue(new Error('No previous discovery'));
});

describe('Now playing queue shared Windows / Android UI', () => {
  it('plays a saved quick pick before seeds, with one row and one write on a double tap', async () => {
    const pick = { ...track, key: 'pick', platform_id: '2', title: 'Road Song' };
    const other = { ...track, key: 'other', platform_id: '3', title: 'Low Tide' };
    const previous = { count: 2, asked: 2, phase: 'final', sources: {}, transfer: {}, audio: {}, timings: {},
      items: [addedRow(other), addedRow(pick)] } as RecResult;
    vi.mocked(api.last).mockResolvedValue(previous);
    vi.mocked(api.playlists).mockResolvedValue({ lists: [{ id: 'road', name: 'Road', items: [{ key: pick.key, track: pick }] }] } as never);
    const add = vi.spyOn(api, 'queueAdd').mockResolvedValue(previous);
    try {
      render(<App />);
      // Wait for the lazy Quick picks grid, then verify the queue restored its saved rows.
      await screen.findByRole('button', { name: /Play Road Song by Test artist first/ }, { timeout: 5000 });
      const queue = await screen.findByRole('list', { name: 'Now playing queue' });
      await waitFor(() => expect(queue.textContent).toContain(other.title));
      for (let i = 1; i <= 2; i++) {
        // Quick picks repaint while the queue settles: the first tap switches the tile from
        // Play first to Queue next, and the second tap on the playing pick must write nothing.
        const button = await screen.findByRole('button', { name: /^(Play|Queue) Road Song by Test artist (first|next)/ }, { timeout: 5000 });
        // Let the serialized queue write run before checking the second tap.
        await act(async () => { fireEvent.click(button); });
        expect(add).toHaveBeenCalledTimes(1);
        expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ pickedFirst: true, track: pick }), null);
        expect(queue.firstElementChild?.textContent).toContain(pick.title);
        expect(queue.firstElementChild?.getAttribute('aria-current')).toBe('true');
        expect(queue.children).toHaveLength(3);
        expect(queue.children[1]?.textContent).toContain(track.title);
        expect(queue.lastElementChild?.textContent).toContain(other.title);
      }
    } finally {
      add.mockRestore();
      vi.mocked(api.playlists).mockResolvedValue({ lists: [] });
    }
  });
  it('reuses the skeleton animation with the shared reduced-motion opt-out', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'skeleton.css'), 'utf8');
    expect(css).toMatch(/animation: skel-tune/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.skel::after\s*\{ animation: none;/);
  });
  it('shows accessible skeleton rows only while an empty queue is restoring', async () => {
    let finish!: (value: RecResult) => void;
    vi.mocked(api.seeds).mockResolvedValue({ seeds: [] });
    vi.mocked(api.last).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<App />);
    const loading = screen.getByRole('status', { name: 'Loading now playing queue…' });
    expect(loading.querySelectorAll('.skel-row')).toHaveLength(6);
    expect(loading.querySelectorAll('button')).toHaveLength(0);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(screen.getByRole('status', { name: 'Loading now playing queue…' })).toBeTruthy();
    finish({ items: [], count: 0, asked: 0, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading now playing queue…' })).toBeNull());
  });

  it('keeps useful seed rows visible while the saved queue is still loading', async () => {
    vi.mocked(api.last).mockImplementation(() => new Promise(() => {}));
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    expect(screen.queryByRole('status', { name: 'Loading now playing queue…' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Now playing queue' }).textContent).toContain(track.title);
  });

  it('ends the boot skeleton on a failed persisted-state read', async () => {
    vi.mocked(api.seeds).mockRejectedValue(new Error('offline'));
    render(<App />);
    expect(screen.getByRole('status', { name: 'Loading now playing queue…' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading now playing queue…' })).toBeNull());
  });
  it('uses the queue name in discovery help and the reset confirmation', async () => {
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('button', { name: 'Reset the app to defaults' }, { timeout: 5000 });
    expect(document.getElementById('discovery-size-help')?.textContent).toMatch(/now playing queue ran low/);
    expect(document.getElementById('discovery-listening-help')?.textContent).toMatch(/finish one from your now playing queue/);
    fireEvent.click(screen.getByRole('button', { name: 'Reset the app to defaults' }));
    expect(screen.getByText(/Put everything back to default\?/).textContent).toMatch(/now playing queue/);
  });

  it.each(['starting songs', 'discovery results'] as const)('names the %s heading, list and clear action consistently', async (state) => {
    if (state === 'discovery results') {
      vi.mocked(api.last).mockResolvedValue({ items: [], count: 0, asked: 0, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
    }
    render(<App />);
    const list = await screen.findByRole('list', { name: 'Now playing queue' });
    expect(list.textContent).toContain(track.title);
    expect(screen.getByRole('heading', { name: /^Now playing queue\s+1$/ })).toBeTruthy();
    const clear = screen.getByRole('button', { name: 'Clear now playing queue' });
    expect(clear.title).toBe('Clear now playing queue. Your listening history and settings are kept.');
    expect(api.clearQueue).not.toHaveBeenCalled();
    fireEvent.click(clear);
    await waitFor(() => expect(api.clearQueue).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/^Now playing queue cleared\. Finding 100 new songs from your sliders, your listening and your mood/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Now playing queue' })).toBeNull();
  });
});

// QUEUE-CLEAR-REFILL-001 (owner, 2026-12-08): "when the user presses the clear queue button it should automatically
// find and load 100 more songs for the user based on their current 3 slider settings, listening algorithm, and
// listening mood".
describe('Clear fills the now playing queue again (QUEUE-CLEAR-REFILL-001)', () => {
  it('holds the synced clear and requests one explicit refill from the initiating Docker tab', async () => {
    account.library = 'linked';
    vi.stubGlobal('AirwaveNative', { docker: true, linked: true });
    let finish!: () => void;
    vi.mocked(api.clearQueue).mockImplementation(() => new Promise(resolve => {
      finish = () => resolve({ ok: true });
    }));
    render(<App />);
    // Boot can replace the skeleton header between async queries. Tap the
    // live control twice while the first clear is still pending.
    await screen.findByText(track.title, {selector: '.queue *'});
    const button = () => screen.getByRole('button', { name: 'Clear now playing queue' }) as HTMLButtonElement;
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    fireEvent.click(button());
    expect(api.clearQueue).toHaveBeenCalledTimes(1);
    expect(api.clearQueue).toHaveBeenCalledWith(false, 'linked');
    expect(api.refill).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    await waitFor(() => expect(api.refill).toHaveBeenCalledTimes(1));
  });

  it('a linked phone clear also starts a fresh finding run and clears the shared queue first', async () => {
    account.library = 'linked';
    render(<App />);
    const clear = await screen.findByRole('button', { name: 'Clear now playing queue' });
    await waitFor(() => expect((clear as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(clear);
    await waitFor(() => expect(api.clearQueue).toHaveBeenCalledWith(false, 'linked'));
    await waitFor(() => expect(api.refill).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/^Now playing queue cleared\. Finding 100 new songs/)).toBeTruthy();
  });

  it('stops an active discovery, clears the queue and starts a fresh refill when Clear is pressed', async () => {
    const recommend = vi.spyOn(api, 'recommend').mockResolvedValue({ job: 'job-find' } as never);
    const cancel = vi.spyOn(api, 'cancelJob').mockResolvedValue({ ok: true } as never);
    vi.mocked(api.job).mockResolvedValue({ job: 'job-find', phase: 'finding', progress: '', done: false, error: null, result: null, elapsed_ms: 1, sources: {} } as never);
    try {
      render(<App />);
      const find = await screen.findByRole('button', { name: 'Find new music' });
      await waitFor(() => expect((find as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(find);
      await screen.findByRole('button', { name: 'Stop' });
      fireEvent.click(screen.getByRole('button', { name: 'Clear now playing queue' }));
      await waitFor(() => expect(api.clearQueue).toHaveBeenCalledTimes(1));
      expect(cancel).toHaveBeenCalledWith('job-find');
      expect(api.clearQueue).toHaveBeenCalledWith(false);
      await waitFor(() => expect(api.refill).toHaveBeenCalledTimes(1));
    } finally {
      recommend.mockRestore();
      cancel.mockRestore();
    }
  });

  it('asks for a new queue only after the old one is cleared', async () => {
    const order: string[] = [];
    vi.mocked(api.clearQueue).mockImplementation(async () => { order.push('clear'); return { ok: true }; });
    vi.mocked(api.refill).mockImplementation(async () => { order.push('refill'); return { job: null }; });
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    fireEvent.click(screen.getByRole('button', { name: 'Clear now playing queue' }));
    await waitFor(() => expect(api.refill).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['clear', 'refill']);
  });

  it('follows the new run, so the hundred songs it finds land in the queue', async () => {
    const fresh = { key: 'refill-fixture', title: 'Found after the clear', artist: 'New artist', provider: 'deezer', platform_id: '9' } as Track;
    const result = { items: [{ rank: 1, track: fresh, score: 1, reasons: [], playback: { open: [], preview: 'https://cdn.example/9.mp3', embed: null } }], count: 1, asked: 100, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult;
    vi.mocked(api.refill).mockResolvedValue({ job: 'job-refill' });
    vi.mocked(api.job).mockResolvedValue({ job: 'job-refill', phase: 'done', progress: '', done: true, error: null, result, elapsed_ms: 1, sources: {} } as never);
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    fireEvent.click(screen.getByRole('button', { name: 'Clear now playing queue' }));
    await waitFor(() => expect(api.job).toHaveBeenCalledWith('job-refill'));
    const list = await screen.findByRole('list', { name: 'Now playing queue' });
    await waitFor(() => expect(list.textContent).toContain('Found after the clear'));
    expect(list.textContent).not.toContain(track.title);
  });

  it('says why when no new queue could be started', async () => {
    vi.mocked(api.refill).mockResolvedValue({ job: null, reason: 'Finding songs is paused to save mobile data.' });
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    fireEvent.click(screen.getByRole('button', { name: 'Clear now playing queue' }));
    expect(await screen.findByText(/Finding songs is paused to save mobile data\./)).toBeTruthy();
  });

  it('a failed clear does not ask for a new queue', async () => {
    vi.mocked(api.clearQueue).mockRejectedValue(new Error('disk full'));
    render(<App />);
    await screen.findByText(track.title, {selector: '.queue *'});
    fireEvent.click(screen.getByRole('button', { name: 'Clear now playing queue' }));
    expect(await screen.findByText(/Could not clear the now playing queue: disk full/)).toBeTruthy();
    expect(api.refill).not.toHaveBeenCalled();
  });
});

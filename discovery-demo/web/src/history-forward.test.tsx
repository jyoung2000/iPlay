// @vitest-environment happy-dom
/**
 * FORWARD-HISTORY-001 (owner, 2026-12-06: "the forward button does not go back forward to the same song if the user
 * pressed the back button, ensure the forward button is consistent like the back button").
 *
 * Back already walks the songs that actually played (CAR-PREV-HISTORY-001 in the Android queue, `historyBack` in the
 * shared web engine). Forward did not: pressing it after a Back drew a new song from the shuffle, so the listener
 * could never get back to the song they had just left. Both directions now walk the same trail, and the song the
 * listener walked away from is the queue's next song — by the button and by the song playing out alike — so the
 * pinned Up Next row and the player's cue still name what really plays (QUEUE-NEXT-001).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RecItem, RecResult, Track } from './api';
import { api } from './api';
import { App } from './App';
import { resetShuffleNextForTests } from './util';

const letters = 'abcd'.split('');
const tracks = letters.map((key, i) => ({ key, title: key.toUpperCase(), artists: [`Artist ${i}`], provider: 'deezer', platform_id: key, preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} } as unknown as RecItem));

/** Every song of the round is held in full, so both buttons have somewhere to go. */
const ready = new Set(letters);
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => true, useDownloads: () => ({ on: false, activeCount: 0, jobs: [], downloadTrack: () => undefined }) }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: () => () => {}, expiredKeys: () => new Set<string>(), cardOf: () => ({ state: 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: (t: Track) => ready.has(t.key), readyUrl: () => null, sourceHint: () => null,
  look: async () => undefined,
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
    mood: vi.fn(() => new Promise(() => {})), feedback: vi.fn().mockResolvedValue({}),
    rerank: vi.fn().mockRejectedValue(new Error('no pool')),
  } };
});
/** Only what this contract is about: the song playing, the first Up Next row, and the three presses. */
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; onNext: (manual?: boolean) => void; onPrev: () => void; upNext: { key: string }[] }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="upnext">{p.upNext.map(x => x.key).join(',')}</output>
  <button onClick={() => p.onNext(true)}>Fixture Next</button>
  <button onClick={p.onPrev}>Fixture Previous</button>
  <button onClick={() => p.onNext()}>Fixture Song Ended</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: () => null }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: () => null }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void; items?: RecItem[] }) => {
  const shown = p.items?.length ? p.items : rows;
  return <div>{shown.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}</div>;
} }));

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const current = () => screen.getByTestId('current').textContent;
const upNextFirst = () => (screen.getByTestId('upnext').textContent ?? '').split(',')[0];
const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  localStorage.setItem('airwave.shuffle', 'on'); localStorage.setItem('airwave.repeat', 'off');
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: rows.length, asked: rows.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

/** The Discover queue, two songs on, ready to walk back and forward. */
async function threeSongsOn() {
  render(<App />);
  await screen.findByRole('button', { name: 'Queue a' });
  await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
  await tick(0);
  click('Queue a');
  expect(current()).toBe('a');
  await tick();
  click('Fixture Next');
  await tick();
  const second = current()!;
  click('Fixture Next');
  await tick();
  const third = current()!;
  expect(second, 'the shuffle moved off the song it started on').not.toBe('a');
  expect(third, 'and off the one after it').not.toBe(second);
  return { second, third };
}

describe('FORWARD-HISTORY-001: Forward returns to the song Back walked away from', () => {
  it('walks the trail back and forward again, song for song', async () => {
    const { second, third } = await threeSongsOn();

    click('Fixture Previous'); await tick();
    expect(current(), 'Back is the song heard before this one').toBe(second);
    click('Fixture Previous'); await tick();
    expect(current(), 'and Back again is the one before that').toBe('a');

    click('Fixture Next'); await tick();
    expect(current(), 'Forward returns to exactly the song Back left').toBe(second);
    click('Fixture Next'); await tick();
    expect(current(), 'and again to the one after it').toBe(third);
  });

  it('shows the song it will return to as the first Up Next row, not some other pick', async () => {
    const { second, third } = await threeSongsOn();

    click('Fixture Previous'); await tick();
    expect(current()).toBe(second);
    expect(upNextFirst(), 'Up Next and the Next button must never disagree').toBe(third);
  });

  it('still carries on forward when the song plays out by itself, not just on a press', async () => {
    const { second, third } = await threeSongsOn();

    click('Fixture Previous'); await tick();
    expect(current()).toBe(second);
    click('Fixture Song Ended'); await tick();
    expect(current()).toBe(third);
  });

  it('has nothing forward of the newest song: the round carries on instead', async () => {
    const { third } = await threeSongsOn();
    expect(current()).toBe(third);
    click('Fixture Next'); await tick();
    const fourth = current()!;
    expect(fourth, 'a new round song, not a replay of the trail').not.toBe(third);
    expect(letters).toContain(fourth);
  });

  it('leaves an album or search list that was never walked back alone', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Queue a' });
    await tick(0);
    click('Queue a');
    await tick();
    // No Back press happened, so Next is the shuffle's own pick, exactly as before.
    expect(upNextFirst()).not.toBe('a');
    click('Fixture Next'); await tick();
    expect(current()).not.toBe('a');
  });

  it('a fifth song by one artist gives way to another artist, as a Next press does', async () => {
    // ARTIST-RUN-001: the step forward plays a song, so four in a row by one artist is the limit while another
    // artist's song is still left to play — the walk back and forward does not license a fifth.
    const alpha = [0, 1, 2, 3].map((i) => ({ key: `al${i}`, title: `AL${i}`, artists: ['Alpha'], provider: 'deezer', platform_id: `al${i}`, preview: `/fixture/al${i}`, tags: [] } as unknown as Track));
    const beta = { key: 'be0', title: 'BE0', artists: ['Beta'], provider: 'deezer', platform_id: 'be0', preview: '/fixture/be0', tags: [] } as unknown as Track;
    const five = [...alpha, beta];
    for (const t of five) ready.add(t.key);
    vi.mocked(api.last).mockResolvedValue({
      items: five.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} })),
      count: five.length, asked: five.length, phase: 'final', sources: {}, transfer: {},
    } as unknown as RecResult);
    render(<App />);
    await screen.findByRole('button', { name: 'Queue al0' });
    await tick(0);
    for (const t of alpha) { click(`Queue ${t.key}`); await tick(); }
    expect(current()).toBe('al3');
    click('Fixture Previous'); await tick();
    expect(current(), 'Back replays the song it walked away from').toBe('al2');
    click('Fixture Next'); await tick();
    expect(current(), 'a fifth Alpha in a row is not played while Beta is left').toBe('be0');
  });
});

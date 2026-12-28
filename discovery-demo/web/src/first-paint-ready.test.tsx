// @vitest-environment happy-dom
/**
 * READY-FIRST-001 (owner, 2026-12-07): "preloaded songs should have blue playbuttons at first and play buttons
 * should be able to live ajax update from white to blue when download is fully done".
 *
 * The row is the real Play button and the real card cache: at first paint it must already be blue for a song the
 * page remembers as preloaded, and when a download finishes under it the button must go blue by itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { Track } from './api';
import { RowPlayButton } from './RowPlay';
import { useCardCache } from './useCardCache';
import { useSongCard } from './card-cache-context';
import { localLibrary } from './engine/local-audio';
import { readySources } from './engine/ready-source';
import { SwitchingQueue } from './engine/queue-audio';
import type { QueueAudioPort } from './engine/queue-remote';
import { READY_MEMO_KEY } from './engine/ready-memo';

const KEY = 'preloaded-song';
const URL = 'https://music.youtube.com/watch?v=preloadedvid';
// A second song: the singletons above live for the whole file, so a test that wants an outline must use its own.
const KEY2 = 'fresh-song';
const URL2 = 'https://music.youtube.com/watch?v=justfinishedvid';
// A third song, for the service's own loader (Android): its view is the component that knows.
const KEY3 = 'service-song';
const URL3 = 'https://music.youtube.com/watch?v=servicevid';
const SAVED_LINKS_KEY = 'jplay.saved-links';
const SOURCES_KEY = 'airwave.ready-source.v1';
const trackOf = (key: string, title: string) => ({ key, title, artist: 'Test artist', provider: 'deezer', platform_id: '1' } as unknown as Track);
const track = trackOf(KEY, 'Preloaded song');
const fresh = trackOf(KEY2, 'Fresh song');

function Row({ t = track }: { t?: Track }) {
  const cache = useCardCache([t], new Set());
  return <RowPlayButton track={t} cache={useSongCard(t.key, cache)} onPlay={() => undefined} />;
}
const play = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button.playbtn')!;

type Msg = { id: number; op: string; [k: string]: unknown };
let ops: Msg[] = [];
let jobs: { id: string; url: string; state: string; percent: number | null }[] = [];
let files: Record<string, { path: string; url: string; bytes: number }> = {};

/** The shells' bridge: only the operations these rows use, and only when the test means to answer them. */
function bridge(): void {
  (window as unknown as { AirwaveNative: unknown }).AirwaveNative = {
    downloads: (id: number, json: string) => {
      const msg = JSON.parse(json) as Msg;
      ops.push(msg);
      // A file lookup is answered only for links the test says are on the device; local-batch is left unanswered
      // on purpose, so a blue button at first paint cannot be the shell's own answer arriving first.
      const answer = msg.op === 'jobs' ? { jobs } : msg.op === 'local' && files[String(msg.url)]
        ? { file: files[String(msg.url)], running: false, cached: true, kept: false, error: null }
        : undefined;
      if (answer !== undefined) setTimeout(() => window.__awDl?.(id, JSON.stringify(answer)), 0);
    },
  };
}

beforeEach(() => {
  ops = [];
  jobs = [];
  files = {};
  window.localStorage.clear();
  bridge();
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
  window.localStorage.clear();
});

describe('READY-FIRST-001 on a row', () => {
  it('paints a preloaded song blue at first, from what the page remembers, and still checks with the shell', async () => {
    window.localStorage.setItem(READY_MEMO_KEY, JSON.stringify([URL]));
    window.localStorage.setItem(SOURCES_KEY, JSON.stringify([[KEY, URL]]));
    render(<Row />);
    // First paint, before any answer: the file was here last time, so the button is blue now.
    expect({ ready: play().dataset.ready, title: play().title, link: readySources.get(KEY), status: localLibrary.status(URL) })
      .toEqual({ ready: 'true', title: 'Play — ready locally', link: URL, status: 'ready' });
    // And the shell is asked about it all the same, so a file that has gone loses the colour.
    await waitFor(() => expect(ops.some((o) => o.op === 'local-batch' || o.op === 'local')).toBe(true));
  });

  it('goes blue by itself when the download finishes under it, and is remembered for the next launch', async () => {
    // The page knows the song's link, but nothing yet about a file: the row starts as an outline.
    window.localStorage.setItem(SOURCES_KEY, JSON.stringify([[KEY2, URL2]]));
    jobs = [{ id: 'job-1', url: URL2, state: 'running', percent: 40 }];
    render(<Row t={fresh} />);
    expect(play().dataset.ready).not.toBe('true');
    await waitFor(() => expect(play().dataset.progress).toBe('true'), { timeout: 4000 });
    // The download finishes and the shell now holds the file.
    files[URL2] = { path: 'C:/Users/jalon/Music/song.opus', url: URL2, bytes: 4096 };
    jobs = [{ id: 'job-1', url: URL2, state: 'done', percent: 100 }];
    await waitFor(() => expect(play().dataset.ready).toBe('true'), { timeout: 6000 });
    expect(play().title).toBe('Play — ready locally');
    expect(localLibrary.status(URL2)).toBe('ready');
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(READY_MEMO_KEY) ?? '[]')).toContain(URL2));
    expect(window.localStorage.getItem(SAVED_LINKS_KEY) ?? '').toBe('');
  });
});

describe("READY-FIRST-001 through the service's view (Android)", () => {
  it('publishes one complete Android readiness update without rereading the full memo for every song', () => {
    const songs = Array.from({ length: 1020 }, (_, i) => trackOf(`batch${i}`, `Song ${i}`));
    const link = (t: Track) => `https://music.youtube.com/watch?v=${t.key}`;
    let report = () => {};
    let fallback = false;
    const port = {
      subscribe: (fn: () => void) => { report = fn; return () => {}; },
      sourceHint: (t: Track) => fallback ? null : link(t),
      cardOf: (key: string) => ({ state: key === 'batch4' ? 'preparing' : 'ready' }),
      snapshotFor: () => ({}), dispose: () => {},
    } as unknown as QueueAudioPort;
    const view = new SwitchingQueue(port);
    const listener = vi.fn();
    const off = localLibrary.subscribe(listener);
    try {
      view.snapshotFor(songs);
      report();
      const confirmed = songs.filter(t => t.key !== 'batch4').map(link);
      expect(JSON.parse(window.localStorage.getItem(READY_MEMO_KEY)!)).toEqual(confirmed);
      expect(listener).toHaveBeenCalledTimes(1);
      fallback = true;
      listener.mockClear();
      report();
      expect(listener).not.toHaveBeenCalled();
      expect(localLibrary.status(confirmed.at(-1)!)).toBe('ready');
    } finally {
      off(); view.dispose();
    }
  });

  it('writes what the service says is on the device into the memories the next launch paints from', () => {
    const service = trackOf(KEY3, 'Service song');
    let report: () => void = () => undefined;
    const port = {
      subscribe: (fn: () => void) => { report = fn; return () => undefined; },
      sourceHint: () => URL3,
      cardOf: () => ({ state: 'ready', glyph: '✓', text: 'Ready in queue cache', keptText: null, kept: false, progress: 100, indeterminate: false }),
      snapshotFor: () => ({ total: 1, ready: 1, active: 0, failed: 0, blocked: false, queued: 0, parallel: 1, bulkActive: false, retrying: 0 }),
      update: () => undefined,
      look: async () => undefined,
      dispose: () => undefined,
    } as unknown as QueueAudioPort;
    const view = new SwitchingQueue(port);
    view.subscribe(() => undefined);
    view.snapshotFor([service]);
    expect(localLibrary.status(URL3)).toBe('unknown');
    report();
    expect(localLibrary.status(URL3)).toBe('ready');
    expect(readySources.get(KEY3)).toBe(URL3);
    expect(JSON.parse(window.localStorage.getItem(READY_MEMO_KEY) ?? '[]')).toContain(URL3);
  });
});

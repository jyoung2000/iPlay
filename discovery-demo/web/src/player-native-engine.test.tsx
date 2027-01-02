// @vitest-environment happy-dom
/**
 * Inside the Android app the service's native engine plays (plan ruling 2026-11-08, Task 2). The
 * page chooses the song and what follows, and mirrors what the engine reports: it must never also
 * play the song itself (double audio), it must hand the engine the exact local file, and when the
 * engine moves on by itself the page must follow — not reload — and still learn from the listen.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Player, type Playing } from './Player';
import { markSavedSettingsApplied, resetEngineForTests as resetAudio, setEqConfig, setLocalMix, setMixSlider } from './audio-engine';
import { resetEngineForTests as resetNative } from './engine/native-engine';
import { api } from './api';
import { localLibrary } from './engine/local-audio';
import { receiveSources, requestSources } from './engine/hub-sources';
import type * as DownloadsModule from './engine/downloads';

type Downloads = typeof DownloadsModule;

const { held, readyUrls, sourceHints, sourceErrors, diskCheck } = vi.hoisted(() => ({
  held: new Set<string>(),
  diskCheck: { blocked: false },
  readyUrls: new Map<string, string>(),
  sourceHints: new Map<string, string>(),
  sourceErrors: new Map<string, string>(),
}));

vi.mock('./engine/downloads', async (importOriginal) => {
  const mod: Downloads = await importOriginal();
  return {
    ...mod,
    downloadsAvailable: () => true,
    playbackActive: () => undefined,
    dl: {
      ...mod.dl,
      cacheConfig: vi.fn(async () => ({ bytes: 0, limitBytes: 1024 ** 3 })),
      local: (url: string) => diskCheck.blocked ? new Promise(() => {}) : Promise.resolve({ file: held.has(url) ? { name: 'song.opus', bytes: 1 } : null, running: false, error: sourceErrors.get(url) ?? null }),
      start: () => Promise.resolve({ job: { id: 'j' } }),
    },
  };
});
vi.mock('./engine/queue-audio', async (original) => ({
  ...await original<typeof import('./engine/queue-audio')>(),
  queueAudio: {
    readyUrl: (t: { key: string }) => readyUrls.get(t.key) ?? null,
    sourceHint: (t: { key: string }) => sourceHints.get(t.key) ?? readyUrls.get(t.key) ?? null,
    protect: async () => undefined,
    subscribe: () => () => {},
  },
}));
vi.mock('./api', () => ({
  api: {
    previewUrl: (route: string) => Promise.resolve({ url: `https://cdn.test/${route}.mp3` }),
    fullSong: vi.fn(async () => ({ id: null as string | null, source: 'none' })),
    embedLocal: () => Promise.resolve({ embedded: true, already: false, source: 'local', segments: 1, seconds: 1 }),
  },
}));

const SRC_ONE = 'https://music.youtube.com/watch?v=aaaaaaaaaaa';
const SRC_TWO = 'https://music.youtube.com/watch?v=bbbbbbbbbbb';

type Cmd = { op: string; [k: string]: unknown };
let sent: Cmd[] = [];
const ops = (op: string) => sent.filter((c) => c.op === op);
const report = (over: Record<string, unknown>) =>
  act(() => {
    (window as unknown as { __awEngine: (j: string) => void }).__awEngine(JSON.stringify({
      rev: 0, id: 'one', mediaId: 'one', playing: true, playWhenReady: true, buffering: false, waiting: false,
      ended: false, error: null, positionMs: 0, durationMs: 180000, blending: null, ...over,
    }));
  });

const props = {
  upNext: [], docked: false, canPrev: true, canNext: true, shuffle: false, repeat: 'off' as const,
  actions: { flags: {}, downloadState: 'idle' as const, downloadAvailable: true, onFeedback: vi.fn(), onDownload: vi.fn(), onDownloads: vi.fn() },
  onShuffle: vi.fn(), onRepeat: vi.fn(), onPrev: vi.fn(), onNext: vi.fn(), onListen: vi.fn(),
  onWheel: vi.fn(), onSelect: vi.fn(), onMenu: vi.fn(), onPickUpNext: vi.fn(),
};
const song = (key: string): Playing => ({
  track: { key, title: `Song ${key}`, artist: 'A', provider: 'deezer', platform_id: key, url: null, duration: 180 } as unknown as Playing['track'],
  playback: { open: [], preview: null, embed: null } as unknown as Playing['playback'],
});
const upNext = (key: string) => [{ key, title: `Song ${key}`, artist: 'A', artwork: null, preview: null, track: song(key).track }];
const settle = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); }); };

beforeEach(() => {
  sent = [];
  vi.mocked(api.fullSong).mockReset().mockResolvedValue({ id: null, source: 'none' } as Awaited<ReturnType<typeof api.fullSong>>);
  diskCheck.blocked = false;
  held.clear(); readyUrls.clear(); sourceHints.clear(); sourceErrors.clear();
  (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { engine: (json: string) => void sent.push(JSON.parse(json) as Cmd) };
  const g = globalThis as unknown as Record<string, unknown>;
  g['fetch'] = vi.fn(async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(4)]) }) as unknown as Response);
  (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => 'blob:local';
  (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  resetAudio();
  resetNative();
  setMixSlider(0);
  setLocalMix(true);
  markSavedSettingsApplied(); // as App does once the saved settings have loaded
  for (const f of Object.values(props)) if (typeof f === 'function') (f as ReturnType<typeof vi.fn>).mockClear?.();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
  resetAudio();
  resetNative();
  vi.unstubAllGlobals();
});

it('keeps Pause and Play responsive while a native full song is still loading', async () => {
  // No held file: this is a real load in progress, not a reason to disable transport.
  readyUrls.set('waiting-controls', 'https://music.youtube.com/watch?v=controlwait');
  render(createElement(Player, { ...props, playing: song('waiting-controls') }));
  await settle();
  await report({ id: 'waiting-controls', playing: false, playWhenReady: true, waiting: true, buffering: true });
  const pause = screen.getByRole('button', { name: 'Pause' });
  expect((pause as HTMLButtonElement).disabled, 'a listener must be able to stop pending playback').toBe(false);
  fireEvent.click(pause);
  expect(ops('pause')).toHaveLength(1);
  const play = screen.getByRole('button', { name: 'Play' });
  fireEvent.click(play);
  expect(ops('play')).toHaveLength(1);
});

it('dispatches every tap in order across in-flight native reports, then yields to the car', async () => {
  held.add(SRC_ONE); readyUrls.set('one', SRC_ONE);
  render(createElement(Player, { ...props, upNext: Array.from({ length: 100 }, (_, i) => upNext(`q${i}`)[0]!), playing: song('one') }));
  await settle();
  await report({ playWhenReady: true }); // the engine is playing
  const button = () => screen.getByRole('button', { name: /^(Play|Pause)$/ });
  const timings: number[] = [];
  let start = 0;
  (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { engine: (json: string) => { timings.push(performance.now() - start); sent.push(JSON.parse(json)); } };
  const tap = () => { start = performance.now(); fireEvent.click(button()); };
  const presses = () => sent.filter(c => c.op === 'pause' || c.op === 'play').map(c => c.op);
  tap();
  expect(presses()).toEqual(['pause']);
  // The engine had already sampled its state before Pause reached it; that older report must not
  // redraw the button as "playing", or the next tap would send a second Pause.
  await report({ playWhenReady: true });
  expect(button().getAttribute('aria-label')).toBe('Play');
  tap();
  expect(presses()).toEqual(['pause', 'play']);
  await report({ playWhenReady: true }); // the engine caught up with Play
  // A play/pause the engine (or the car) makes afterwards is its own; the next tap answers it.
  await report({ playWhenReady: false });
  expect(button().getAttribute('aria-label')).toBe('Play');
  tap();
  expect(presses().at(-1)).toBe('play');
  console.info('Player click-to-native-bridge ms:', timings.map(v => v.toFixed(2)).join(', '));
});

it('preserves Pause when a slow native source replacement finishes', async () => {
  let finish!: (value: Awaited<ReturnType<typeof api.fullSong>>) => void;
  sourceHints.set('one', SRC_ONE);
  vi.mocked(api.fullSong).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ waiting: true, playing: false, sourceFailure: { id: 'one', url: SRC_ONE, reason: 'age_verification', sequence: 8 } });
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await act(async () => { finish({ id: 'alternate01', source: 'ytmusic' }); });
  const replacement = ops('load').filter(c => (c['song'] as { source?: string }).source?.endsWith('alternate01'));
  expect(replacement.map(c => c.play)).toEqual([false]);
});

it('opens a verified cached song without waiting for a second native file check', async () => {
  const source = 'https://music.youtube.com/watch?v=cachedfast1';
  readyUrls.set('cached-fast', source);
  diskCheck.blocked = true;
  render(createElement(Player, { ...props, playing: song('cached-fast') }));
  await settle();
  expect(ops('load')[0]?.['song'], 'the queue already verified this file before the tap').toMatchObject({ id: 'cached-fast', ready: true, source });
});

it('a Pause tap stops the song still sounding while the next song opens', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  sourceHints.set('two', SRC_TWO);
  const view = render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ sounding: 'one', soundingPlaying: true });
  view.rerender(createElement(Player, { ...props, playing: song('two') }));
  await settle();
  await report({ id: 'two', sounding: 'one', soundingPlaying: true, soundingMs: 5000, soundingDurMs: 180000, waiting: true, playing: false, playWhenReady: true });
  const before = ops('pause').length;
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(ops('pause').length, 'the action must agree with the visible Pause control').toBe(before + 1);
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
});

it('hands the engine the exact local file and never plays the song in the page as well', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  const load = ops('load').at(-1)!;
  expect(load).toMatchObject({ play: true, rev: 0, positionMs: 0 });
  expect(load['song']).toMatchObject({ id: 'one', ready: true, source: SRC_ONE });
  for (const deck of document.querySelectorAll('audio')) expect(deck.getAttribute('src'), 'a page deck got a source: double audio').toBeNull();
  // The sound settings go to the engine too.
  expect(ops('settings').some((c) => 'eq' in c && 'mix' in c && 'playThrough' in c)).toBe(true);
  expect(ops('settings').some((c) => 'volume' in c)).toBe(true);
});

// EQ-RESTORE-001: seen on a real phone. The service restores the listener's saved EQ, then the page opened and sent its
// blank defaults (eq off) two seconds before its own settings had loaded, switching the EQ off under music already playing.
it('does not send blank sound settings to the engine before the saved settings have loaded (EQ-RESTORE-001)', async () => {
  resetAudio(); // the app has just opened: nothing loaded yet
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  expect(ops('settings').filter((c) => 'eq' in c)).toEqual([]);
  // The saved settings arrive: the engine now hears the listener's own EQ, never a default one.
  const boosted = { on: true, presetId: 'bass-booster', gains: [7, 5.5, 4, 2, 0, 0, 0, 0, 0, 0], preampDb: 0, limiter: true, toneHz: null, toneDb: 6 };
  await act(async () => { setEqConfig(boosted); setMixSlider(0); markSavedSettingsApplied(); });
  const eqs = ops('settings').filter((c) => 'eq' in c);
  expect(eqs.length).toBeGreaterThan(0);
  for (const c of eqs) expect((c['eq'] as { on: boolean }).on, 'a default EQ reached the engine').toBe(true);
  expect(eqs.some((c) => 'mix' in c && 'playThrough' in c)).toBe(true);
});

it('mirrors the engine: progress, play/pause, and the controls act on the engine', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ positionMs: 61000 });
  expect(screen.getAllByText('1:01').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(ops('pause')).toHaveLength(1);
  await report({ positionMs: 61500, playing: false, playWhenReady: false });
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(ops('play')).toHaveLength(1);
});

it('hands the native deck the verified Docker URL without claiming the song is on the phone', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  Object.assign(window.AirwaveNative!, {hubAvailable: () => true});
  requestSources('phone');
  receiveSources('phone', {cachedSources: [['two', SRC_TWO]]});
  try {
    render(createElement(Player, { ...props, playing: song('one'), upNext: upNext('two') }));
    await settle();
    expect(ops('cue').at(-1)?.['song']).toMatchObject({id:'two', ready:false, source:SRC_TWO});
  } finally { requestSources(''); }
});

it('cues the next song once its file is here, so the engine can blend or hand over without the page', async () => {
  readyUrls.set('one', SRC_ONE);
  readyUrls.set('two', SRC_TWO);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one'), upNext: upNext('two') }));
  await settle();
  const cue = ops('cue').at(-1)!;
  expect(cue['song']).toMatchObject({ id: 'two', ready: true, source: SRC_TWO });
});

it('follows the engine when it moves on by itself, records the listen, and does not reload', async () => {
  readyUrls.set('one', SRC_ONE);
  readyUrls.set('two', SRC_TWO);
  held.add(SRC_ONE);
  held.add(SRC_TWO);
  const { rerender } = render(createElement(Player, { ...props, playing: song('one'), upNext: upNext('two') }));
  await settle();
  // A whole song, heard: the page's meter ticks from the engine's reports.
  for (let t = 0; t <= 180; t += 1) await report({ positionMs: t * 1000 });
  await report({ rev: 1, id: 'two', mediaId: 'two', positionMs: 4000, event: { seq: 1, cause: 'blend', advanced: true, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(props.onPickUpNext).toHaveBeenCalledWith('two', true);
  expect(props.onListen).toHaveBeenCalledWith('complete', expect.objectContaining({ key: 'one' }), expect.any(Number), expect.objectContaining({ medium: 'full' }));
  expect(ops('ack')).toEqual([{ op: 'ack', seq: 1 }]);
  const loadsBefore = ops('load').length;
  rerender(createElement(Player, { ...props, playing: song('two') }));
  await settle();
  expect(ops('load').length, 'the song the engine is already playing was loaded again').toBe(loadsBefore);
});

it('a page opened part-way through still credits the whole song the engine played', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  // This page only saw the last 40 s; the engine played all 180.
  for (let t = 140; t <= 180; t += 1) await report({ positionMs: t * 1000 });
  await report({ playing: false, ended: true, positionMs: 180000, event: { seq: 3, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(props.onListen).toHaveBeenCalledWith('complete', expect.objectContaining({ key: 'one' }), 180, expect.objectContaining({ coverage: 180, medium: 'full' }));
});

it('when a song plays out with nothing cued, the page chooses what follows', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ playing: false, ended: true, positionMs: 180000, event: { seq: 2, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(props.onNext).toHaveBeenCalledTimes(1);
  // Played out: the button offers Play (the engine keeps playWhenReady set at its end), and
  // pressing it asks the engine to play, which starts the song again from the top.
  await report({ playing: false, ended: true, positionMs: 180000 });
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(ops('play')).toHaveLength(1);
});

// SHUFFLE-ONCE-001 (owner, 2026-11-24): with every song in the queue heard, the shuffle does not play one again; it waits
// for a new one. When a song is found (or finishes downloading) the player carries on by itself.
it('when a song plays out with no next song yet, the next one plays as soon as there is one', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  const view = render(createElement(Player, { ...props, canNext: false, playing: song('one') }));
  await settle();
  await report({ playing: false, ended: true, positionMs: 180000, event: { seq: 2, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(props.onNext).not.toHaveBeenCalled();
  view.rerender(createElement(Player, { ...props, canNext: true, upNext: upNext('two'), playing: song('one') }));
  await settle();
  expect(props.onNext).toHaveBeenCalledTimes(1);
});

it('does not jump ahead by itself when the listener has picked a song meanwhile', async () => {
  readyUrls.set('one', SRC_ONE); readyUrls.set('two', SRC_TWO);
  held.add(SRC_ONE); held.add(SRC_TWO);
  const view = render(createElement(Player, { ...props, canNext: false, playing: song('one') }));
  await settle();
  await report({ playing: false, ended: true, positionMs: 180000, event: { seq: 2, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  view.rerender(createElement(Player, { ...props, canNext: false, playing: song('two') }));
  await settle();
  view.rerender(createElement(Player, { ...props, canNext: true, upNext: upNext('three'), playing: song('two') }));
  await settle();
  expect(props.onNext).not.toHaveBeenCalled();
});

/**
 * REPEAT-COUNT-001: 1 and 2 are EXTRA whole plays. An engine that stops at the end and waits for
 * the page (Windows) is restarted by the page, which is then the one that counts a replay down.
 */
it('counts one extra play down per real end, then moves on to the next song', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  const onRepeatConsumed = vi.fn();
  const playing = song('one');
  const end = (seq: number) => report({ playing: false, ended: true, positionMs: 180000, event: { seq, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  const view = render(createElement(Player, { ...props, repeat: 'twice', onRepeatConsumed, playing }));
  await settle();
  await end(2);
  expect(onRepeatConsumed).toHaveBeenLastCalledWith('once');
  expect(ops('play'), 'the same song starts again').toHaveLength(1);
  view.rerender(createElement(Player, { ...props, repeat: 'once', onRepeatConsumed, playing }));
  await report({ positionMs: 1000 });
  await end(3);
  expect(onRepeatConsumed).toHaveBeenLastCalledWith('off');
  expect(ops('play')).toHaveLength(2);
  expect(props.onNext, 'no next song while replays are owed').not.toHaveBeenCalled();
  view.rerender(createElement(Player, { ...props, repeat: 'off', onRepeatConsumed, playing }));
  await report({ positionMs: 1000 });
  await end(4);
  expect(props.onNext, 'both extra plays are done').toHaveBeenCalledTimes(1);
  expect(onRepeatConsumed).toHaveBeenCalledTimes(2);
});

it('infinity never counts down', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  const onRepeatConsumed = vi.fn();
  render(createElement(Player, { ...props, repeat: 'one', onRepeatConsumed, playing: song('one') }));
  await settle();
  await report({ playing: false, ended: true, positionMs: 180000, event: { seq: 2, cause: 'end', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(ops('play')).toHaveLength(1);
  expect(onRepeatConsumed.mock.calls.every(([m]) => m === 'one')).toBe(true);
  expect(props.onNext).not.toHaveBeenCalled();
});

it('an engine that loops the song itself (Android) is not counted a second time by the page', async () => {
  readyUrls.set('one', SRC_ONE);
  held.add(SRC_ONE);
  const onRepeatConsumed = vi.fn();
  render(createElement(Player, { ...props, repeat: 'twice', onRepeatConsumed, playing: song('one') }));
  await settle();
  await report({ positionMs: 0, event: { seq: 2, cause: 'repeat', advanced: false, from: { id: 'one', heardMs: 180000, durationMs: 180000 } } });
  expect(onRepeatConsumed, 'the service already counted this replay and says so itself').not.toHaveBeenCalled();
  expect(ops('play'), 'the engine is already playing it again').toHaveLength(0);
});

it('Play retries the selected recording after a native lookup miss instead of resuming the old deck', async () => {
  render(createElement(Player, { ...props, playing: song('unmatched'), docked: true, canAdvance: false }));
  await settle();
  expect(screen.getByText(/No full recording matched/)).toBeTruthy();
  vi.mocked(api.fullSong).mockResolvedValueOnce({ id: 'recovered01', source: 'match' });
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  await settle();
  expect(api.fullSong).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'unmatched' }), true, [], { foreground: true });
  expect(ops('play')).toHaveLength(0);
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { id: 'unmatched', source: expect.stringContaining('recovered01') } });
  expect(screen.queryByText(/No full recording matched/)).toBeNull();
});

it.each([true, false])('offers encoded, opt-in searches for an unmatched song (phone dock=%s)', async docked => {
  if (!docked) vi.stubGlobal('AirwaveNative', { docker: true });
  const playing = song('private-key');
  playing.track = { ...playing.track, artist: 'A & B', title: '#Title / A+B?' };
  const onPlayReady = vi.fn();
  const view = render(createElement(Player, { ...props, playing, docked, canAdvance: false, onPlayReady }));
  await settle();
  expect(screen.getByText(docked ? /No full recording matched/ : /No playable file in your library/)).toBeTruthy();
  for (const [label, base, field] of [
    ['YouTube Music', 'https://music.youtube.com/search', 'q'],
    ['YouTube', 'https://www.youtube.com/results', 'search_query'],
  ] as const) {
    const link = screen.getByRole('link', { name: `Search ${label} for A & B #Title / A+B?` }) as HTMLAnchorElement;
    const url = new URL(link.href);
    expect(url.origin + url.pathname).toBe(base);
    expect([...url.searchParams]).toEqual([[field, 'A & B #Title / A+B?']]);
    expect(url.hash).toBe('');
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noreferrer');
    expect(link.rel).toContain('noopener');
  }
  expect(onPlayReady).not.toHaveBeenCalled();
  if (!docked) {
    fireEvent.click(screen.getByRole('button', { name: 'Play first ready song' }));
    expect(onPlayReady).toHaveBeenCalledTimes(1);
  }
  vi.mocked(api.fullSong).mockImplementationOnce(() => new Promise(() => {}));
  view.rerender(createElement(Player, { ...props, playing: song('next'), docked, canAdvance: false }));
  await settle();
  expect(screen.queryByRole('group', { name: 'Search for this song' })).toBeNull();
});

it('links the known watch page when the selected recording is unavailable', async () => {
  vi.stubGlobal('AirwaveNative', { docker: true });
  const playing = song('no-file');
  playing.track = { ...playing.track, artist: 'prettifun', artists: ['prettifun'], title: '#FreePretti' };
  render(createElement(Player, { ...props, playing, docked: false, canAdvance: false }));
  await settle();
  const link = screen.getByRole('link', { name: 'Open prettifun #FreePretti on YouTube' });
  expect(link.getAttribute('href')).toBe('https://www.youtube.com/watch?v=dH7sgGK9gdM');
  expect(link.getAttribute('target')).toBe('_blank');
});

it('takes a newly held file while the catalogue is stalled without skipping to the successor', async () => {
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockReturnValueOnce(new Promise(() => {}));
  const playing = { ...song('late-file'), advance: true };
  const onReadyAdvance = vi.fn();
  const view = render(createElement(Player, { ...props, playing, onReadyAdvance }));
  await report({ id: 'late-file', playing: false, waiting: true, buffering: true });
  const source = 'https://music.youtube.com/watch?v=prepared001';
  readyUrls.set('late-file', source);
  held.add(source);
  view.rerender(createElement(Player, { ...props, playing, onReadyAdvance }));
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { id: 'late-file', source } });
  expect(onReadyAdvance).not.toHaveBeenCalled();
  expect(props.onNext).not.toHaveBeenCalled();
});

it('advances past a stalled catalogue row with a preview and ignores the old lookup after handoff', async () => {
  vi.useFakeTimers();
  let resolve!: (result: Awaited<ReturnType<typeof api.fullSong>>) => void;
  vi.mocked(api.fullSong).mockReturnValueOnce(new Promise(r => { resolve = r; }));
  const slow = { ...song('radio-edit'), advance: true };
  slow.playback = { ...slow.playback, preview: 'clip-only' };
  const next = song('prepared');
  readyUrls.set('prepared', 'https://music.youtube.com/watch?v=prepared001');
  const onReadyAdvance = vi.fn(() => view.rerender(createElement(Player, { ...props, playing: next })));
  const view = render(createElement(Player, { ...props, playing: slow, onReadyAdvance }));
  await report({ id: 'radio-edit', playing: false, waiting: true, buffering: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(1400); });
  expect(onReadyAdvance).not.toHaveBeenCalled();
  view.rerender(createElement(Player, { ...props, playing: slow, onReadyAdvance: () => onReadyAdvance() }));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  await settle();
  expect(onReadyAdvance).toHaveBeenCalledOnce();
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { id: 'prepared', source: readyUrls.get('prepared') } });
  resolve({ id: null, timedOut: true, source: 'none' });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(api.fullSong).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Song lookup timed out/)).toBeNull();
  expect(props.onNext).not.toHaveBeenCalled();
});

it.each(['tap','pause','repeat','playing','lost successor','ordered gap'])('does not auto-skip a pending lookup after %s', async kind => {
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockReturnValueOnce(new Promise(() => {}));
  const playing = { ...song('slow'), advance: kind !== 'tap' };
  const onReadyAdvance = vi.fn();
  const view = render(createElement(Player, { ...props, playing, onReadyAdvance, keepOrder: kind === 'ordered gap', repeat: kind === 'repeat' ? 'all' : 'off' }));
  await report({ id: 'slow', playing: kind === 'playing', waiting: kind !== 'playing', playWhenReady: kind !== 'pause' });
  if (kind === 'lost successor') view.rerender(createElement(Player, { ...props, playing }));
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(onReadyAdvance).not.toHaveBeenCalled();
  expect(props.onNext).not.toHaveBeenCalled();
});

it('keeps the ordered selection after both lookup attempts time out with a ready successor', async () => {
  vi.useFakeTimers();
  const miss = { id: null, source: 'none' as const, timedOut: true };
  vi.mocked(api.fullSong).mockResolvedValueOnce(miss).mockResolvedValueOnce(miss);
  const onReadyAdvance = vi.fn();
  const playing = { ...song('ordered-missing'), advance: true };
  render(createElement(Player, { ...props, playing, keepOrder: true, canAdvance: true, docked: true, onReadyAdvance }));
  await report({ id: playing.track.key, playing: false, waiting: true, playWhenReady: true });
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(750); });
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(api.fullSong).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Song lookup timed out/)).toBeTruthy();
  expect(onReadyAdvance).not.toHaveBeenCalled();
  expect(props.onNext).not.toHaveBeenCalled();
});

it('distinguishes source timeouts, failed requests and successful native playback', async () => {
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockResolvedValueOnce({ id: null, source: 'none', timedOut: true })
    .mockRejectedValueOnce({ status: 504 })
    .mockRejectedValueOnce({ status: 502, message: 'private server details' });
  const view = render(createElement(Player, { ...props, docked: true, canAdvance: false, playing: song('slow') }));
  await settle();
  expect(screen.queryByText(/Song lookup timed out/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(750); });
  expect(screen.getByText(/Song lookup timed out/)).toBeTruthy();
  view.rerender(createElement(Player, { ...props, docked: true, canAdvance: false, playing: song('other') }));
  await settle();
  expect(screen.getByText(/complete the song lookup/)).toBeTruthy();
  expect(screen.queryByText(/private server details/)).toBeNull();
  await report({ id: 'other', mediaId: 'other', sounding: 'other', soundingPlaying: true });
  expect(screen.queryByRole('group', { name: 'Search for this song' })).toBeNull();
});

it.each([408,429,503,504])('recovers a selected catalogue pick after one service %i without another tap', async status => {
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockRejectedValueOnce({ status })
    .mockResolvedValueOnce({ id: 'recovered01', source: 'match' });
  render(createElement(Player, { ...props, playing: song('quick') }));
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(760); });
  await settle();
  expect(api.fullSong).toHaveBeenCalledTimes(2);
  expect(api.fullSong).toHaveBeenLastCalledWith(expect.objectContaining({key:'quick'}),true,[],{foreground:true});
  // The source reached JS before the engine's first waiting report.
  await report({ id: 'quick', playing: false, waiting: true, buffering: true });
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { id: 'quick', source: expect.stringContaining('recovered01') } });
});

it.each(['selected another song','started playing'])('cancels a timed-out retry when the listener has %s',async change=>{
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockResolvedValueOnce({id:null,source:'none',timedOut:true});
  const view=render(createElement(Player,{...props,playing:song('abandoned')}));
  await settle();
  if(change==='started playing')await report({id:'abandoned',playing:true});
  else {
    readyUrls.set('replacement',SRC_ONE);
    view.rerender(createElement(Player,{...props,playing:song('replacement')}));
  }
  await act(async()=>{await vi.advanceTimersByTimeAsync(2500);});
  expect(api.fullSong).toHaveBeenCalledOnce();
  expect(props.onNext).not.toHaveBeenCalled();
});

it('keeps a playable timeout result without a second lookup',async()=>{
  vi.useFakeTimers();
  vi.mocked(api.fullSong).mockResolvedValueOnce({id:'playable001',source:'match',timedOut:true});
  render(createElement(Player,{...props,playing:song('usable')}));
  await settle();
  await act(async()=>{await vi.advanceTimersByTimeAsync(2500);});
  expect(api.fullSong).toHaveBeenCalledOnce();
  await report({id:'usable',playing:false,waiting:true});
  expect(ops('load').at(-1)).toMatchObject({song:{source:expect.stringContaining('playable001')}});
});

it('does not resurrect a pick abandoned during a 503 retry', async () => {
  vi.mocked(api.fullSong).mockRejectedValueOnce({ status: 503 });
  const view = render(createElement(Player, { ...props, playing: song('starred') }));
  await settle();
  view.unmount();
  await new Promise(resolve => setTimeout(resolve, 760));
  expect(api.fullSong).toHaveBeenCalledTimes(1);
});

it('a song chosen before its file is here waits in the engine and gets its file when it lands', async () => {
  // Its own link: the local library is shared by the whole file, and other tests made theirs ready.
  const SRC_LATE = 'https://music.youtube.com/watch?v=ccccccccccc';
  sourceHints.set('one', SRC_LATE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  // The link goes with it at once: the service watches for that file itself, page asleep or not.
  expect(ops('load')[0]!['song']).toMatchObject({ id: 'one', ready: false, source: SRC_LATE });
  await report({ playing: false, buffering: true, waiting: true });
  held.add(SRC_LATE);
  // The download finishing is announced by the library; the player re-reads it.
  const { localLibrary } = await import('./engine/local-audio');
  await act(async () => { await localLibrary.ensure(SRC_LATE, 'Song one — A', true); });
  await settle();
  await settle();
  const last = ops('load').at(-1)!;
  expect(last['song']).toMatchObject({ id: 'one', ready: true, source: SRC_LATE });
  expect(last['play'], 'buffering is not a listener pause: the completed file must start without another tap').toBe(true);
});


it('scrubs locally until release, commits one seek, and ignores a stale native position reply', async () => {
  readyUrls.set('one', SRC_ONE); held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ id: 'one', sounding: 'one', positionMs: 15000, durationMs: 180000 });
  const bar = screen.getByRole('slider', { name: 'Position in the song' }) as HTMLInputElement;
  sent.length = 0;
  fireEvent.pointerDown(bar, { pointerId: 1, button: 0 });
  fireEvent.change(bar, { target: { value: '90' } });
  await report({ id: 'one', sounding: 'one', positionMs: 16000, durationMs: 180000 });
  expect(bar.value).toBe('90');
  expect(ops('seek')).toHaveLength(0);
  fireEvent.pointerUp(bar, { pointerId: 1, button: 0 });
  expect(ops('seek')).toEqual([{ op: 'seek', positionMs: 90000 }]);
  await report({ id: 'one', sounding: 'one', positionMs: 16000, durationMs: 180000 });
  expect(bar.value).toBe('90');
  await report({ id: 'one', sounding: 'one', positionMs: 90000, durationMs: 180000 });
  expect(bar.value).toBe('90');
  fireEvent.change(bar, { target: { value: '92' } });
  expect(ops('seek').at(-1)).toEqual({ op: 'seek', positionMs: 92000 });
});

it('cancelling a scrub does not seek or get stuck in drag mode', async () => {
  readyUrls.set('one', SRC_ONE); held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ id: 'one', sounding: 'one', positionMs: 10000, durationMs: 180000 });
  const bar = screen.getByRole('slider', { name: 'Position in the song' }) as HTMLInputElement;
  sent.length = 0;
  fireEvent.pointerDown(bar, { pointerId: 1, button: 0 });
  fireEvent.change(bar, { target: { value: '100' } });
  fireEvent.pointerCancel(bar, { pointerId: 1 });
  expect(ops('seek')).toHaveLength(0);
  expect(bar.value).toBe('10');
  fireEvent.change(bar, { target: { value: '20' } });
  expect(ops('seek')).toEqual([{ op: 'seek', positionMs: 20000 }]);
});


it('a Pause pressed on an earlier song does not pause the next song when its file lands (phone, 0.20.63)', async () => {
  // Phone, 2026-12-05: "Ain't It Different" (a DRM SoundCloud upload, so no stream) waited for its YouTube copy; when
  // that file landed the page loaded it with play=false and it sat silent. A Pause/Play intent belongs to one song.
  readyUrls.set('one', SRC_ONE); held.add(SRC_ONE);
  const SRC_LATE2 = 'https://music.youtube.com/watch?v=ddddddddddd';
  sourceHints.set('two', SRC_LATE2);
  const view = render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ id: 'one', sounding: 'one', soundingPlaying: true, playing: true });
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(ops('pause')).toHaveLength(1);
  await report({ id: 'one', sounding: 'one', playing: false, playWhenReady: false });
  // The listener picks the next song, which is not on the phone yet.
  view.rerender(createElement(Player, { ...props, playing: song('two') }));
  await settle();
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { id: 'two', ready: false } });
  await report({ id: 'two', playing: false, playWhenReady: true, waiting: true, buffering: true });
  sent = [];
  held.add(SRC_LATE2);
  await localLibrary.refresh(SRC_LATE2);
  await settle();
  await settle();
  expect(ops('load').at(-1), 'the earlier song\'s Pause must not carry over to this one').toMatchObject({
    play: true, song: { id: 'two', source: SRC_LATE2, ready: true },
  });
});

it('starts a completed full-song file after native stream lookup stopped waiting with an error', async () => {
  const url = 'https://music.youtube.com/watch?v=errorready1';
  sourceHints.set('one', url);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await report({ playing: false, playWhenReady: true, waiting: false, buffering: false, error: 'This song could not be fetched to this phone.' });
  sent = [];
  held.add(url);
  await localLibrary.refresh(url);
  await settle();
  expect(ops('load').at(-1), 'the completed file must leave failed streaming without another tap').toMatchObject({
    play: true, song: { id: 'one', source: url, ready: true },
  });
});

it('native age rejection immediately resolves one alternate without another Play tap', async () => {
  const playing = song('age-selected');
  playing.track = { ...playing.track, provider: 'ytmusic', platform_id: 'agegate0001' };
  const rejected = 'https://music.youtube.com/watch?v=agegate0001';
  vi.mocked(api.fullSong).mockResolvedValue({ id: 'alternate01', source: 'ytmusic' } as Awaited<ReturnType<typeof api.fullSong>>);
  render(createElement(Player, { ...props, playing }));
  await settle();
  const event = { id: playing.track.key, url: rejected, reason: 'age_verification', sequence: 1 };
  await report({ id: playing.track.key, waiting: true, playing: false, sourceFailure: event });
  await settle(); await settle();
  await report({ id: playing.track.key, waiting: true, playing: false, sourceFailure: event });
  await settle();
  expect(api.fullSong).toHaveBeenCalledTimes(1);
  expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [rejected], { avoid_youtube: true });
  const alternateLoads = ops('load').filter(c => (c['song'] as { source?: string }).source === 'https://music.youtube.com/watch?v=alternate01');
  expect(alternateLoads).toHaveLength(1);
  expect(alternateLoads[0]).toMatchObject({ play: true });
  expect(ops('play')).toHaveLength(0);
});

it('a failed non-preloaded SoundCloud selection uses the same recording resolver with its URL excluded', async () => {
  const playing = song('sc-selected');
  const rejected = 'https://soundcloud.com/artist/unavailable-recording';
  playing.track = { ...playing.track, provider: 'soundcloud', url: rejected };
  vi.mocked(api.fullSong).mockResolvedValueOnce({ id: null, url: rejected, source: 'soundcloud' }).mockResolvedValue({ id: 'scalternate', source: 'ytmusic' });
  render(createElement(Player, { ...props, playing }));
  await settle();
  await act(async () => { sourceErrors.set(rejected, 'Video unavailable'); await localLibrary.refresh(rejected); });
  await settle(); await settle();
  expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [rejected]);
  expect(ops('load').at(-1)?.['song']).toMatchObject({ id: playing.track.key, source: 'https://music.youtube.com/watch?v=scalternate' });
});

it('a superseded resolution and late native failure cannot replace the current selection', async () => {
  let finish!: (value: Awaited<ReturnType<typeof api.fullSong>>) => void;
  vi.mocked(api.fullSong).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  sourceHints.set('old-selected', SRC_ONE);
  sourceHints.set('new-selected', SRC_TWO);
  const view = render(createElement(Player, { ...props, playing: song('old-selected') }));
  await settle();
  await report({ id: 'old-selected', waiting: true, sourceFailure: { id: 'old-selected', url: SRC_ONE, reason: 'age_verification', sequence: 3 } });
  await settle();
  view.rerender(createElement(Player, { ...props, playing: song('new-selected') }));
  await settle();
  const before = ops('load').length;
  await act(async () => { finish({ id: 'lateanswer1', source: 'ytmusic' } as Awaited<ReturnType<typeof api.fullSong>>); });
  await report({ id: 'old-selected', waiting: true, sourceFailure: { id: 'old-selected', url: SRC_ONE, reason: 'age_verification', sequence: 4 } });
  await settle();
  expect(ops('load').length).toBe(before);
  expect(ops('load').at(-1)?.['song']).toMatchObject({ id: 'new-selected', source: SRC_TWO });
});


it('explicit Play after an exhausted source retries the alternate resolver, never the known bad URL', async () => {
  const playing = song('explicit-alternate');
  sourceHints.set(playing.track.key, SRC_ONE);
  render(createElement(Player, { ...props, playing }));
  await settle();
  await report({ id: playing.track.key, waiting: true, sourceFailure: { id: playing.track.key, url: SRC_ONE, reason: 'age_verification', sequence: 8 } });
  await settle(); await settle();
  expect(api.fullSong).toHaveBeenCalledTimes(1);
  await report({ id: playing.track.key, waiting: true, playWhenReady: false, playing: false });
  vi.mocked(api.fullSong).mockResolvedValue({ id: 'retryalt001', source: 'ytmusic' });
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  await settle(); await settle();
  // The URL this song's YouTube id maps to was already refused for age, so the retry skips YouTube too.
  expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [SRC_ONE], { avoid_youtube: true });
  expect(api.fullSong).toHaveBeenCalledTimes(2);
  expect(ops('load').at(-1)).toMatchObject({ play: true, song: { source: 'https://music.youtube.com/watch?v=retryalt001' } });
  expect(ops('play')).toHaveLength(0);
});

it('a transient selected-source failure gets one library retry before resolving an alternate', async () => {
  const playing = song('transient-selected');
  const rejected = 'https://soundcloud.com/artist/transient-source';
  sourceHints.set(playing.track.key, rejected);
  const retry = vi.spyOn(localLibrary, 'retry').mockResolvedValue();
  try {
    render(createElement(Player, { ...props, playing }));
    await settle();
    await act(async () => { sourceErrors.set(rejected, 'connection reset'); await localLibrary.refresh(rejected); });
    await settle();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(api.fullSong).not.toHaveBeenCalled();
    vi.mocked(api.fullSong).mockResolvedValue({ id: 'networkalt1', source: 'ytmusic' });
    await act(async () => { sourceErrors.set(rejected, 'network timed out'); await localLibrary.refresh(rejected); });
    await settle(); await settle();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [rejected]);
  } finally { retry.mockRestore(); }
});

it('keeps the failure on screen after the engine pauses on it, never a bare 0:00 with Pause', async () => {
  const playing = song('visible-failure');
  sourceHints.set(playing.track.key, SRC_ONE);
  render(createElement(Player, { ...props, playing }));
  await settle();
  // The engine refuses the (age-gated) source and no other full recording can be found.
  await report({ id: playing.track.key, waiting: true, playWhenReady: true, playing: false, sourceFailure: { id: playing.track.key, url: SRC_ONE, reason: 'age_verification', sequence: 1 } });
  await settle(); await settle();
  expect(screen.getByRole('status').textContent).toContain('No other full recording');
  // The engine then settles into a paused, silent state (its own error string); the note must remain.
  await report({ id: playing.track.key, waiting: false, playWhenReady: false, playing: false, error: 'Could not play this song' });
  await settle();
  expect(screen.getByRole('status').textContent).toContain('No other full recording');
});

it('never hands the native decoder a catalogue preview after a known YouTube id is age-refused', async () => {
  const playing = song('iron-preview');
  playing.track = { ...playing.track, title: 'What A Fucking Joke', artist: 'Iron Veil', provider: 'ytmusic', platform_id: 'VHK7qgiUwcw' };
  const rejected = 'https://music.youtube.com/watch?v=VHK7qgiUwcw';
  const clip = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/a/p.m4a';
  sourceHints.set(playing.track.key, rejected);
  vi.mocked(api.fullSong).mockResolvedValue({ id: null, source: 'none', preview: { url: clip, provider: 'apple' } } as Awaited<ReturnType<typeof api.fullSong>>);
  render(createElement(Player, { ...props, playing }));
  await settle();
  await report({ id: playing.track.key, waiting: true, playing: false, sourceFailure: { id: playing.track.key, url: rejected, reason: 'age_verification', sequence: 1 } });
  await settle(); await settle();
  // FULL-SONG-ONLY-001: installed apps never substitute a 30-second preview for the full song.
  expect(ops('load').findLast((op) => (op['song'] as { source?: string }).source === clip)).toBeUndefined();
});

it('does not send a catalogue preview while a full recording is still a viable source', async () => {
  const playing = song('walk-it-talk-it');
  playing.playback = { ...playing.playback, preview: 'https://cdns-preview.dzcdn.net/stream/preview.mp3' };
  sourceHints.set(playing.track.key, SRC_ONE);
  render(createElement(Player, { ...props, playing }));
  await settle();
  expect(ops('load').map((x) => (x['song'] as { source?: string }).source)).not.toContain(playing.playback.preview);
  expect(ops('load').at(-1)?.['song']).toMatchObject({ source: SRC_ONE });
});


it('pressing Play on a playing preview rechecks full sources and replaces it when found', async () => {
  const playing = song('wake-playing-preview');
  const clip = 'https://cdns-preview.dzcdn.net/stream/preview.mp3';
  playing.playback = { ...playing.playback, preview: clip };
  vi.mocked(api.fullSong).mockResolvedValueOnce({ id: null, source: 'none', preview: { url: clip, provider: 'deezer' } } as Awaited<ReturnType<typeof api.fullSong>>)
    .mockResolvedValueOnce({ id: 'fullwake001', source: 'match' } as Awaited<ReturnType<typeof api.fullSong>>);
  render(createElement(Player, { ...props, playing }));
  await settle();
  await report({ id: playing.track.key, waiting: false, playing: true, playWhenReady: true });
  await settle();
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await report({ id: playing.track.key, waiting: false, playing: false, playWhenReady: false });
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  await settle(); await settle();
  expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [], { foreground: true });
  expect(ops('load').at(-1)?.['song']).toMatchObject({ source: 'https://music.youtube.com/watch?v=fullwake001' });
});

it('pressing Play on a paused fallback preview rechecks full sources before replaying the clip', async () => {
  const playing = song('wake-up-in-the-sky');
  const clip = 'https://cdns-preview.dzcdn.net/stream/preview.mp3';
  playing.playback = { ...playing.playback, preview: clip };
  vi.mocked(api.fullSong).mockResolvedValueOnce({ id: null, source: 'none', preview: { url: clip, provider: 'deezer' } } as Awaited<ReturnType<typeof api.fullSong>>)
    .mockResolvedValueOnce({ id: 'fullwake001', source: 'match' } as Awaited<ReturnType<typeof api.fullSong>>);
  render(createElement(Player, { ...props, playing }));
  await settle();
  await report({ id: playing.track.key, playing: false, playWhenReady: false, waiting: false });
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  await settle(); await settle();
  expect(api.fullSong).toHaveBeenLastCalledWith(playing.track, true, [], { foreground: true });
  expect(ops('load').at(-1)?.['song']).toMatchObject({ source: 'https://music.youtube.com/watch?v=fullwake001' });
});

// RESUME-PAUSED-001 (owner, 2026-12-05: "opening the app on a fresh listening session didnt start with the song paused").
// Phone log: the reopened page sent `load ya hit play=true` at 2:13 before the engine had reported, so the song started.
it('a restored song waits for the engine\'s first report, then opens paused at its place (Android)', async () => {
  readyUrls.set('back', SRC_ONE); held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: { ...song('back'), resumeAt: 133, restored: true } }));
  await settle();
  expect(ops('load'), 'no guess before the engine has said what it holds').toHaveLength(0);
  await report({ id: 'other', playing: false, playWhenReady: false });
  await settle();
  expect(ops('load').at(-1)).toMatchObject({ play: false, positionMs: 133000, song: { id: 'back' } });
  expect(ops('play')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(ops('play'), 'the listener\'s Play starts it').toHaveLength(1);
});

it('a restored song the engine is still playing in the background keeps playing (never paused by the reopen)', async () => {
  readyUrls.set('back', SRC_ONE); held.add(SRC_ONE);
  render(createElement(Player, { ...props, playing: { ...song('back'), resumeAt: 60, restored: true } }));
  await settle();
  await report({ id: 'back', sounding: 'back', soundingPlaying: true, playing: true, playWhenReady: true, positionMs: 61000 });
  await settle();
  expect(ops('load'), 'following the engine, not reloading it').toHaveLength(0);
  expect(ops('pause')).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
});

it('a new session opens the restored song paused at 0:00 when the engine already reported (Android)', async () => {
  readyUrls.set('back', SRC_ONE); held.add(SRC_ONE);
  await report({ id: 'other', playing: false, playWhenReady: false });
  render(createElement(Player, { ...props, playing: { ...song('back'), restored: true } }));
  await settle();
  expect(ops('load').at(-1)).toMatchObject({ play: false, positionMs: 0, song: { id: 'back' } });
});

// @vitest-environment happy-dom
/**
 * BROWSER-MEDIA-POS-001 (regression, red until approved): while the deck plays, the browser media session must learn
 * the playhead. The OS Previous key reads the published position (restart when past 3 s). Today the position is only
 * published on play, pause and ended, so a song 10 s in still reads ~0 and Previous never restarts it on Windows.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { Player, type Playing } from './Player';
import { resetEngineForTests, setLocalMix, setMixSlider } from './audio-engine';
import { resetBrowserMediaForTests, setBrowserMediaHandlers } from './engine/browser-media-session';

const { held, readyUrls } = vi.hoisted(() => ({
  held: new Set<string>(),
  readyUrls: new Map<string, string>(),
}));

vi.mock('./engine/downloads', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./engine/downloads')>();
  return {
    ...mod,
    downloadsAvailable: () => true,
    playbackActive: () => undefined,
    dl: {
      ...mod.dl,
      cacheConfig: vi.fn(async () => ({ bytes: 0, limitBytes: 1024 ** 3 })),
      local: (url: string) => Promise.resolve({ file: held.has(url) ? { name: 'song.opus', bytes: 1 } : null, running: false }),
      start: () => Promise.resolve({ job: { id: 'j' } }),
    },
  };
});
vi.mock('./engine/queue-audio', () => ({
  queueAudio: {
    readyUrl: (t: { key: string }) => readyUrls.get(t.key) ?? null,
    sourceHint: () => null,
    protect: async () => undefined,
    subscribe: () => () => {},
  },
}));
vi.mock('./api', () => ({
  api: {
    previewUrl: (route: string) => Promise.resolve({ url: `https://cdn.test/${route}.mp3` }),
    fullSong: () => Promise.resolve({ id: null, confident: false }),
    embedLocal: () => Promise.resolve({ embedded: true, already: false, source: 'local', segments: 1, seconds: 1 }),
  },
}));

const LOCAL = 'blob:ready-song';
const SRC = 'https://music.youtube.com/watch?v=dQw4w9WgXcQ';

function param() {
  const p: Record<string, unknown> = {};
  Object.assign(p, {
    value: 1,
    setValueAtTime: () => p, linearRampToValueAtTime: () => p, exponentialRampToValueAtTime: () => p,
    setValueCurveAtTime: () => p, cancelScheduledValues: () => p, cancelAndHoldAtTime: () => p,
  });
  return p;
}
const node = () => ({ connect: (d: unknown) => d, disconnect: () => {}, gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), detune: param(), type: 'peaking' });
class FakeContext {
  state = 'running';
  currentTime = 0;
  destination = node();
  resume = async () => { this.state = 'running'; };
  createGain = () => node();
  createBiquadFilter = () => node();
  createDynamicsCompressor = () => node();
  createAnalyser = () => ({ ...node(), fftSize: 2048, frequencyBinCount: 1024 });
  createMediaElementSource = () => node();
}
function stubMedia() {
  const proto = globalThis.HTMLMediaElement.prototype as unknown as Record<string, unknown>;
  const own = new WeakMap<object, Record<string, unknown>>();
  const bag = (el: object) => {
    let b = own.get(el);
    if (!b) own.set(el, (b = { paused: true, currentTime: 0, duration: 180, readyState: 4, seeking: false, ended: false }));
    return b;
  };
  for (const k of ['paused', 'currentTime', 'duration', 'readyState', 'seeking', 'ended']) {
    Object.defineProperty(proto, k, { configurable: true, get(this: object) { return bag(this)[k]; }, set(this: object, v: unknown) { bag(this)[k] = v; } });
  }
  proto['play'] = async function (this: object) { bag(this)['paused'] = false; };
  proto['pause'] = function (this: object) { bag(this)['paused'] = true; };
  proto['load'] = () => {};
}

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
const settle = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); }); };

// The OS-side session the Player publishes to. Every setPositionState call is recorded.
const positions: number[] = [];
beforeEach(() => {
  positions.length = 0;
  readyUrls.clear(); held.clear();
  stubMedia();
  const g = globalThis as unknown as Record<string, unknown>;
  g['fetch'] = vi.fn(async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(4)]) }) as unknown as Response);
  (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => LOCAL;
  (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: {
      metadata: null, playbackState: 'none', handlers: {},
      setActionHandler(n: string, f: () => void) { (this as unknown as { handlers: Record<string, unknown> }).handlers[n] = f; },
      setPositionState(s: { position: number }) { positions.push(s.position); },
    },
  });
  resetEngineForTests();
  setMixSlider(0);
  setLocalMix(true);
});
afterEach(() => {
  cleanup(); resetEngineForTests(); vi.unstubAllGlobals();
  delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  // The native-session test installs the Android bridge; clear it so later tests see the browser session.
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});

it('publishes the playhead to the OS session when the playing deck advances', async () => {
  readyUrls.set('one', SRC);
  held.add(SRC);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  const deck = document.querySelector('audio') as HTMLAudioElement;
  expect(deck?.getAttribute('src')).toBe(LOCAL);

  // The browser's timeupdate: the playhead is now 10 s into the song.
  deck.currentTime = 10;
  act(() => { deck.dispatchEvent(new Event('timeupdate')); });
  await settle();

  expect(positions.at(-1) ?? -1, 'the OS session last heard position').toBeCloseTo(10, 0);
});

it('publishes the playhead to the Android native session when its deck advances', async () => {
  readyUrls.set('one', SRC);
  held.add(SRC);
  const nativeCalls: string[] = [];
  (window as unknown as { AirwaveNative: { media: (payload: string) => void } }).AirwaveNative = {
    media: (payload: string) => nativeCalls.push(payload),
  };
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  const deck = document.querySelector('audio') as HTMLAudioElement;
  expect(deck?.getAttribute('src')).toBe(LOCAL);

  deck.currentTime = 10;
  act(() => { deck.dispatchEvent(new Event('timeupdate')); });
  await settle();

  const last = JSON.parse(nativeCalls.at(-1) ?? '{}') as { state?: { positionMs?: number } };
  expect(last.state?.positionMs, 'the native session last heard position').toBeCloseTo(10_000, -2);
});

it('restarts a song whose playhead is past 3 s, even when the published position still reads under 3 s', async () => {
  readyUrls.set('one', SRC);
  held.add(SRC);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  const deck = document.querySelector('audio') as HTMLAudioElement;
  expect(deck?.getAttribute('src')).toBe(LOCAL);

  // The first timeupdate at 2.9 s publishes the playhead.
  deck.currentTime = 2.9;
  act(() => { deck.dispatchEvent(new Event('timeupdate')); });
  await settle();
  // The playhead reaches 3.4 s within the same second. The ~1 s throttle skips this publish.
  deck.currentTime = 3.4;
  act(() => { deck.dispatchEvent(new Event('timeupdate')); });
  await settle();
  expect(positions.at(-1) ?? -1, 'precondition: published position still reads under 3 s').toBeCloseTo(2.9, 1);

  // The app's own Previous (App.goPrev) is the one that would go back a song; spy on it.
  const prev = vi.fn();
  const seek = vi.fn();
  setBrowserMediaHandlers({ prev, seek });
  // The OS Previous key, pressed with the live playhead at 3.4 s, must restart the song, not go back a song.
  const session = navigator.mediaSession as unknown as { handlers: Record<string, () => void> };
  session.handlers.previoustrack?.();
  await settle();

  expect(prev, 'Previous at 3.4 s went back a song instead of restarting').not.toHaveBeenCalled();
  expect(seek, 'the restart goes through the seek handler to 0').toHaveBeenCalledWith(0);
  resetBrowserMediaForTests();
});

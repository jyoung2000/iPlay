// @vitest-environment happy-dom
/**
 * MIC-WAIT-001. Owner, 2026-12-05: "when using microphone it says waitinf for microphone perrmissions even when the
 * permissions are already granted". The second it takes the phone to open the microphone was labelled as a wait for
 * permission. It is now "Starting the microphone…", and the permission wording shows only for a real prompt.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { SearchResponse, Track } from './api';
import type * as Api from './api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const track = (k: string): Track =>
  ({ key: k, title: `Song ${k}`, artist: 'Queen', artists: ['Queen'], album: null, duration: 300, artwork: null, preview: null,
    provider: 'ytmusic', platform_id: k, url: null, release: null }) as unknown as Track;
const search = vi.fn((q: string) => Promise.resolve({ query: q, results: [track('t1'), track('t2'), track('t3')], sources: { ytmusic: { state: 'ok', count: 3 } }, ms: 5, bytes: 0 } as unknown as SearchResponse));
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return { ...real, api: { ...real.api, search: (q: string) => search(q), searchLyrics: () => new Promise(() => {}), searchAlbums: () => new Promise(() => {}), searchArtists: () => new Promise(() => {}) } };
});

let permission: 'granted' | 'prompt' | 'unknown' = 'granted';
let open!: (r: unknown) => void;
const prepareSpeech = vi.fn();
vi.mock('./mic-permission', () => ({ micPermission: async () => permission }));
vi.mock('./engine/speech', () => ({ prepareSpeech: () => prepareSpeech(), transcribe: async () => '', queryFromSpeech: (t: string) => t }));
vi.mock('./engine/listen', () => ({
  SAMPLE_RATE: 16_000,
  SILENT_PEAK: 0.01,
  recordMic: () => new Promise((r) => { open = r; }),
  pickWindow: (s: Float32Array) => s,
  makeSignature: async () => ({}),
  peakCount: () => 100,
  signatureUri: () => 'data:audio/vnd.shazam.sig;base64,AA',
  signatureMillis: () => 4000,
}));
const { Search } = await import('./Search');

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  permission = 'granted';
  prepareSpeech.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const tapMic = async () => {
  await act(async () => root.render(<Search seeds={[]} onAdd={() => {}} onPreview={() => {}} />));
  await act(async () => host.querySelector<HTMLButtonElement>('.find__act--mic')!.click());
  await settle();
};
const label = () => host.querySelector('.listen__label')?.textContent ?? '';

it('says it is starting the microphone, not waiting for a permission that is already granted', async () => {
  await tapMic();
  expect(label()).toBe('Starting the microphone…');
  expect(host.textContent).not.toMatch(/permission/i);
});

it('says the same when the device cannot tell', async () => {
  permission = 'unknown';
  await tapMic();
  expect(label()).toBe('Starting the microphone…');
});

it('names the permission only while it is really being asked', async () => {
  permission = 'prompt';
  await tapMic();
  expect(label()).toBe('Waiting for microphone permission…');
});

it('goes to Listening when the microphone opens, and only then starts loading the speech model', async () => {
  await tapMic();
  expect(prepareSpeech).not.toHaveBeenCalled();
  await act(async () => open({ done: new Promise(() => {}), stop: () => {}, cancel: () => {}, device: 'Test mic' }));
  await settle();
  expect(label()).toMatch(/^Listening\./);
  expect(prepareSpeech).toHaveBeenCalledTimes(1);
});

it('a late permission answer never replaces Listening', async () => {
  permission = 'prompt';
  await act(async () => root.render(<Search seeds={[]} onAdd={() => {}} onPreview={() => {}} />));
  await act(async () => host.querySelector<HTMLButtonElement>('.find__act--mic')!.click());
  await settle();
  await act(async () => open({ done: new Promise(() => {}), stop: () => {}, cancel: () => {}, device: 'Test mic' }));
  await settle();
  expect(label()).toMatch(/^Listening\./);
});

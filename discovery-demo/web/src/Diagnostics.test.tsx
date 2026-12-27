// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Diagnostics } from './Diagnostics';
import { api } from './api';
import { liveLog, logEvent, logFailure, logJob, logNativePlayback, report } from './engine/diagnostics';
import { saveJsonFile } from './engine/save-json';

vi.mock('./engine/save-json', () => ({ saveJsonFile: vi.fn(async () => true) }));
beforeEach(() => { liveLog.clear(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('separates Android engine timeouts from a real server 503',()=>{
  logFailure('/api/queue/genres',new Error('The engine did not answer in time.'),503);
  logFailure('/api/hub/sync',new Error('The engine did not answer in time.'),503);
  logFailure('/api/hub/sync',new Error('Music server returned HTTP 503'),503);
  expect(report().events.map(e=>e.slice(25))).toEqual(['queue timeout','sync timeout','sync failed 503']);
});

it('distinguishes Docker playback from full-file transfers without recording a URL or song', () => {
  const s = {id:'private',playWhenReady:true,playing:true,streaming:true,fromHub:true,hubStats:[1,0,0,2]};
  logNativePlayback(s as never);
  logNativePlayback(s as never);
  logNativePlayback({...s,hubStats:[1,0,1,2]} as never);
  logNativePlayback({...s,hubStats:[1,0,1,'private']} as never);
  expect(report().events.map(e => e.slice(25))).toEqual([
    'downloads docker-transfers 1 0 0 2','playback docker-streaming','downloads docker-transfers 1 0 1 2'
  ]);
});

it('requests an automatic refresh on open and reports only new songs from a restored queue', async () => {
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/api/recommend') {
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toMatchObject({ trigger: 'open', refresh: true });
      return new Response(JSON.stringify({ job: 'refresh' }));
    }
    return new Response(JSON.stringify({ job: 'refresh', done: true, found: { added: 3, target: 10, pass: 1 },
      result: { items: Array(220).fill({}) }, sources: { provider: { state: 'failed' } } }));
  });
  vi.stubGlobal('fetch', request);
  const { job } = await api.openFill();
  expect(job).toBe('refresh');
  await api.job(job!);
  expect(report().events.map(e => e.slice(25))).toEqual(['discovery started', 'discovery sources-failed 0 0 0 1', 'discovery done 3 10 1 1']);
});

it('records why a discovery did not start without logging request or provider details', async () => {
  const responses = [
    { job: null, skip: 'queue-full' }, { job: null, skip: 'data-paused' },
    { job: null, skip: 'stopped' }, { job: null, active_job: 'PRIVATE' },
    { job: null, skip: 'cooldown' }, { job: null, skip: 'auto-off' }, { job: null, skip: 'no-seeds' },
    { job: null, skip: 'PRIVATE', reason: 'PRIVATE' },
  ];
  for (const response of responses) {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(response)));
    await api.openFill();
  }
  expect(report().events.map(e => e.slice(25))).toEqual([
    'discovery queue-full', 'discovery data-paused', 'discovery stopped', 'discovery busy',
    'discovery cooldown', 'discovery auto-off', 'discovery no-seeds',
  ]);
});

it('distinguishes Android audio waits from pauses and never includes the song or error text', () => {
  const snapshot = { rev: 2, id: 'private', playWhenReady: true, playing: false };
  for (const update of [{ waiting: true }, { waiting: true }, { buffering: true }, { playing: true, streaming: true },
    { playWhenReady: false }, { error: 'private' }]) logNativePlayback({ ...snapshot, ...update } as never);
  expect(report().events.map(e => e.slice(25))).toEqual([
    'playback waiting', 'playback buffering', 'playback streaming', 'playback paused', 'playback failed',
  ]);
});

it('counts returned matches independently of queue size and identifies audio lookup failures privately', () => {
  const result = { added: 16, asked: 50, queue: { items: Array(295).fill({}) } };
  logJob({ job: 'hidden', done: true, result, sources: { a: { state: 'failed' }, b: { state: 'failed' } } } as never);
  logJob({ job: 'similar', done: true, result: { added: 100, queue: { items: Array(100) } } } as never);
  logFailure('/api/embed-local', new Error('hidden'), 404);
  logFailure('/api/preview-url/deezer/123456', new Error('hidden'), 404);
  expect(report().events.map(s => s.slice(25))).toEqual([
    'discovery sources-failed 0 0 0 2', 'discovery done 16 50 0 2', 'discovery done 100 0 0 0', 'audio-cache failed 404', 'preview failed 404',
  ]);
});

it('distinguishes route families without saving IDs, queries or unrecognized paths', () => {
  for (const path of ['radio/analyse', 'radio/genres', 'search/artists?q=PRIVATE', 'artist/PRIVATE',
    'feedback/state', 'saved', 'mood/manual', 'seeds', 'profile', 'genres', 'identify/audio', 'model/selftest',
    'health', 'jobs/PRIVATE', 'queue/restore', 'history/queue', 'playlists/mix', 'hub/sync?token=PRIVATE',
    'radio-PRIVATE', '__proto__', 'PRIVATE']) {
    logFailure('/api/' + path, new Error('PRIVATE'), 500);
  }
  logFailure('/api/radio/genres', new DOMException('PRIVATE', 'AbortError'), 500);
  expect(report().events.map(line => line.slice(25))).toEqual([
    'radio', 'radio', 'search', 'artist', 'feedback', 'library', 'mood', 'seeds', 'profile', 'genres',
    'identify', 'model', 'status', 'discovery', 'queue', 'history', 'library', 'sync', 'api', 'api', 'api',
  ].map(area => area + ' failed 500'));
});

it('keeps more than 200 events and omits provider messages, search terms and identifiers', () => {
  for (let n = 0; n < 240; n++) logEvent('downloads', 'active', n);
  logFailure('/api/search?q=PRIVATE', new Error('https://PRIVATE'), 500);
  const job = { job: 'PRIVATE', phase: 'gathering', progress: 'PRIVATE', sources: { a: { state: 'failed', detail: 'PRIVATE' } },
    done: false, result: null, elapsed_ms: 10, error: null };
  logJob(job);
  logJob(job);
  expect(report().events).toHaveLength(242);
  expect(report().events.at(-1)).toContain('discovery gathering 0 0 0 1');
  expect(report().events.at(-2)).toContain('search failed 500');
  expect(JSON.stringify(report())).not.toContain('PRIVATE');
});

it('streams, exports, explicitly submits to a configured environment and clears the report', async () => {
  const send = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('AirwaveNative', { sendToCodex: send, version: () => '0.20.110' });
  render(<Diagnostics />);
  act(() => logEvent('discovery', 'stop'));
  expect(screen.getByLabelText('Live events').textContent).toContain('discovery stop');
  fireEvent.click(screen.getByText('Export logs'));
  await screen.findByText('Log exported.');
  expect(JSON.parse(vi.mocked(saveJsonFile).mock.calls[0]![1])).toEqual(report());
  fireEvent.change(screen.getByLabelText('Codex environment ID'), { target: { value: 'env_test' } });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Send to Codex for a fix'));
  await waitFor(() => expect(send).toHaveBeenCalledWith('env_test', report().events));
  fireEvent.click(screen.getByText('Clear logs'));
  expect(report().events).toEqual([]);
});

it('copies a request and opens Codex without placing events in the URL', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  logEvent('playback', 'paused');
  render(<Diagnostics />);
  fireEvent.click(screen.getByText('Copy and open Codex'));
  await waitFor(() => expect(open).toHaveBeenCalledWith('https://chatgpt.com/codex', '_blank', 'noopener,noreferrer'));
  expect(write).toHaveBeenCalledWith(expect.stringContaining('playback paused'));
});

it('copies only sanitized log text, newest first, including older rows without opening Codex', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  render(<Diagnostics />);
  const copy = screen.getByRole('button', {name:'Copy logs'}) as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  act(() => {
    for (let i = 0; i < 501; i++) logEvent('downloads', 'active', i);
    logFailure('/api/search?q=PRIVATE',new Error('https://PRIVATE'),500);
  });
  fireEvent.click(copy);
  await screen.findByText('Logs copied.');
  const text = write.mock.calls[0]![0];
  expect(text.split('\n').length).toBe(502);
  expect(text.startsWith(screen.getByLabelText('Live events').textContent!)).toBe(true);
  expect(text.endsWith('downloads active 0')).toBe(true);
  expect(text).not.toMatch(/PRIVATE|Codex|jyoung2000/);
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole('link')).toBeNull();
});

it('copies a frozen Safari clock and startup events without media paths or unrelated data', async () => {
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'guest',version:()=> '0.20.145'});
  const write=vi.spyOn(navigator.clipboard,'writeText').mockResolvedValue();
  logEvent('playback','timeout',1,2,0,46);
  logEvent('discovery','profiling',3);
  render(<><audio data-deck="a" preload="none" src="/hub/apple-queue/PRIVATE/queue.m3u8"/><Diagnostics /></>);
  fireEvent.click(screen.getByRole('button',{name:'Copy playback details'}));
  await screen.findByText('Playback details copied.');
  const text=write.mock.calls[0]![0];
  expect(text).toContain('playback timeout 1 2 0 46');
  expect(text).toContain('"source":"playlist","clockMs":0');
  expect(text).not.toMatch(/PRIVATE|apple-queue|discovery|guest/);
});

it('copies selected log text on HTTP LAN and exposes a manual fallback when denied', async () => {
  vi.stubGlobal('navigator', {});
  const exec = vi.fn((command: string) => command === 'copy' &&
    (document.activeElement as HTMLTextAreaElement).value.endsWith('playback docker-streaming'));
  const previous = Object.getOwnPropertyDescriptor(document, 'execCommand');
  Object.defineProperty(document, 'execCommand', {value:exec, configurable:true});
  try {
    logEvent('playback', 'docker-streaming');
    render(<Diagnostics />);
    const copy = screen.getByRole('button', {name:'Copy logs'});
    copy.focus();
    fireEvent.click(copy);
    await screen.findByText('Logs copied.');
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.activeElement).toBe(copy);
    expect(document.querySelector('textarea')).toBeNull();
    exec.mockReturnValue(false);
    fireEvent.click(copy);
    const manual = await screen.findByLabelText('Report to copy') as HTMLTextAreaElement;
    expect(manual.value).toBe(screen.getByLabelText('Live events').textContent);
    expect(manual.readOnly).toBe(true);
  } finally {
    if (previous) Object.defineProperty(document,'execCommand',previous);
    else Reflect.deleteProperty(document,'execCommand');
  }
});

it('groups discovery failures by fixed provider code and category, never by the private seed',()=>{
 logJob({job:'PRIVATE',done:true,sources:{
   'ytmusic-radio:PRIVATE':{state:'failed',detail:'HTTP 403'},
   'seed-ytm-match:PRIVATE':{state:'failed',detail:'HTTP 401'},
   'soundcloud-recommended:PRIVATE':{state:'failed',detail:'HTTP 429'},
   'spotify-search:PRIVATE':{state:'failed',detail:'network timeout'},
 }} as never);
 expect(report().events.map(e=>e.slice(25))).toEqual([
   'status sources-failed 1 1 2','status sources-failed 3 0 1','status sources-failed 4 2 1',
   'discovery sources-failed 1 2 1 0','discovery done 0 0 0 4'
 ]);
});

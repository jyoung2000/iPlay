// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RadioStation } from './radio';

const f = vi.hoisted(() => ({ output: vi.fn(), native: vi.fn() }));
vi.mock('../audio-engine', () => ({ radioOutput: f.output }));
vi.mock('./radio-transport', () => ({ radioNative: f.native, radioNativeTimeout: () => 1000 }));
vi.mock('./radio-feeds', () => ({ publisherBroadcast: async () => null, icecastBroadcast: async () => null }));
const { radioSession } = await import('./radio-client');

const station: RadioStation = {
  id:'test', name:'Test', url:'https://station.example.test/live', homepage:'', image:'',
  country:'', region:'', countryCode:'', language:'', tags:[], codec:'MP3', bitrate:128,
  latitude:null, longitude:null,
};
let paused = false;
const ops = () => f.native.mock.calls.map(([q]) => q.op);
function graph(state: AudioContextState) {
  const ctx = { state, currentTime:0, resume:vi.fn(async () => { ctx.state = 'running'; }) };
  f.output.mockReturnValue({ctx,dispose:vi.fn()});
  return ctx;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true});
  paused = false;
  f.output.mockReset().mockReturnValue(null);
  f.native.mockReset().mockImplementation(async q => {
    if (q.op === 'metadata') return {title:null,state:'unavailable',checkedAt:Date.now()};
    if (q.op === 'pause') paused = q.paused;
    if (q.op === 'live') paused = false;
    return {id:'ring',stationId:station.id,native:false,paused,position:0,received:0,oldest:0,heard:0};
  });
});
afterEach(async () => {
  await radioSession.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('only polls for an external native radio session outside Docker', async () => {
  await radioSession.restore();
  await vi.advanceTimersByTimeAsync(5000);
  await radioSession.restore();
  expect(ops()).toEqual([]);
  vi.stubGlobal('AirwaveNative',{docker:false});
  await radioSession.restore();
  expect(ops()).toEqual(['state']);
});

it('shows a missing browser output without opening a silent station or polling it', async () => {
  await radioSession.start(station);
  expect(radioSession.get().error).toMatch(/Web Audio/);
  expect(ops()).toEqual([]);
  graph('running');
  await radioSession.start(station);
  expect(radioSession.get().error).toBeNull();
  expect(ops()).toContain('pull');
});

it('wakes on the original station tap, Resume and Go live, never on Pause', async () => {
  const ctx = graph('interrupted');
  const start = radioSession.start(station);
  expect(ctx.resume).toHaveBeenCalledOnce();
  expect(ops()).not.toContain('start');
  await start;
  expect(ops()).toContain('pull');
  ctx.state = 'suspended';
  await radioSession.pause();
  expect(ctx.resume).toHaveBeenCalledOnce();
  const resume = radioSession.pause();
  expect(ctx.resume).toHaveBeenCalledTimes(2);
  await resume;
  ctx.state = 'interrupted';
  await radioSession.goLive();
  expect(ctx.resume).toHaveBeenCalledTimes(3);
  expect(ops()).toContain('live');
});

it('leaves the server paused if the browser blocks resume', async () => {
  const ctx = graph('running');
  await radioSession.start(station);
  await radioSession.pause();
  ctx.state = 'suspended';
  ctx.resume.mockRejectedValueOnce(Error('blocked'));
  await expect(radioSession.pause()).rejects.toThrow(/Allow audio/);
  expect(paused).toBe(true);
  await radioSession.pause();
  expect(paused).toBe(false);
});

it('bounds a browser resume that never settles and ignores completion after Stop', async () => {
  const ctx = graph('suspended');
  ctx.resume.mockReturnValueOnce(new Promise<void>(() => {}));
  const start = radioSession.start(station);
  await vi.advanceTimersByTimeAsync(3000);
  await start;
  expect(radioSession.get().error).toMatch(/Allow audio/);
  const retry = radioSession.start(station);
  await radioSession.stop();
  await retry;
  expect(ops()).not.toContain('start');
  expect(radioSession.get().station).toBeNull();
});

it('lets Android own the native output without a browser graph', async () => {
  vi.stubGlobal('AirwaveNative',{docker:false});
  f.native.mockResolvedValue({native:true,stationId:station.id,id:'native',paused:false,heard:0,position:0});
  await radioSession.start(station);
  expect(ops()).toContain('start');
  expect(radioSession.get().error).toBeNull();
});

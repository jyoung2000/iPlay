// MIC-WAIT-001: the screen only says it is waiting for permission when the permission is really still to be given.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { micPermission } from './mic-permission';

const g = globalThis as { AirwaveNative?: unknown; navigator?: unknown };
const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const setNav = (v: unknown) => Object.defineProperty(globalThis, 'navigator', { value: v, configurable: true });
afterEach(() => {
  delete g.AirwaveNative;
  if (nav) Object.defineProperty(globalThis, 'navigator', nav);
});

describe('micPermission', () => {
  it('asks the Android shell, which knows: granted', async () => {
    g.AirwaveNative = { micGranted: () => true };
    expect(await micPermission()).toBe('granted');
  });
  it('asks the Android shell: not yet granted is a real wait', async () => {
    g.AirwaveNative = { micGranted: () => false };
    expect(await micPermission()).toBe('prompt');
  });
  it('an older shell without the call, or one that throws, is unknown and never claims a wait', async () => {
    g.AirwaveNative = { micGranted: () => { throw new Error('gone'); } };
    expect(await micPermission()).toBe('unknown');
    g.AirwaveNative = {};
    setNav({});
    expect(await micPermission()).toBe('unknown');
  });
  it('uses the Permissions API elsewhere (Windows)', async () => {
    const query = vi.fn(async () => ({ state: 'granted' }));
    setNav({ permissions: { query } });
    expect(await micPermission()).toBe('granted');
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });
    setNav({ permissions: { query: async () => ({ state: 'prompt' }) } });
    expect(await micPermission()).toBe('prompt');
  });
  it('a refusal or an API that rejects is not a wait', async () => {
    setNav({ permissions: { query: async () => ({ state: 'denied' }) } });
    expect(await micPermission()).toBe('unknown');
    setNav({ permissions: { query: async () => { throw new TypeError('no such permission'); } } });
    expect(await micPermission()).toBe('unknown');
  });
});

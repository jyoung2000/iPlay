import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActiveDiscoveryTicker } from './active-discovery';

const state = (over: Record<string, unknown> = {}) => ({ playing: true, pageLive: false, mediaId: 'song-a', ...over });

describe('active playback discovery ticker', () => {
  afterEach(() => vi.useRealTimers());

  it('starts one discovery after five uninterrupted minutes of actual playback', () => {
    vi.useFakeTimers();
    const discover = vi.fn();
    const ticker = new ActiveDiscoveryTicker(discover);
    ticker.update(state());
    ticker.update(state({ positionMs: 10_000 }));
    vi.advanceTimersByTime(299_999);
    expect(discover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(discover).toHaveBeenCalledTimes(1);
    ticker.dispose();
  });

  it('does not search while paused, buffering, on another queue, or with the UI owning playback', () => {
    vi.useFakeTimers();
    const discover = vi.fn();
    const ticker = new ActiveDiscoveryTicker(discover);
    for (const invalid of [
      state({ playing: false }),
      state({ playing: false, buffering: true }),
      state({ mediaId: 'playlist/list/track/song-a' }),
      state({ pageLive: true }),
      state({ mediaId: 'radio:station' }),
    ]) {
      ticker.update(invalid);
      vi.advanceTimersByTime(300_000);
    }
    expect(discover).not.toHaveBeenCalled();
    ticker.dispose();
  });

  it('resets the interval on pause and resumes only after another full interval', () => {
    vi.useFakeTimers();
    const discover = vi.fn();
    const ticker = new ActiveDiscoveryTicker(discover);
    ticker.update(state());
    vi.advanceTimersByTime(240_000);
    ticker.update(state({ playing: false }));
    vi.advanceTimersByTime(240_000);
    ticker.update(state());
    vi.advanceTimersByTime(299_999);
    expect(discover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(discover).toHaveBeenCalledTimes(1);
    ticker.dispose();
  });

  it('aborts an in-flight callback immediately when playback pauses', async () => {
    vi.useFakeTimers();
    const captured: { signal?: AbortSignal } = {};
    const discover = vi.fn((_key: string, _current: () => boolean, currentSignal: AbortSignal) => {
      captured.signal = currentSignal;
      return new Promise<void>((resolve) => currentSignal.addEventListener('abort', () => resolve(), { once: true }));
    });
    const ticker = new ActiveDiscoveryTicker(discover);
    ticker.update(state());
    await vi.advanceTimersByTimeAsync(300_000);
    expect(captured.signal?.aborted).toBe(false);
    ticker.update(state({ playing: false }));
    expect(captured.signal?.aborted).toBe(true);
    ticker.dispose();
  });

  it('does not overlap a slow discovery; it waits until the current task settles before starting another interval', async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const discover = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const ticker = new ActiveDiscoveryTicker(discover);
    ticker.update(state());
    await vi.advanceTimersByTimeAsync(300_000);
    expect(discover).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(discover).toHaveBeenCalledTimes(1);
    resolve();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(discover).toHaveBeenCalledTimes(2);
    ticker.dispose();
  });

  it('starts a fresh interval after playback resumes while an earlier run is still settling', async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const discover = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const ticker = new ActiveDiscoveryTicker(discover);
    ticker.update(state());
    await vi.advanceTimersByTimeAsync(300_000);
    ticker.update(state({ playing: false }));
    ticker.update(state());
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(discover).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(discover).toHaveBeenCalledTimes(2);
    ticker.dispose();
  });
});

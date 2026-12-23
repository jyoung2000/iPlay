import { afterEach, expect, it, vi } from 'vitest';
import { api, type Track } from '../api';
import { dl } from './downloads';
import { carPanel } from './car-panel';
import { listeningId } from './session';
import { CarHistory, HISTORY_LIST } from './car-history';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('rechecks playback and update state before an idle refill and rotates feedback only after success', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) });
  let due = false, updating = false;
  vi.stubGlobal('window', { AirwaveNative: { sessionDue: () => due, musicPaused: () => updating } });
  const original = listeningId();
  const clear = vi.fn(async () => {});
  const run = () => carPanel('idle-refresh', { clear });
  await expect(run()).rejects.toThrow();
  due = updating = true;
  await expect(run()).rejects.toThrow();
  expect(clear).not.toHaveBeenCalled();
  updating = false;
  clear.mockRejectedValueOnce(new Error('busy'));
  await expect(run()).rejects.toThrow('busy');
  expect(listeningId()).toBe(original);
  expect(await run()).toEqual({ cleared: true, fresh: true });
  expect(clear).toHaveBeenLastCalledWith(true);
  expect(listeningId()).not.toBe(original);
});

it('builds a playable car context from feedback and the queue without replacing Now playing on browse', async () => {
  const store = await Store.open(new MemoryBackend());
  const played = { key: 'dz:5', title: 'Earlier', artists: ['Artist'], provider: 'deezer' };
  const queued = { ...played, key: 'dz:6', title: 'Current' };
  await store.addFeedback('play', played.key, 'complete', 'Artist', played, null);
  const queue = { items: [{ track: queued }] };
  await store.put('last_result', queue);
  const local = new LocalApi({ store, encoder: null, port: { request: async () => { throw new Error('unexpected network request'); } } });
  const response = await local.handle('POST', '/api/history/queue', { keys: [queued.key, 'unknown', played.key, queued.key] });
  expect(response.body).toMatchObject({ tracks: [queued, played] });
  const prefix = 'playlist/' + HISTORY_LIST + '/track/';
  expect(local.carHistory.contextOf(prefix + 'dz%3A5')).toMatchObject({
    index: 1, ids: [prefix + 'dz%3A6', prefix + 'dz%3A5'], tracks: [queued, played],
  });
  expect(store.get('last_result')).toEqual(queue);
});

it('browses seven days newest first and resolves a selection to the full history queue', async () => {
  const now = Date.now();
  const track = (key: string) => ({ key, artist: 'A', title: key } as Track);
  const plays = ['old', 'b', 'unknown', 'a', 'playlist/list/track/b'].map((id, i) => ({
    id, artist: 'A', title: id, at: i ? now - (5 - i) * 1000 : now - 8 * 86400000,
  }));
  vi.spyOn(dl, 'listeningHistory').mockResolvedValue({ plays });
  const history = new CarHistory();
  vi.spyOn(api, 'historyQueue').mockImplementation(async keys => ({
    tracks: history.replace(keys, k => k === 'unknown' ? undefined : track(k)),
  }));
  const answer = await carPanel('history');
  expect(answer.songs?.map(s => s.id)).toEqual(['b', 'a']);
  const id = 'playlist/' + HISTORY_LIST + '/track/a';
  const selected = history.contextOf(id);
  expect(selected?.index).toBe(1);
  expect(selected?.tracks.map(t => t.key)).toEqual(['b', 'a']);
  expect(history.contextOf(id + 'x')).toBeNull();
  history.replace([], track);
  expect(history.contextOf(id)).toBeNull();
});

it('applies individual slider changes, mood locks and clears through the settings owner', async () => {
  const save = vi.fn(async () => {});
  const mood = vi.fn(async () => {});
  const clear = vi.fn(async () => {});
  vi.spyOn(api, 'settings').mockResolvedValue({ adventurous: 1, newness: 0.5, popularity: 0.5 } as never);
  vi.spyOn(api, 'moodManual').mockResolvedValue({ genres: [{ label: 'Jazz' }], leading: [], locked: true } as never);
  const ask = (action: string) => carPanel(action, { save, mood, clear });
  expect(await ask('read')).toMatchObject({ locked: true, leading: ['Jazz'] });
  for (const dial of ['adventurous', 'newness', 'popularity']) {
    await ask(dial + '/30');
    expect(save).toHaveBeenLastCalledWith({ [dial]: 0.3 });
  }
  await ask('reset');
  expect(save).toHaveBeenLastCalledWith({ adventurous: 1, newness: 0.5, popularity: 0.5 });
  await expect(ask('popularity/150')).rejects.toThrow();
  await ask('lock'); await ask('unlock'); await ask('clear-mood');
  expect(mood.mock.calls).toEqual([[{ locked: true }], [{ locked: false }], [{ genres: [], blank: true, locked: false }]]);
  expect(clear).not.toHaveBeenCalled();
  expect(await ask('clear-queue')).toEqual({ cleared: true });
  expect(clear).toHaveBeenCalledTimes(1);
});

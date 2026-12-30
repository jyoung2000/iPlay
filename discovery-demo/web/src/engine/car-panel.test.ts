import { afterEach, expect, it, vi } from 'vitest';
import { api, type Track } from '../api';
import { dl } from './downloads';
import { carPanel } from './car-panel';
import * as downloads from './downloads';
import { BUILT_IN_ALGORITHM, BUILT_IN_ID, createFrom } from './algorithms';
import { forgetPhoneProfile, receiveProfile } from './phone-profile';
import { listeningId } from './session';
import { CarHistory, HISTORY_LIST } from './car-history';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('refreshes the two car lists independently and passes the exact recording through', async () => {
  const track = { key: 'dz:7', title: 'Beacon', artists: ['Blue'], provider: 'deezer', platform_id: '7' } as Track;
  const release = { ...track, key: 'dz:9', title: 'Storm', platform_id: '9', release: { date: new Date().toISOString().slice(0, 10) } };
  vi.spyOn(api, 'feedbackState').mockResolvedValue({ state: {} } as never);
  vi.spyOn(api, 'settings').mockResolvedValue({ mood_queue: false } as never);
  vi.spyOn(api, 'saved').mockResolvedValue({ items: [] } as never);
  vi.spyOn(api, 'last').mockResolvedValue({ items: [] } as never);
  const lists = vi.spyOn(api, 'playlists').mockResolvedValue({ lists: [{ items: [{ key: track.key, track }] }] } as never);
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [{ name: 'Blue' }] } as never);
  const artist = vi.spyOn(api, 'artist').mockResolvedValue({ artist: { songs: [release], singles: [], albums: [] } } as never);
  expect(await carPanel('quick-refresh')).toMatchObject({ grid: 'quick', songs: [{ id: track.key, track }] });
  expect(artist).not.toHaveBeenCalled();
  expect(await carPanel('starred-refresh')).toMatchObject({ grid: 'starred', songs: [{ id: release.key, track: release }] });
  expect(lists).toHaveBeenCalledTimes(1);
  expect(artist).toHaveBeenCalledWith(expect.objectContaining({ refresh: true }), expect.anything());
});

it('keeps background car picks in tap order even during a slow lookup', async () => {
  const one = { key: 's1', title: 'First', artists: ['A'] } as Track;
  const two = { ...one, key: 's2', title: 'Second' };
  const write = vi.spyOn(api, 'queueAdd').mockResolvedValue({} as never);
  const preparePick = vi.fn();
  let answer!: (track: Track) => void;
  const pending = new Promise<Track>(resolve => { answer = resolve; });
  const first = carPanel('queue-pick', { preparePick, resolvePick: () => pending }, { key: one.key, after: null });
  const next = carPanel('queue-pick', { preparePick }, { key: two.key, after: one.key, track: two });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(write).not.toHaveBeenCalled();
  answer(one);
  await Promise.all([first, next]);
  expect(preparePick.mock.calls).toEqual([[one], [two]]);
  expect(write).toHaveBeenNthCalledWith(1, expect.objectContaining({ pickedFirst: true, track: one }), null);
  expect(write).toHaveBeenNthCalledWith(2, expect.objectContaining({ queuedAfter: one.key, track: two }), one.key);
});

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

it('uses the linked listener on the car, switches both ways and rejects stale choices even during mood outages', async () => {
  const drive = createFrom(BUILT_IN_ALGORITHM,'Drive','drive');
  const settings = { algorithms:[drive], active_algorithm:BUILT_IN_ID };
  vi.spyOn(api,'settings').mockImplementation(async () => settings as never);
  vi.spyOn(api,'moodManual').mockRejectedValue(new Error('unavailable'));
  vi.stubGlobal('window',{AirwaveNative:{hubAvailable:() => true}});
  const link=vi.spyOn(downloads,'hubRequest').mockResolvedValue({connected:true,library:'one'});
  receiveProfile('one',{name:'bob',avatar:null});
  const onChange = vi.fn();
  const save = vi.fn(async patch => Object.assign(settings,patch));
  const ask = (action:string) => carPanel(action,{save,onChange});
  try {
    expect(await ask('read')).toMatchObject({ algorithms:[
      {id:BUILT_IN_ID,name:"bob's default",active:true},{id:'drive',name:'Drive',active:false}
    ] });
    expect(save).not.toHaveBeenCalled();
    receiveProfile('one',{name:'Bobby',avatar:null});
    expect(await ask('read')).toMatchObject({algorithms:[{name:"Bobby's default",active:true},{name:'Drive'}]});
    expect(await ask('algorithm/drive')).toMatchObject({algorithms:[{active:false},{active:true}]});
    expect(save).toHaveBeenCalledWith({active_algorithm:'drive'});
    link.mockResolvedValue({connected:true,library:'two'});
    expect(await ask('algorithm/'+BUILT_IN_ID)).toMatchObject({algorithms:[{name:'jPlay default',active:true},{active:false}]});
    settings.algorithms.length=0;
    await expect(ask('algorithm/drive')).rejects.toThrow('unavailable');
    expect(save).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(2);
  } finally { forgetPhoneProfile(); }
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
  expect(save).toHaveBeenLastCalledWith({ adventurous: 0.5, newness: 0.5, popularity: 0.5 });
  await expect(ask('popularity/150')).rejects.toThrow();
  await ask('lock'); await ask('unlock'); await ask('clear-mood');
  expect(mood.mock.calls).toEqual([[{ locked: true }], [{ locked: false }], [{ genres: [], blank: true, locked: false }]]);
  expect(clear).not.toHaveBeenCalled();
  expect(await ask('clear-queue')).toEqual({ cleared: true });
  expect(clear).toHaveBeenCalledTimes(1);
});

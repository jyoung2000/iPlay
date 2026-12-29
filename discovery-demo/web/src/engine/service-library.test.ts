import { describe, expect, it, vi } from 'vitest';
import type { PlaylistSummary, Track } from '../api';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { LibraryContexts } from './service-actor';
import { ServiceLibrary } from './service-library';

const track = (key: string) => ({ key, title: key, provider: 'deezer', platform_id: key, artists: ['Artist'], duration: 180 }) as Track;
const initial = () => ({ songs: [{ id: 'queue' }], playlists: [], tracks: [track('queue')] });
const row = (id: string, name: string, keys: string[]) => ({ id, name, items: keys.map(key => ({ key, track: track(key) })) }) as PlaylistSummary;

describe('phone and Android Auto use the same saved playlists', () => {
  it('serves launch flags, empty seeds and car lists without profiling or enriching the library',async()=>{
    const store=await Store.open(new MemoryBackend());
    const api=new LocalApi({store,encoder:null,port:{request:async()=>{throw Error('no network')}}});
    const taste=vi.spyOn(api,'taste');
    const full=vi.spyOn(api as any,'playlistsNow');
    const genres=vi.spyOn(api as any,'knownGenres');
    await store.put('list_tracks',{b:track('b'),a:track('a')});
    await store.put('playlists',[{id:'one',name:'One',created:1,entries:[{key:'b',added:2},{key:'a',added:1}]}]);
    await store.addFeedback('local','b','like','artist',{...track('b')},0);
    expect((await api.handle('GET','/api/seeds')).body).toMatchObject({seeds:[],playlist:null,can_restore:false});
    expect((await api.handle('GET','/api/feedback/state?flags=1')).body).toEqual({state:{b:{like:true}},events:1});
    expect(api.servicePlaylists()[0]?.items.map(i=>i.track?.key)).toEqual(['b','a']);
    expect(taste).not.toHaveBeenCalled();
    expect(genres).not.toHaveBeenCalled();
    expect(full).not.toHaveBeenCalled();
    expect((await api.handle('GET','/api/feedback/state')).body).toHaveProperty('taste');
  });
  it('refreshes ready files without rebuilding every playlist from listening history on queue ticks', async () => {
    let url: string | null = null;
    const read = vi.fn(async () => [row('list', 'List', ['a'])]);
    const publish = vi.fn();
    const library = new ServiceLibrary({ initial: initial(), contexts: new LibraryContexts(initial()),
      read, publish, source: () => url });
    await library.refresh();
    url = 'https://music.youtube.com/watch?v=fixture0001';
    await library.refresh('sources');
    await library.refresh('sources');
    expect(read).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
    url = null;
    await library.refresh('sources');
    expect(publish).toHaveBeenCalledTimes(3);
    read.mockResolvedValue([]);
    await library.refresh();
    await library.refresh('sources');
    expect(library.snapshot().playlists).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps a cleared and refilled queue across playlist refreshes', async () => {
    const before = { songs: [{ id: 'old' }], playlists: [], tracks: [track('old')] };
    const contexts = new LibraryContexts(before);
    const library = new ServiceLibrary({ initial: before, contexts, read: async () => [], publish: () => {} });
    library.replaceQueue([]);
    await library.refresh();
    expect(contexts.contextOf('old')).toBeNull();
    library.replaceQueue([track('new')]);
    await library.refresh();
    expect(contexts.contextOf('new')?.ids).toEqual(['new']);
  });
  it('does not acknowledge or publish a playlist before its backend commit', async () => {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { reached = r; });
    class SlowBackend extends MemoryBackend {
      override async put(table: import('./store').Table, key: string, value: unknown) {
        if (table === 'kv' && key === 'playlists') { reached(); await gate; }
        await super.put(table, key, value);
      }
      override async putMany(table: import('./store').Table, entries: [string, unknown][]) {
        reached(); await gate;
        for (const [key, value] of entries) await super.put(table, key, value);
      }
    }
    const backend = new SlowBackend();
    const store = await Store.open(backend);
    const api = new LocalApi({ store, port: { request: async () => { throw new Error('no network'); } }, encoder: null, spotifySearch: () => async () => [] });
    const published = vi.fn();
    api.onPlaylistsChanged(published);
    let answered = false;
    const pending = api.handle('POST', '/api/playlists', { action: 'create', name: 'Durable', tracks: [track('a')] }).then(r => { answered = true; return r; });
    await started;
    await new Promise(r => setTimeout(r, 0));
    try { expect(answered).toBe(false); expect(published).not.toHaveBeenCalled(); }
    finally { release(); await pending; await store.flush(); }
    expect((await pending).status).toBe(200);
    expect(published).toHaveBeenCalledTimes(1);
    const reopened = await Store.open(backend);
    expect((reopened.get('playlists') as { entries: { key: string }[] }[])[0]!.entries.map(e => e.key)).toEqual(['a']);
    expect(reopened.get<Record<string, Track>>('list_tracks')?.a?.key).toBe('a');
  });

  it('does not publish a playlist or report success when its backend rejects the save', async () => {
    class FailingBackend extends MemoryBackend {
      override async put(table: import('./store').Table, key: string, value: unknown) {
        if (table === 'kv' && key === 'playlists') throw new Error('disk failure');
        await super.put(table, key, value);
      }
      override async putMany() { throw new Error('disk failure'); }
    }
    const backend = new FailingBackend();
    const store = await Store.open(backend);
    const api = new LocalApi({ store, port: { request: async () => { throw new Error('no network'); } }, encoder: null, spotifySearch: () => async () => [] });
    const published = vi.fn(); api.onPlaylistsChanged(published);
    const result = await api.handle('POST', '/api/playlists', { action: 'create', name: 'Not saved' });
    await store.flush().catch(() => undefined);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(published).not.toHaveBeenCalled();
    expect(store.get('playlists', [])).toEqual([]);
    expect((await Store.open(backend)).get('playlists', [])).toEqual([]);
  });

  it('does not resurrect a deleted playlist when an in-flight car add follows the deletion', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port: { request: async () => { throw new Error('no network'); } }, encoder: null, spotifySearch: () => async () => [] });
    await api.handle('POST', '/api/playlists', { action: 'create', name: 'Shared' });
    const id = (store.get('playlists') as { id: string }[])[0]!.id;
    await Promise.all([api.handle('POST', '/api/playlists', { action: 'delete', id }), api.handle('POST', '/api/playlists', { action: 'add', ids: [id], key: 'car' })]);
    expect(store.get('playlists')).toEqual([]);
  });
  it('does not lose a song when phone and car add to the same playlist concurrently', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port: { request: async () => { throw new Error('no network'); } }, encoder: null, spotifySearch: () => async () => [] });
    await api.handle('POST', '/api/playlists', { action: 'create', name: 'Shared' });
    const id = (store.get('playlists') as { id: string }[])[0]!.id;
    await Promise.all(['phone', 'car'].map(key => api.handle('POST', '/api/playlists', { action: 'add', ids: [id], key, tracks: [track(key)] })));
    expect((store.get('playlists') as { entries: { key: string }[] }[])[0]!.entries.map(e => e.key)).toEqual(['phone', 'car']);
  });
  it('updates existing playback contexts after create, rename, add, remove and delete without replacing the current queue', async () => {
    let lists = [row('road / ☀', 'Road trip', ['b', 'a'])];
    const contexts = new LibraryContexts(initial());
    const publish = vi.fn();
    const library = new ServiceLibrary({ initial: initial(), contexts, read: async () => lists, publish });
    await library.refresh();
    const id = 'playlist/road%20%2F%20%E2%98%80/track/a';
    expect(contexts.contextOf(id)?.tracks.map(t => t.key)).toEqual(['b', 'a']);
    expect(contexts.contextOf('queue')?.tracks.map(t => t.key)).toEqual(['queue']);
    lists = [row('road / ☀', 'Renamed', ['a', 'c']), row('empty', 'Empty playlist', [])];
    await library.refresh();
    expect(publish.mock.calls.at(-1)![0].map((p: { title: string }) => p.title)).toEqual(['Renamed', 'Empty playlist']);
    expect(contexts.contextOf(id)?.tracks.map(t => t.key)).toEqual(['a', 'c']);
    expect(contexts.contextOf('playlist/road%20%2F%20%E2%98%80/track/b')).toBeNull();
    lists = [];
    await library.refresh();
    expect(publish.mock.calls.at(-1)![0]).toEqual([]);
    expect(contexts.contextOf(id)).toBeNull();
  });

  it('hydrates every original Track from the database, not just the bounded cold-start mirror', async () => {
    const lists = Array.from({ length: 6 }, (_, i) => row(`list${i}`, `List ${i}`, Array.from({ length: 500 }, (_, j) => `t${i * 500 + j}`)));
    const contexts = new LibraryContexts(initial());
    const library = new ServiceLibrary({ initial: initial(), contexts, read: async () => lists, publish: vi.fn() });
    await library.refresh();
    const context = contexts.contextOf('playlist/list5/track/t2999');
    expect(context?.tracks).toHaveLength(500);
    expect(context?.index).toBe(499);
    expect(library.snapshot().tracks).toHaveLength(3001);
  });

  it('does not erase known lists on a failed read, and can recover on the next change', async () => {
    let fail = false;
    const publish = vi.fn();
    const contexts = new LibraryContexts(initial());
    const library = new ServiceLibrary({ initial: initial(), contexts, read: async () => {
      if (fail) throw new Error('database unavailable');
      return [row('p', 'Keep', ['a'])];
    }, publish });
    await library.refresh();
    fail = true;
    await expect(library.refresh()).rejects.toThrow('database unavailable');
    expect(contexts.contextOf('playlist/p/track/a')?.tracks[0]?.key).toBe('a');
    fail = false;
    await library.refresh();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publishes persisted API edits even with no phone component mounted', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port: { request: async () => { throw new Error('no network'); } }, encoder: null, spotifySearch: () => async () => [] });
    const seen: unknown[] = [];
    const stop = api.onPlaylistsChanged(() => seen.push(store.get('playlists')));
    const create = await api.handle('POST', '/api/playlists', { action: 'create', name: 'Shared', tracks: [track('a')], key: 'a' });
    expect(create.status).toBe(200);
    expect(seen).toHaveLength(1);
    const id = (store.get('playlists') as { id: string }[])[0]!.id;
    await api.handle('POST', '/api/playlists', { action: 'rename', id, name: 'Renamed' });
    expect(seen).toHaveLength(2);
    await api.handle('POST', '/api/playlists', { action: 'delete', id });
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toEqual([]);
    stop();
    await api.handle('POST', '/api/playlists', { action: 'create', name: 'Unobserved' });
    expect(seen).toHaveLength(3);
  });
});

/**
 * SRC-PANEL-001: the Sources status panel must list every source the download engine actually
 * uses, not only the streaming providers. Bandcamp, Audius, HearThis and Internet Archive are
 * full-song fallback sources in the chain; before this they ran but were invisible on the panel,
 * which told the listener the app had four sources when it really had eight.
 */
import { cached, Deezer } from './deezer';
import { YouTubeMusic } from './ytmusic';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

describe('sources health panel', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('rechecks only failed sources, catches empty radio and preserves the data allowance', async () => {
    const store = await Store.open(new MemoryBackend());
    const port = {request: async () => { throw Error('offline'); }};
    const api = new LocalApi({store,port,encoder:null});
    const dz = vi.spyOn(Deezer.prototype,'search').mockResolvedValue([{}] as never);
    const search = vi.spyOn(YouTubeMusic.prototype,'search').mockResolvedValue([{platform_id:'id'}] as never);
    const radio = vi.spyOn(YouTubeMusic.prototype,'radio').mockResolvedValueOnce([]).mockResolvedValue([{}] as never);
    const get=async (path:string)=>(await api.handle('GET',path)).body as any;
    const first=await get('/api/health');
    expect(first.providers.ytmusic.search.state).toBe('working');
    expect(first.providers.ytmusic.related_candidates.state).toBe('degraded');
    store.addTransfer('metadata',12345);
    const [fixed]=await Promise.all([get('/api/health?repair=1'),get('/api/health?repair=1')]);
    expect(fixed.providers.ytmusic.related_candidates.state).toBe('working');
    expect(fixed.allowance_refreshed).toBeUndefined();
    expect(store.transferToday().metadata).toBe(12345);
    expect(dz).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(2);
    expect(radio).toHaveBeenCalledTimes(2);
  });

  it('recovers from legacy empty catalog cache entries while keeping good answers',async()=>{
    let time=100;
    const store=await Store.open(new MemoryBackend(),{now:()=>time});
    await store.cachePut('key','search',[],900);
    const load=vi.fn(async()=>['restored']);
    const query=()=>cached(store,'key','search',900,load);
    expect(await query()).toEqual([]);
    time+=61;
    expect(await query()).toEqual(['restored']);
    time+=61;
    expect(await query()).toEqual(['restored']);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('lists every full-song source the engine uses, with honest capabilities', async () => {
    const store = await Store.open(new MemoryBackend());
    const port = { request: async () => { throw new Error('offline'); } };
    const api = new LocalApi({ store, port, encoder: null, spotifySearch: () => async () => [] });

    const r = await api.handle('GET', '/api/health?refresh=1');
    const providers = (r.body as { providers: Record<string, Record<string, { state: string }>> }).providers;

    for (const p of ['deezer', 'ytmusic', 'soundcloud', 'spotify', 'bandcamp', 'audius', 'hearthis', 'archive']) {
      expect(Object.keys(providers), `missing provider ${p}`).toContain(p);
    }
    // The fallback sources find and play a full song; they do not resolve pasted links or supply
    // related / artist / new candidates, so those columns must read as unsupported, not working.
    for (const p of ['bandcamp', 'audius', 'hearthis', 'archive']) {
      expect(providers[p]!['search'], `${p}.search`).toBeDefined();
      expect(providers[p]!['playback_link'], `${p}.play`).toBeDefined();
      for (const cap of ['resolve_link', 'related_candidates', 'artist_candidates', 'recent_candidates']) {
        expect(providers[p]![cap]?.state, `${p}.${cap}`).toBe('unsupported');
      }
    }
  });
});

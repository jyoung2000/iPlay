import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * SOURCE-CHAIN-002 — the SoundCloud leg of `fullSong` must be able to pay for the client-id bundle.
 *
 * Live trace of the packaged app: for every stuck song the chain reached `soundcloud.com` and
 * `a-v2.sndcdn.com` but NEVER `api-v2.soundcloud.com`, so no SoundCloud search ever ran. The id
 * lives in a 2,950,727-byte uncompressed bundle (measured 2026-11-05), while `fullSong` ran on the
 * 3 MB-cap/3 MB-day playback meter — after the YouTube searches there was never room, and the
 * reserve inherits what is left of the day. Provider searching belongs on the search meter, whose
 * own comment says it is sized for exactly this bundle; the owner's daily_mb remains the real limit.
 */
it('can pay for the SoundCloud client-id bundle while resolving a full song', async () => {
  const store = await Store.open(new MemoryBackend());
  const bundle = new TextEncoder().encode(
    // A real bundle is minified, so the id is preceded by punctuation (`,client_id:`), which the
    // word-boundary in the pattern needs; filler alone would read as `xxxclient_id`.
    'x'.repeat(2_950_000) + ',client_id:"N5nHxilyZaG4XKY57pV0M6qx6JysgIFW"',
  );
  const asked: string[] = [];
  // Real sizes, or the budget this test is about never actually binds: a recorded YouTube Music
  // search response is 62,705 bytes and the chain asks up to eight (songs + videos filters), and the
  // SoundCloud home page is read up to its 600 KB cap. Together with the bundle that is ~4 MB.
  const ytmReal = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'golden', 'ytm-search.json'));
  const scHome = new TextEncoder().encode(
    '<script src="https://a-v2.sndcdn.com/assets/55-37fbc1b1.js"></script>' + '<!--' + 'p'.repeat(550_000) + '-->',
  );
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(new URL(req.url).host);
      const json = (o: unknown) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(o)) });
      if (req.url.includes('music.youtube.com')) return { status: 200, headers: { 'content-type': 'application/json' }, body: new Uint8Array(ytmReal) };
      if (req.url.startsWith('https://soundcloud.com/')) {
        return { status: 200, headers: { 'content-type': 'text/html' }, body: scHome };
      }
      if (req.url.includes('a-v2.sndcdn.com')) return { status: 200, headers: { 'content-type': 'application/javascript' }, body: bundle };
      if (req.url.includes('api-v2.soundcloud.com')) {
        return json({ collection: [{ kind: 'track', id: 42, title: 'Wallpaper', duration: 180_000, permalink_url: 'https://soundcloud.com/kmacleod/wallpaper', user: { username: 'Kevin MacLeod' } }] });
      }
      return json({});
    },
  } });
  const track = { key: 'sc-pay', provider: 'deezer', platform_id: '9', title: 'Wallpaper', artists: ['Kevin MacLeod'], duration: 180 };
  const r = await api.handle('POST', '/api/full-song', { track });
  expect(asked).toContain('api-v2.soundcloud.com'); // the search actually ran
  expect(r.body).toMatchObject({ source: 'soundcloud', url: 'https://soundcloud.com/kmacleod/wallpaper' });
});

it('falls back to a creator-downloadable CC HearThis track through LocalApi', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      if (req.url.includes('api-v2.hearthis.at/search/')) return { status: 200, headers: {}, body: enc([{
        id: '99', private: '0', type: 'Original', duration: '180', title: 'Wallpaper', license: 'Attribution', downloadable: '1',
        permalink_url: 'https://hearthis.at/kmacleod/wallpaper/', download_url: 'https://hearthis.app/kmacleod/wallpaper/download/',
        release_date: '2020-01-02 00:00:00', user: { username: 'Kevin MacLeod' },
      }]) };
      return { status: 200, headers: {}, body: enc({}) };
    },
  } });
  const track = { key: 'ht', provider: 'deezer', platform_id: '1', title: 'Wallpaper', artists: ['Kevin MacLeod'], duration: 180 };
  // Simultaneous preload, warm and play share one match and one provider request.
  const match = (retry = false) => api.handle('POST', '/api/full-song', { track, retry });
  const [r, warm, play] = await Promise.all([match(), match(), match(true)]);
  expect(warm).toEqual(r);
  expect(play).toEqual(r);
  expect(asked.filter(u => u.includes('api-v2.hearthis.at/search/'))).toHaveLength(1);
  expect(asked.some(u => u.includes('api-v2.hearthis.at/search/'))).toBe(true);
  expect(r.body).toMatchObject({ id: null, source: 'hearthis', url: 'https://hearthis.at/kmacleod/wallpaper/' });
});

it('revalidates a cached HearThis link and drops it when the creator withdraws the download', async () => {
  const store = await Store.open(new MemoryBackend());
  const url = 'https://hearthis.at/kmacleod/wallpaper/';
  const track = { key: 'ht', provider: 'deezer', platform_id: '1', title: 'Wallpaper', artists: ['Kevin MacLeod'], duration: 180 };
  await store.cachePut('fullsong:Wallpaper|Kevin MacLeod|180', 'meta', { id: null, source: 'hearthis', url }, 7 * 86400);
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      // The track is still public, but the creator has turned downloads off since it was cached.
      if (req.url.includes('api-v2.hearthis.at/kmacleod/wallpaper/')) return { status: 200, headers: {}, body: enc({
        id: '7', private: '0', type: 'Original', duration: '180', title: 'Wallpaper', license: 'Attribution',
        downloadable: '0', download_url: '', permalink_url: url, user: { username: 'Kevin MacLeod' },
      }) };
      return { status: 200, headers: {}, body: enc([]) };
    },
  } });
  const r = await api.handle('POST', '/api/full-song', { track });
  expect(asked.some(u => u.includes('api-v2.hearthis.at/kmacleod/wallpaper/'))).toBe(true);
  expect(r.body).toMatchObject({ source: 'none' });
  expect((r.body as { url?: string }).url).toBeUndefined();
});

it('falls back to a licensed Archive single-track audio file through LocalApi', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      if (req.url.includes('/advancedsearch.php')) return { status: 200, headers: {}, body: enc({ response: { docs: [{ identifier: 'cold-funk-by-kevin-macleod' }] } }) };
      if (req.url.includes('/metadata/cold-funk-by-kevin-macleod')) return { status: 200, headers: {}, body: enc({
        metadata: { mediatype: 'audio', identifier: 'cold-funk-by-kevin-macleod', title: 'cold-funk-by-kevin-macleod', creator: 'Kevin MacLeod', licenseurl: 'https://creativecommons.org/licenses/by-nd/4.0/' },
        files: [{ name: 'cold-funk-by-kevin-macleod.mp3', size: '11690184', length: '288.29', source: 'original' }],
      }) };
      return { status: 200, headers: {}, body: enc({}) };
    },
  } });
  const r = await api.handle('POST', '/api/full-song', { track: { key: 'cc', provider: 'deezer', platform_id: '1', title: 'Cold Funk', artists: ['Kevin MacLeod'], duration: 288 }, retry: true });
  expect(asked.some(u => u.includes('archive.org/advancedsearch.php'))).toBe(true);
  expect(r.body).toMatchObject({ id: null, source: 'archive', url: 'https://archive.org/download/cold-funk-by-kevin-macleod/cold-funk-by-kevin-macleod.mp3' });
});

it('hands back the owner-verified SoundCloud source for Plant Island without any network search', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => { asked.push(req.url); return { status: 200, headers: {}, body: new TextEncoder().encode('{}') }; },
  } });
  const r = await api.handle('POST', '/api/full-song', { track: { key: 'pi', provider: 'deezer', platform_id: '86135503', title: 'Plant Island', artists: ['My Singing Monsters'], duration: 219, isrc: 'USHM81262832' } });
  expect(r.body).toMatchObject({ id: null, source: 'soundcloud', url: 'https://soundcloud.com/ghostmeow/my-singing-monsters-plant' });
  expect(asked).toEqual([]); // the owner's confirmation needs no provider call
});

it('does not hand back a rejected own YouTube link when an alternative was requested', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'dead-own', provider: 'ytmusic', platform_id: 'qapK8Gx6ZTo', title: 'Unavailable song', artists: ['Artist'], duration: 101 };
  const r = await api.handle('POST', '/api/full-song', { track, retry: true, exclude: ['https://music.youtube.com/watch?v=qapK8Gx6ZTo'] });
  expect(asked.length).toBeGreaterThan(0);
  expect(r.body).toMatchObject({ id: null, source: 'none' });
});

it('does not reuse a previously cached uncertain near miss as a full song', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'near', provider: 'deezer', platform_id: '1', title: 'Unavailable song', artists: ['Artist'], duration: 101 };
  await store.cachePut(`fullsong:${track.title}|${track.artists.join('|')}|${track.duration}`, 'meta',
    { id: 'qapK8Gx6ZTo', source: 'close', note: 'durations differ by 5s' }, 3600);
  const r = await api.handle('POST', '/api/full-song', { track });
  expect(r.body).toMatchObject({ id: null, source: 'none' });
  expect(asked.length).toBeGreaterThan(0);
});

it('after a YouTube age refusal skips YouTube and does not cache the provider-specific miss', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(new URL(req.url).hostname);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'age-avoid', provider: 'deezer', platform_id: '1', title: 'Unavailable song', artists: ['Artist'], duration: 101 };
  const miss = await api.handle('POST', '/api/full-song', { track, retry: true, exclude: ['https://music.youtube.com/watch?v=abcdefghijk'], avoid_youtube: true });
  expect(miss.body).toMatchObject({ source: 'none' });
  expect(asked.some(host => host === 'music.youtube.com' || host === 'www.youtube.com')).toBe(false);
  asked.length = 0;
  await api.handle('POST', '/api/full-song', { track });
  expect(asked).toContain('music.youtube.com'); // an age-specific miss did not poison a later normal search
});

it('after a YouTube age refusal skips YouTube and does not cache the provider-specific miss', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(new URL(req.url).hostname);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'age-avoid', provider: 'deezer', platform_id: '1', title: 'Unavailable song', artists: ['Artist'], duration: 101 };
  const miss = await api.handle('POST', '/api/full-song', { track, retry: true, exclude: ['https://music.youtube.com/watch?v=abcdefghijk'], avoid_youtube: true });
  expect(miss.body).toMatchObject({ source: 'none' });
  expect(asked.some(host => host === 'music.youtube.com' || host === 'www.youtube.com')).toBe(false);
  asked.length = 0;
  await api.handle('POST', '/api/full-song', { track });
  expect(asked).toContain('music.youtube.com');
});

// SC-NOLINK-001: a cached site match without a link (a preview-only SoundCloud upload cached as a
// bare id) cannot be downloaded; it must be re-asked, not reused for seven days.
it('does not reuse a cached site match that carries no downloadable link', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'nolink', provider: 'deezer', platform_id: '1', title: 'Smooth Song', artists: ['Artist'], duration: 101 };
  await store.cachePut(`fullsong:${track.title}|${track.artists.join('|')}|${track.duration}`, 'meta',
    { id: '256273861', source: 'soundcloud' }, 7 * 86400);
  const r = await api.handle('POST', '/api/full-song', { track });
  expect(r.body).not.toMatchObject({ id: '256273861' });
  expect(asked.length).toBeGreaterThan(0);
});

it('checks a still-fresh match against a linked refusal before replay and accepts a recovered file', async () => {
  const store = await Store.open(new MemoryBackend());
  const url = 'https://music.youtube.com/watch?v=fixture0001';
  let refused = true;
  let queries = 0;
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [],
    rejectedSource: candidate => refused && candidate === url,
    port: { request: async () => {
      queries++;
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    } },
  });
  const track = { key: 'linked', provider: 'deezer', platform_id: '1', title: 'Test', artists: ['Artist'], duration: 101 };
  const put = () => store.cachePut('fullsong:Test|Artist|101', 'meta', { id: 'fixture0001', source: 'match' }, 86400);
  await put();
  const retry = await api.handle('POST', '/api/full-song', { track, foreground: true });
  expect(retry.body).not.toMatchObject({ id: 'fixture0001' });
  expect(queries).toBeGreaterThan(0);
  const count = queries;
  refused = false;
  await put();
  expect((await api.handle('POST', '/api/full-song', { track })).body).toMatchObject({ id: 'fixture0001' });
  expect(queries).toBe(count);
});

it('passive retry bypasses BOTH cached source misses and cached provider searches, but keeps good matches', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'retry-k', provider: 'deezer', platform_id: '1', title: 'Retry song', artists: ['Artist'], duration: 101 };
  await api.handle('POST', '/api/full-song', { track });
  const first = asked.length;
  expect(first).toBeGreaterThan(0);
  await api.handle('POST', '/api/full-song', { track });
  expect(asked.length).toBe(first); // ordinary callers retain caching
  await api.handle('POST', '/api/full-song', { track, retry: true });
  expect(asked.length).toBeGreaterThan(first); // really talks to provider again
  const key = `fullsong:${track.title}|${track.artists.join('|')}|${track.duration}`;
  await store.cachePut(key, 'meta', { id: 'qapK8Gx6ZTo', source: 'match' }, 3600);
  const beforePositive = asked.length;
  const result = await api.handle('POST', '/api/full-song', { track, retry: true });
  expect(result.body).toMatchObject({ id: 'qapK8Gx6ZTo' });
  expect(asked.length).toBe(beforePositive); // don't churn good cached sources
});
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

/**
 * SOURCE-CHAIN-001 — when YouTube Music has nothing, the engine must go on to ask a source whose
 * links the shells can actually download, instead of recording "no source" and stopping.
 */
it('asks SoundCloud for a song YouTube Music cannot match, instead of giving up', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'sc-k', provider: 'deezer', platform_id: '7', title: 'Nowhere Song', artists: ['Obscure Act'], duration: 212 };
  const r = await api.handle('POST', '/api/full-song', { track });
  const ytmAsks = asked.filter((u) => u.includes('youtube.com')).length;
  expect(ytmAsks).toBeGreaterThan(1); // more than one phrasing of the question
  expect(asked.some((u) => u.includes('soundcloud.com'))).toBe(true); // a second source was tried
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ source: 'none' }); // honest when genuinely nobody has it
});

/** A "nobody has it" answer must expire soon, so a song uploaded later is still picked up. */
it('re-asks for a song nobody had once the short no-source answer expires', async () => {
  let clock = 1_700_000_000;
  const store = await Store.open(new MemoryBackend(), { now: () => clock });
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  } });
  const track = { key: 'ttl-k', provider: 'deezer', platform_id: '8', title: 'Later Upload', artists: ['Act'], duration: 200 };
  await api.handle('POST', '/api/full-song', { track });
  const first = asked.length;
  expect(first).toBeGreaterThan(0);

  clock += 10 * 60; // ten minutes later the answer still stands
  await api.handle('POST', '/api/full-song', { track });
  expect(asked.length).toBe(first);

  clock += 25 * 60; // past half an hour it asks again, without anyone forcing a retry
  await api.handle('POST', '/api/full-song', { track });
  expect(asked.length).toBeGreaterThan(first);
});


// A spent daily discovery allowance must not stop a song from playing: finding the YouTube video for a
// song reads a few kilobytes and the song itself streams from YouTube's own player.
const ytmusicSearch = JSON.stringify({
  contents: { tabbedSearchResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [] } } } }] } },
});

it('looks up the full song even when the day\'s discovery allowance is used up', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const port = {
    request: async (req: { url: string }) => {
      asked.push(req.url);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(ytmusicSearch) };
    },
  };
  const api = new LocalApi({ store, port, encoder: null, spotifySearch: () => async () => [] });
  await api.handle('PUT', '/api/settings', { daily_mb: 5 });
  store.addTransfer('metadata', 6_000_000); // more than the 5 MB day
  const r = await api.handle('POST', '/api/full-song', { track: { key: 'k', provider: 'deezer', platform_id: '1', title: 'Alia Vita', artists: ['slayr'], duration: 101 } });
  expect(asked.some((u) => u.includes('music.youtube.com'))).toBe(true); // the lookup was allowed to run
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ id: null, source: 'none' }); // no match in this empty answer, but it was asked, not refused
});

// FOLDER-IMPORT-PLAY-001 (live Windows trace 2026-11-17): the import registered
// `fullsong:<title>|<artist>|null`, but the saved list keeps the track without a duration, so the
// player asked for `...|undefined`, missed, searched online and cached "none" — the imported song
// showed "No downloadable full recording". An imported file is its own full song: answer from the
// track itself, before any cache or network.
it('resolves an imported local song to its own file without searching, whatever its duration field', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => { asked.push(req.url); return { status: 200, headers: {}, body: new TextEncoder().encode('{}') }; },
  } });
  const url = 'imported:C:\\Music\\My Mix\\Artist - Song.opus';
  for (const extra of [{}, { duration: null }, { duration: 200 }]) {
    const track = { key: 'artist|song|', provider: 'imported', platform_id: 'C:\\Music\\My Mix\\Artist - Song.opus', title: 'Song', artists: ['Artist'], url, ...extra };
    const r = await api.handle('POST', '/api/full-song', { track });
    expect(r.body).toMatchObject({ url, source: 'imported' });
  }
  expect(asked).toEqual([]);
});

// EXPLICIT-PREFER-001 (owner, 2026-12-05): prefer the explicit version when one exists; clean only when none does.
it('a clean YouTube Music song keeps its own id, and with explicit preferred looks for the explicit version first', async () => {
  const store = await Store.open(new MemoryBackend());
  const asked: string[] = [];
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async (req: { url: string }) => { asked.push(req.url); return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{}') }; },
  } });
  const track = { key: 'clean-own', provider: 'ytmusic', platform_id: 'cleanOwnId1', title: 'Song', artists: ['Artist'], duration: 200, explicit: false };
  expect((await api.handle('GET', '/api/settings', undefined)).body).toMatchObject({ prefer_explicit: false });
  expect((await api.handle('POST', '/api/full-song', { track })).body).toEqual({ id: 'cleanOwnId1', source: 'own' });
  expect(asked).toEqual([]); // off: no search at all, exactly as before

  expect((await api.handle('PUT', '/api/settings', { prefer_explicit: true })).body).toMatchObject({ prefer_explicit: true });
  expect((await api.handle('POST', '/api/full-song', { track })).body).toEqual({ id: 'cleanOwnId1', source: 'own' });
  expect(asked.length).toBeGreaterThan(0); // on: it asked YouTube for an explicit version, found none, kept the clean one
  expect(asked.every((u) => new URL(u).hostname === 'music.youtube.com')).toBe(true);
  const n = asked.length;
  expect((await api.handle('POST', '/api/full-song', { track })).body).toEqual({ id: 'cleanOwnId1', source: 'own' });
  expect(asked.length).toBe(n); // the answer is remembered, not asked again on every play

  // An explicit (or unrated) own id needs no search either way.
  expect((await api.handle('POST', '/api/full-song', { track: { ...track, key: 'e', platform_id: 'explicitId1', explicit: true } })).body).toEqual({ id: 'explicitId1', source: 'own' });
  expect(asked.length).toBe(n);
});

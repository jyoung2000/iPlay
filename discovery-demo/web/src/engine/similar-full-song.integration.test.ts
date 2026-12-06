import { describe, expect, it, vi } from 'vitest';
import { DIM, MODEL_ID, PREPROCESS_ID } from './audio';
import { LocalApi, songVectorKey, type ShellAudio } from './local-api';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

/**
 * SIMILAR-FULL-001 (owner, 2026-12-06): "find similar song should use the full song recording if it cant find the
 * song on deezer previews". The real /api/similar route; only the network, the shell's downloader and the audio
 * model's decode are stood in for.
 */
const song = (provider: string, i: number, title: string, platformId = String(i)): Track =>
  makeTrack({ provider, platformId, title, artists: ['Actual Artist'], url: `https://example.invalid/${provider}/${i}`, duration: 210 });
const vector = (cos: number) => Float64Array.from({ length: DIM }, (_, i) => (i === 0 ? cos : i === 1 ? Math.sqrt(1 - cos * cos) : 0));
const VIDEO = 'abcdefghijk';
const SOURCE = `https://music.youtube.com/watch?v=${VIDEO}`;

/** A shell whose downloader holds nothing until asked, then finishes after `ticks` polls (or fails). */
function fakeShell(opts: { heldAtStart?: boolean; ticks?: number; fail?: string; available?: boolean } = {}) {
  let held = Boolean(opts.heldAtStart), running = false, polls = 0;
  const calls = { local: [] as string[], start: [] as { url: string; label: string }[], read: [] as string[] };
  const shell: ShellAudio = {
    available: () => opts.available !== false,
    local: async (url) => {
      calls.local.push(url);
      if (running && ++polls >= (opts.ticks ?? 1)) { running = false; held = !opts.fail; }
      return { held, running, error: !held && !running && opts.fail && calls.start.length ? opts.fail : null };
    },
    start: async (url, label) => { calls.start.push({ url, label }); running = true; },
    read: async (url) => { calls.read.push(url); return new Response(new Uint8Array([1, 2, 3, 4])); },
    pollMs: 1,
  };
  return { shell, calls };
}

async function setup(shellOpts: Parameters<typeof fakeShell>[0] = {}) {
  const store = await Store.open(new MemoryBackend());
  const encoder = { analyse: vi.fn() };
  const api = new LocalApi({ store, port: { request: async () => { throw Error('no network'); } }, encoder });
  const { shell, calls } = fakeShell(shellOpts);
  api.shellAudio = shell;
  // A YouTube Music song Deezer has no preview of: no vector, no Deezer id.
  const seed = song('ytmusic', 1, 'No Preview Song', VIDEO);
  const providers = ['deezer', 'ytmusic', 'soundcloud', 'bandcamp', 'audius', 'hearthis', 'internet-archive'] as const;
  const hits = providers.map((p, i) => song(p, i + 2, `Different Song ${i}`));
  for (const t of hits) await store.vectorPut(songVectorKey(t.key), MODEL_ID, PREPROCESS_ID, vector(0.8), 'test-full-song');
  await store.put('last_result', { phase: 'final', items: [], count: 0, asked: 30, sources: {}, audio: {}, timings: {}, transfer: {} });
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null });
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((t) => t);
  vi.spyOn(api.pipeline, 'gather').mockResolvedValue({ cands: [], related: new Map() });
  const names: Record<string, string> = { deezer: 'dz', ytmusic: 'ytm', soundcloud: 'sc', 'internet-archive': 'archive' };
  providers.forEach((name, i) => vi.spyOn(api[(names[name] ?? name) as keyof LocalApi] as { search: (...x: unknown[]) => Promise<Track[]> }, 'search').mockResolvedValue([hits[i]!]));
  // The matched full recording, as the player would play it (the song's own YouTube id).
  const fullSong = vi.spyOn(api as unknown as { fullSong: (b: unknown) => Promise<unknown> }, 'fullSong').mockResolvedValue({ status: 200, body: { id: VIDEO, source: 'own' } });
  const embed = vi.spyOn(api.pipeline, 'embedFullSong').mockImplementation(async (_job, rec) => {
    await store.vectorPut(rec, MODEL_ID, PREPROCESS_ID, vector(1), 'local-full-song-3seg');
    return { vector: vector(1), segments: 3, seconds: 210, source: 'local-full-song-3seg' };
  });
  const handle = async (m: string, path: string, body?: Record<string, unknown>) => {
    const r = await api.handle(m, path, body ?? {});
    return { status: r.status, body: r.body as Record<string, any> };
  };
  const done = async (track: Track) => {
    const req = await handle('POST', '/api/similar', { track });
    expect(req.status).toBe(200);
    let r = await handle('GET', `/api/jobs/${req.body.job}`);
    for (let i = 0; i < 400 && !r.body.done; i++) { await new Promise((res) => setTimeout(res, 5)); r = await handle('GET', `/api/jobs/${req.body.job}`); }
    expect(r.body.done).toBe(true);
    expect(r.body.error).toBeNull();
    return r.body.result;
  };
  return { api, store, seed, calls, fullSong, embed, done };
}

describe('Find similar listens to the full song when Deezer has no preview', () => {
  it('downloads the full recording, analyses it and compares real sound', async () => {
    const { store, seed, calls, fullSong, embed, done } = await setup({ ticks: 3 });
    const out = await done(seed);
    expect(fullSong).toHaveBeenCalledTimes(1);
    // Into the queue cache, the same link the player plays, so Play afterwards is instant.
    expect(calls.start).toEqual([{ url: SOURCE, label: 'Actual Artist - No Preview Song' }]);
    expect(calls.read).toEqual([SOURCE]);
    expect(embed).toHaveBeenCalledWith(expect.anything(), songVectorKey(seed.key), expect.any(Uint8Array));
    // Real percentages, not "sound not compared".
    expect(out.unmeasured).toBe(0);
    expect(out.reached).toBe(7);
    expect(out.matches.every((m: { match: number | null }) => typeof m.match === 'number' && m.match >= 70)).toBe(true);
    expect(out.audio.seed_full).toBe('local-full-song-3seg');
    // Kept under the song's own key, so the next Find similar needs no download at all.
    expect(store.vectorSource(songVectorKey(seed.key), MODEL_ID, PREPROCESS_ID)).toBe('local-full-song-3seg');
  });

  it('reads a file the app already holds without downloading it again', async () => {
    const { seed, calls, done } = await setup({ heldAtStart: true });
    const out = await done(seed);
    expect(calls.start).toEqual([]);
    expect(calls.read).toEqual([SOURCE]);
    expect(out.reached).toBe(7);
  });

  it('never asks for the full song when a Deezer preview already gave the sound', async () => {
    const { store, seed, calls, fullSong, done } = await setup();
    const withPreview = { ...seed, dz_preview_id: '777' };
    await store.vectorPut('deezer:777', MODEL_ID, PREPROCESS_ID, vector(1), 'deezer-preview');
    const out = await done(withPreview as Track);
    expect(fullSong).not.toHaveBeenCalled();
    expect(calls.local).toEqual([]);
    expect(out.reached).toBe(7);
  });

  it('a failed download still adds three related songs and says why their sound was not compared', async () => {
    const { seed, calls, embed, done } = await setup({ ticks: 1, fail: 'HTTP Error 403' });
    const out = await done(seed);
    expect(calls.start).toHaveLength(1);
    expect(embed).not.toHaveBeenCalled();
    expect(out.added).toBe(3);
    expect(out.unmeasured).toBe(3);
    expect(out.reason).toMatch(/No Deezer preview or full recording .*full song download failed: HTTP Error 403.*not compared/);
  });

  it('with no full recording anywhere, nothing is downloaded and the reason says so', async () => {
    const { api, seed, calls, done } = await setup();
    vi.spyOn(api as unknown as { fullSong: (b: unknown) => Promise<unknown> }, 'fullSong').mockResolvedValue({ status: 200, body: { id: null } });
    const out = await done(seed);
    expect(calls.start).toEqual([]);
    expect(out.reason).toMatch(/no full recording found/);
  });

  it('a plain browser (no downloader) keeps the old behaviour', async () => {
    const { seed, calls, fullSong, done } = await setup({ available: false });
    const out = await done(seed);
    expect(fullSong).not.toHaveBeenCalled();
    expect(calls.local).toEqual([]);
    expect(out.unmeasured).toBe(3);
  });
});

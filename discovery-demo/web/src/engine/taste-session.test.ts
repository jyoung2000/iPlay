/**
 * TASTE-SESSION-001 (audit, 2026-11-30): the session horizon of taste v2 (20% of the blend — "what they are in the
 * mood for right now") never voted. The page stamps every judgement with its own session id (App.tsx `sessionRef`)
 * while LocalApi filtered on an id it minted for itself, and the two can never be equal, so `session.events` was
 * always 0 and the horizon was dropped (taste2.ts). The live session is the one the newest judgement carries.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { SESSION_LIVE_MAX_AGE, liveSession } from './taste2';

const port = { async request() { return { status: 404, headers: {}, body: new TextEncoder().encode('{}') }; } };
const api = async () => new LocalApi({ store: await Store.open(new MemoryBackend()), port: port as never, encoder: null, spotifySearch: () => async () => [] });

const tags = [{ name: 'hip-hop', label: 'Hip-Hop', source: 'Deezer', scope: 'genre', confidence: 1 }];
const played = (key: string, session: string | null, extra: Record<string, unknown> = {}) => ({
  kind: 'complete',
  event_id: `complete:${key}:${session ?? 'none'}`,
  listened: 170,
  duration: 170,
  coverage: 170,
  medium: 'full',
  ...(session ? { session } : {}),
  origin: 'queue',
  track: { key, title: key, artists: ['OsamaSon'], tags, bpm: 140, duration: 170, provider: 'deezer', platform_id: key },
  ...extra,
});

describe('the session taste horizon (TASTE-SESSION-001)', () => {
  it('counts the judgements of the session the listener is in right now', async () => {
    const a = await api();
    for (const k of ['a1', 'a2', 'a3']) await a.handle('POST', '/api/feedback', played(k, 's-page-1'));
    const blend = a.taste2();
    expect(blend.session.events, 'the page’s own session must be the live one').toBe(3);
    expect(blend.session.genres['hip-hop']).toBeDefined();
  });

  it('claims no session when the judgements carry none', async () => {
    const a = await api();
    for (const k of ['b1', 'b2']) await a.handle('POST', '/api/feedback', played(k, null));
    expect(a.taste2().session.events).toBe(0);
  });

  it('reads the live session from the newest judgement, and only while it is recent', () => {
    const now = 1_800_000_000;
    expect(liveSession([{ ts: now - 60, session: 's-page-1' }], now)).toBe('s-page-1');
    // Judgements saved in the same second: the later row is the newer one.
    expect(liveSession([{ ts: now, session: 's-page-1' }, { ts: now, session: 's-page-2' }], now)).toBe('s-page-2');
    // The app was closed for four hours: that session is not "right now" any more.
    expect(liveSession([{ ts: now - 4 * 3600, session: 's-old' }], now)).toBeNull();
    expect(liveSession([{ ts: now - SESSION_LIVE_MAX_AGE, session: 's-edge' }], now)).toBe('s-edge');
    expect(liveSession([{ ts: now, session: null }], now)).toBeNull();
    expect(liveSession([], now)).toBeNull();
  });

  it('a new session takes over from the previous one', async () => {
    const a = await api();
    await a.handle('POST', '/api/feedback', played('d1', 's-page-1'));
    await a.handle('POST', '/api/feedback', played('d2', 's-page-2'));
    await a.handle('POST', '/api/feedback', played('d3', 's-page-2'));
    expect(a.taste2().session.events).toBe(2);
  });
});

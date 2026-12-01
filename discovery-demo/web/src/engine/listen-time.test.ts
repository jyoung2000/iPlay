/**
 * LISTEN-TIME-001 (audit, 2026-11-30): a listen that happened while the phone app was closed was stored at the time
 * the app was REOPENED. The native engine reports when it happened (`event.at`), but nothing forwarded it and the
 * feedback route had no way to accept it, so the store stamped "now".
 *
 * What that broke: v2 collapses behavioural endorsements per (song, UTC day) — first full, second half, third+
 * nothing — so a whole evening of car listening collapsed into one reopen day; decay read week-old listens as fresh;
 * and the mood's 90-minute window read them as "right now".
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { ServiceListening } from './service-listening';

const port = { async request() { return { status: 404, headers: {}, body: new TextEncoder().encode('{}') }; } };
const api = async () => new LocalApi({ store: await Store.open(new MemoryBackend()), port: port as never, encoder: null, spotifySearch: () => async () => [] });
const track = { key: 'deezer:1', title: 'Song', artists: ['OsamaSon'], duration: 170, provider: 'deezer', platform_id: '1' };

describe('a listen keeps the time it happened (LISTEN-TIME-001)', () => {
  it('the feedback route accepts the time the listen happened', async () => {
    const a = await api();
    const now = Math.floor(Date.now() / 1000);
    const yesterday = now - 30 * 3600;
    const res = await a.handle('POST', '/api/feedback', {
      kind: 'complete', event_id: 'engine-1', listened: 170, duration: 170, coverage: 170, medium: 'full', origin: 'queue',
      at: yesterday, track,
    });
    expect(res.status).toBe(200);
    const rows = (a as unknown as { store: Store }).store.feedback();
    expect(rows.length).toBe(1);
    expect(rows[0]!.ts, 'the listen must keep its own time').toBe(yesterday);
  });

  it('refuses a time that cannot be a listen, instead of trusting it', async () => {
    const a = await api();
    const now = Math.floor(Date.now() / 1000);
    for (const at of [now + 7200, now - 400 * 86400, 0, -5, 'soon']) {
      await a.handle('POST', '/api/feedback', {
        kind: 'complete', event_id: `bad-${String(at)}`, listened: 170, medium: 'full', at, track,
      });
    }
    const rows = (a as unknown as { store: Store }).store.feedback();
    expect(rows.length).toBe(5);
    for (const r of rows) expect(Math.abs(r.ts - now)).toBeLessThan(120);
  });

  it('two car listens on different days stay two days apart', async () => {
    const a = await api();
    const now = Math.floor(Date.now() / 1000);
    const sent: Record<string, unknown>[] = [];
    const svc = new ServiceListening({
      findTrack: async () => track as never,
      feedback: async (kind: string, t: unknown, extra: Record<string, unknown>) => { sent.push({ kind, ...extra }); return undefined as never; },
      recommend: async () => ({ job: null }) as never,
      job: async () => ({ done: true }) as never,
      last: async () => ({ items: [] }) as never,
      append: () => undefined,
      song: (t: unknown) => t as never,
      wait: async () => undefined,
    } as never);
    const listen = (seq: number, at: number) => ({
      seq, cause: 'end' as const, advanced: true, at: at * 1000,
      from: { id: 'deezer:1', heardMs: 170_000, durationMs: 170_000 },
    });
    svc.onState({ pageLive: false, mediaId: 'deezer:1', event: listen(1, now - 2 * 86400) });
    svc.onState({ pageLive: false, mediaId: 'deezer:1', event: listen(2, now - 86400) });
    await svc.idle();
    expect(sent.length).toBe(2);
    // The engine said when each listen happened; both must carry their own time, not the reopen time.
    expect(sent.map((x) => x['at'])).toEqual([now - 2 * 86400, now - 86400]);
  });
});

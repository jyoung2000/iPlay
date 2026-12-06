// @vitest-environment happy-dom
/**
 * PLAY-FAST-WIN-001 (owner, 2026-12-06: "the time it takes to start a song that's downloaded or with a blue icon
 * takes to long"). Profiled on Windows with the owner's queue: each press of Play re-rendered the list, and every
 * row then (1) measured all its tags with getBoundingClientRect — a forced layout of the whole list — and (2) ran the
 * full title/artist matcher against every starting song. Neither answer changes when the row does not.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagStrip } from './TagStrip';
import { sameRecording } from './Results';
import * as identity from './engine/identity';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const tags = (names: string[]) => names.map((t) => <span key={t} className="genre">{t}</span>);

describe('a re-render that changes nothing costs no layout', () => {
  it('measures a row’s tags once, again only when they change', async () => {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    await act(async () => root.render(<TagStrip>{tags(['Hip-hop', 'Trap', 'Rage'])}</TagStrip>));
    const first = rect.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    // The parent re-renders with new (but equal) children, as the queue does on every press of Play.
    for (let i = 0; i < 5; i++) await act(async () => root.render(<TagStrip>{tags(['Hip-hop', 'Trap', 'Rage'])}</TagStrip>));
    expect(rect.mock.calls.length).toBe(first);
    // Different tags are measured.
    await act(async () => root.render(<TagStrip>{tags(['Hip-hop', 'Trap', 'Plugg', 'Rage'])}</TagStrip>));
    expect(rect.mock.calls.length).toBeGreaterThan(first);
    await act(async () => root.unmount());
  });

  it('works out whether two songs are one recording once per pair', () => {
    const spy = vi.spyOn(identity, 'matchRecordings');
    const a = { key: 'deezer|1|sky', title: 'Sky', artists: ['Playboi Carti'], provider: 'deezer', duration: 193 } as never;
    const b = { key: 'ytmusic|x|sky', title: 'Sky', artists: ['Playboi Carti'], provider: 'ytmusic', duration: 193 } as never;
    const first = sameRecording(a, b);
    for (let i = 0; i < 10; i++) expect(sameRecording(a, b)).toBe(first);
    expect(first).toBe(true);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

// @vitest-environment happy-dom
/**
 * SAVED-TOP-001 / PROFILE-TOP-001 / SETTINGS-TOP-001 (owner, 2026-12-09): "Add a back to top button to saved,
 * profile, and settings as well".
 * The same button the queue (QUEUE-TOP-001) and the Radio tab (RADIO-TOP-001) already carry, on the other three long
 * tabs: Saved, Profile and Settings. On each one it is hidden until that tab's own heading has scrolled away above the
 * screen, a press brings the page back to the top -- instantly when the listener asked for less motion -- and puts
 * keyboard focus on the heading so focus does not vanish with the button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ local: null as null | { handle: (m: string, p: string, b?: Record<string, unknown> | null) => Promise<{ status: number; body: unknown }> } }));
const call = async (m: string, p: string, b?: unknown) => {
  const r = await h.local!.handle(m, p, b as Record<string, unknown> | undefined);
  if (r.status >= 400) throw new Error(String((r.body as { detail?: string }).detail ?? r.status));
  return r.body;
};
vi.mock('./api', () => ({
  api: {
    settings: () => call('GET', '/api/settings'),
    putSettings: (patch: unknown) => call('PUT', '/api/settings', patch),
    profile: () => call('GET', '/api/profile'),
    favArtists: () => call('GET', '/api/fav-artists'),
    editFavArtists: (body: unknown) => call('POST', '/api/fav-artists', body),
    algorithmData: () => call('GET', '/api/algorithm-data'),
    importAlgorithmData: (data: unknown) => call('POST', '/api/import/algorithm-data', data),
    searchArtists: async () => ({ artists: [] }),
    health: () => new Promise(() => {}),
    status: () => new Promise(() => {}),
  },
}));
vi.mock('./MicSettings', () => ({ MicSettings: () => null }));

import { LocalApi } from './engine/local-api';
import { MemoryBackend, Store } from './engine/store';
import type { HttpPort } from './engine/net';
import type { Settings } from './api';
import { SavedView } from './SavedView';
import { ProfileView } from './Profile';
import { SettingsView } from './Settings';
import { clearAlgorithmDrafts } from './useAlgorithmDraft';
import { favArtistsStore } from './fav-artists-store';

const port = { request: async () => { throw new Error('UI tests must not contact providers'); } } as HttpPort;
const settings: Settings = { fresh: false, adventurous: 0.5, audio: true, daily_mb: 100, request_mb: 20, sample_mode: false };
let scrollTo: ReturnType<typeof vi.fn>;
let reduced = false;

beforeEach(async () => {
  clearAlgorithmDrafts();
  favArtistsStore.reset();
  const store = await Store.open(new MemoryBackend());
  h.local = new LocalApi({ store, port, encoder: null });
  reduced = false;
  scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduced : false, media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="Back to the top"]');
/** Put the tab's heading at `bottom` (negative = above the screen) and tell the page it scrolled. */
async function headingTo(id: string, bottom: number) {
  const el = document.getElementById(id);
  expect(el, `#${id} should be on the page`).not.toBeNull();
  el!.getBoundingClientRect = () => ({ top: bottom - 30, bottom, left: 0, right: 800, width: 800, height: 30, x: 0, y: bottom - 30, toJSON() {} }) as DOMRect;
  await act(async () => { window.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 30)); });
}

describe('Back to the top on the Saved tab (SAVED-TOP-001)', () => {
  const show = () => render(<SavedView saved={[]} lists={[]} onLists={() => {}} onPreview={() => {}} onRemoveSaved={() => {}} />);

  it('waits until the Saved heading has scrolled away, then appears', async () => {
    show();
    await waitFor(() => expect(document.getElementById('saved-h')).not.toBeNull());
    expect(button()).toBeNull();
    await headingTo('saved-h', 12);
    expect(button()).toBeNull();
    await headingTo('saved-h', -10);
    expect(button()).not.toBeNull();
  });

  it('a press returns to the top and focuses the Saved heading', async () => {
    show();
    await waitFor(() => expect(document.getElementById('saved-h')).not.toBeNull());
    await headingTo('saved-h', -1800);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement?.id).toBe('saved-h');
  });
});

describe('Back to the top on the Profile tab (PROFILE-TOP-001)', () => {
  it('waits until the Your algorithm heading has scrolled away, then appears and works', async () => {
    render(<ProfileView />);
    await waitFor(() => expect(document.getElementById('pf-h')).not.toBeNull());
    expect(button()).toBeNull();
    await headingTo('pf-h', 40);
    expect(button()).toBeNull();
    await headingTo('pf-h', -2400);
    expect(button()).not.toBeNull();
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement?.id).toBe('pf-h');
  });

  it('jumps instantly when less motion is asked for', async () => {
    reduced = true;
    render(<ProfileView />);
    await waitFor(() => expect(document.getElementById('pf-h')).not.toBeNull());
    await headingTo('pf-h', -2400);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
});

describe('Back to the top on the Settings tab (SETTINGS-TOP-001)', () => {
  const show = () => render(<SettingsView settings={settings} onSettings={vi.fn()} onReset={vi.fn()} onResetTaste={vi.fn()} />);

  it('waits until the Settings heading has scrolled away, then appears and works', async () => {
    show();
    await waitFor(() => expect(document.getElementById('set-h')).not.toBeNull());
    expect(button()).toBeNull();
    await headingTo('set-h', 8);
    expect(button()).toBeNull();
    await headingTo('set-h', -3000);
    expect(button()).not.toBeNull();
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement?.id).toBe('set-h');
  });

  it('keeps the heading focusable without adding it to the tab order', async () => {
    show();
    await waitFor(() => expect(document.getElementById('set-h')).not.toBeNull());
    await headingTo('set-h', -3000);
    await act(async () => button()!.click());
    expect(document.getElementById('set-h')!.getAttribute('tabindex')).toBe('-1');
  });
});

// @vitest-environment happy-dom
// YT-COOKIES-001 / YT-SIGNIN-001 / YT-COOKIES-TEST-001: the Settings "YouTube sign-in" card. "Sign in to YouTube" is
// the main way in; pasted cookies are an advanced option; every new sign-in is tested at once; the card only ever
// shows whether a sign-in is saved; Remove asks first; nothing renders outside the apps.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('./engine/yt-sign-in', () => ({ ytSignInChanged: vi.fn() }));
import { ytSignInChanged } from './engine/yt-sign-in';
import { YouTubeSignIn, statusLine } from './YouTubeSignIn';

type Win = { AirwaveNative?: unknown; __awDl?: (id: number, json: string) => void };
const win = window as unknown as Win;
const SECRET = 'SAPISID=very-secret-value; SID=another';

function shell(answer: (req: Record<string, unknown>) => Record<string, unknown>) {
  const seen: Record<string, unknown>[] = [];
  win.AirwaveNative = {
    downloads: (id: number, json: string) => {
      const req = JSON.parse(json) as Record<string, unknown>;
      seen.push(req);
      queueMicrotask(() => win.__awDl?.(id, JSON.stringify(answer(req))));
    },
  };
  return seen;
}
const none = { saved: false, count: 0, saved_at: null, expires_at: null, problem: null };
const saved = { saved: true, count: 12, saved_at: Date.UTC(2026, 11, 4), expires_at: Date.UTC(2027, 11, 4), problem: null };
const works = { ok: true, verdict: 'works', message: 'Works. YouTube accepted your sign-in and opened an age-restricted test video.', tested_at: 1 };
const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const openAdvanced = () => fireEvent.click(screen.getByText('Advanced: paste exported cookies instead'));

afterEach(() => { cleanup(); delete win.AirwaveNative; vi.mocked(ytSignInChanged).mockClear(); });

describe('YouTube sign-in card', () => {
  it('renders nothing in a plain browser', () => {
    const { container } = render(<YouTubeSignIn />);
    expect(container.innerHTML).toBe('');
  });

  it('Sign in to YouTube is the main action; Test waits for a saved sign-in', async () => {
    shell(() => none);
    render(<YouTubeSignIn />);
    await screen.findByText(/Not signed in/);
    expect(btn('Sign in to YouTube').disabled).toBe(false);
    expect(btn('Test sign-in').disabled).toBe(true);
    expect((screen.getByLabelText('Your YouTube cookies') as HTMLTextAreaElement).closest('details')?.open).toBe(false);
  });

  it('signing in saves, tells the players and tests at once', async () => {
    let on = false;
    const seen = shell((req) => {
      if (req.op === 'yt-sign-in') { on = true; return saved; }
      if (req.op === 'yt-cookies-test') return works;
      return on ? saved : none;
    });
    render(<YouTubeSignIn />);
    await screen.findByText(/Not signed in/);
    await act(async () => { fireEvent.click(btn('Sign in to YouTube')); });
    expect(await screen.findByText(/^Works\. YouTube accepted your sign-in/)).toBeTruthy();
    expect(screen.getByText(/YouTube sign-in saved \(12 cookies\)/)).toBeTruthy();
    expect(seen.map((r) => String(r.op)).filter(op => op.startsWith('yt-cookies') || op === 'yt-sign-in')).toEqual(['yt-cookies', 'yt-sign-in', 'yt-cookies-test']);
    expect(ytSignInChanged).toHaveBeenCalledTimes(1);
    expect(btn('Sign in again')).toBeTruthy();
  });

  it('closing the sign-in saves nothing', async () => {
    const seen = shell((req) => (req.op === 'yt-sign-in' ? { cancelled: true } : none));
    render(<YouTubeSignIn />);
    await screen.findByText(/Not signed in/);
    await act(async () => { fireEvent.click(btn('Sign in to YouTube')); });
    expect(await screen.findByText('Sign-in closed. Nothing was saved.')).toBeTruthy();
    expect(seen.some((r) => r.op === 'yt-cookies-test')).toBe(false);
    expect(ytSignInChanged).not.toHaveBeenCalled();
  });

  it('pasted cookies (advanced) are saved, the box empties, they are never shown, and they are tested', async () => {
    let stored = false;
    const seen = shell((req) => {
      if (req.op === 'yt-cookies-save') { stored = true; return saved; }
      if (req.op === 'yt-cookies-test') return works;
      return stored ? saved : none;
    });
    render(<YouTubeSignIn />);
    await screen.findByText(/Not signed in/);
    openAdvanced();
    fireEvent.change(screen.getByLabelText('Your YouTube cookies'), { target: { value: SECRET } });
    await act(async () => { fireEvent.click(btn('Save cookies')); });
    expect(await screen.findByText(/^Works\./)).toBeTruthy();
    expect(seen.find((r) => r.op === 'yt-cookies-save')?.text).toBe(SECRET);
    expect((screen.getByLabelText('Your YouTube cookies') as HTMLTextAreaElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain('very-secret-value');
  });

  it('a refused paste shows the reason and keeps the text for fixing', async () => {
    shell((req) => (req.op === 'yt-cookies-save' ? { error: 'These cookies are not signed in to YouTube. Sign in at youtube.com, then export them again.' } : none));
    render(<YouTubeSignIn />);
    await screen.findByText(/Not signed in/);
    openAdvanced();
    fireEvent.change(screen.getByLabelText('Your YouTube cookies'), { target: { value: 'PREF=x' } });
    await act(async () => { fireEvent.click(btn('Save cookies')); });
    expect((await screen.findByRole('alert')).textContent).toMatch(/not signed in/);
    expect((screen.getByLabelText('Your YouTube cookies') as HTMLTextAreaElement).value).toBe('PREF=x');
    expect(ytSignInChanged).not.toHaveBeenCalled();
  });

  it('Test sign-in reports a signed-out sign-in with what to do', async () => {
    const seen = shell((req) => (req.op === 'yt-cookies-test'
      ? { ok: false, verdict: 'rotated', message: 'YouTube has signed these cookies out. Export again from a private (incognito) window.', tested_at: 1 }
      : saved));
    render(<YouTubeSignIn />);
    await screen.findByText(/YouTube sign-in saved/);
    await act(async () => { fireEvent.click(btn('Test sign-in')); });
    expect((await screen.findByRole('alert')).textContent).toMatch(/private \(incognito\) window/);
    expect(seen.filter((r) => r.op === 'yt-cookies-test')).toHaveLength(1);
  });

  it('remove asks first, the question stands alone, then removes', async () => {
    let on = true;
    const seen = shell((req) => {
      if (req.op === 'yt-cookies-clear') on = false;
      if (req.op === 'yt-cookies-test') return works;
      return on ? saved : none;
    });
    render(<YouTubeSignIn />);
    await screen.findByText(/YouTube sign-in saved/);
    await act(async () => { fireEvent.click(btn('Test sign-in')); });
    await screen.findByText(/^Works\./);
    fireEvent.click(btn('Remove sign-in…'));
    expect(screen.queryByText(/^Works\./)).toBeNull();
    fireEvent.click(btn('Keep'));
    expect(seen.some((r) => r.op === 'yt-cookies-clear')).toBe(false);
    fireEvent.click(btn('Remove sign-in…'));
    await act(async () => { fireEvent.click(btn('Remove')); });
    await screen.findByText(/Not signed in/);
    expect(screen.getByText(/Removed. jPlay no longer uses a YouTube sign-in/)).toBeTruthy();
    expect(ytSignInChanged).toHaveBeenCalledTimes(1);
  });

  it('EXPLICIT-PREFER-001: the Prefer explicit versions box shows the setting and reports a change', async () => {
    shell(() => none);
    const changes: boolean[] = [];
    const { rerender } = render(<YouTubeSignIn preferExplicit={false} onPreferExplicit={(on) => changes.push(on)} />);
    await screen.findByText(/Not signed in/);
    const box = screen.getByRole('checkbox', { name: 'Prefer explicit versions of songs' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText(/clean version plays only when no explicit version exists/)).toBeTruthy();
    fireEvent.click(box);
    expect(changes).toEqual([true]);
    rerender(<YouTubeSignIn preferExplicit onPreferExplicit={(on) => changes.push(on)} />);
    expect((screen.getByRole('checkbox', { name: 'Prefer explicit versions of songs' }) as HTMLInputElement).checked).toBe(true);
  });

  it('says when a saved sign-in cannot be used', () => {
    expect(statusLine({ ...none, problem: 'The saved YouTube sign-in has expired. Paste fresh cookies.' })).toMatch(/expired/);
    expect(statusLine(null)).toBe('Checking…');
    expect(statusLine({ ...saved, count: 1 })).toMatch(/\(1 cookie\) ·/);
  });
});

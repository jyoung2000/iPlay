// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { YouTubeAccounts } from './YouTubeAccounts';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({
  ...await orig<typeof import('./engine/downloads')>(),
  hubRequest,
  downloadsAvailable: () => true,
  dl: { ytAccounts: vi.fn(async () => ({ active: null, accounts: {} })), ytAccountsActive: vi.fn(), ytSignIn: vi.fn(), ytCookiesClear: vi.fn(), ytCookiesTest: vi.fn() },
}));
vi.mock('./engine/yt-sign-in', () => ({ ytSignInChanged: vi.fn() }));

type Account = { id: string; label: string; email?: string; connected: boolean };
let snapshot: { rev: number; accounts: Account[]; activeId: string | null; autoSwitch: boolean };
beforeEach(() => {
  vi.stubGlobal('AirwaveNative', { docker: true });
  snapshot = { rev: 0, accounts: [], activeId: null, autoSwitch: true };
  hubRequest.mockImplementation(async (_action: string, req: { action: string; rev?: number; [key: string]: unknown }) => {
    if (req.action === 'list') return structuredClone(snapshot);
    if (req.rev !== snapshot.rev) throw new Error('YouTube accounts changed on another device.');
    if (req.action === 'add') {
      const id = `account-${snapshot.accounts.length + 1}`;
      snapshot = { ...snapshot, rev: snapshot.rev + 1, accounts: [...snapshot.accounts, {
        id, label: String(req.label), ...(req.email ? { email: String(req.email) } : {}), connected: false,
      }], activeId: snapshot.activeId ?? id };
      return structuredClone(snapshot);
    }
    if (req.action === 'rename') {
      snapshot = { ...snapshot, rev: snapshot.rev + 1, accounts: snapshot.accounts.map(a => a.id === req.accountId ? {
        ...a, label: String(req.label), ...(req.email ? { email: String(req.email) } : { email: undefined }),
      } : a) };
      return structuredClone(snapshot);
    }
    if (req.action === 'auto-switch') {
      snapshot = { ...snapshot, rev: snapshot.rev + 1, autoSwitch: req.enabled === true };
      return structuredClone(snapshot);
    }
    if (req.action === 'remove') {
      snapshot = { ...snapshot, rev: snapshot.rev + 1, accounts: snapshot.accounts.filter(a => a.id !== req.accountId), activeId: snapshot.activeId === req.accountId ? null : snapshot.activeId };
      return structuredClone(snapshot);
    }
    if (req.action === 'select') {
      snapshot = { ...snapshot, rev: snapshot.rev + 1, activeId: String(req.accountId) };
      return structuredClone(snapshot);
    }
    return structuredClone(snapshot);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hubRequest.mockReset(); });

it('adds many YouTube accounts, toggles auto-switch, and removes one without touching the rest', async () => {
  await act(async () => { render(<YouTubeAccounts/>) });
  expect(await screen.findByText('No YouTube accounts saved yet.')).toBeTruthy();
  const input = screen.getByLabelText('New account label');
  for (let i = 1; i <= 8; i++) {
    fireEvent.change(input, { target: { value: `Creator ${i}` } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add account' })) });
  }
  expect(screen.getByText('Creator 8')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Delete account' }).length).toBe(8);
  const toggle = screen.getByRole('checkbox', { name: /Auto-switch/ }) as HTMLInputElement;
  await act(async () => { fireEvent.click(toggle) });
  expect(snapshot.autoSwitch).toBe(false);
  vi.stubGlobal('confirm', vi.fn(() => true));
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Delete account' })[0]!) });
  await vi.waitFor(() => expect(screen.getAllByRole('button', { name: 'Delete account' }).length).toBe(7));
  expect(screen.queryByText('Creator 1')).toBeNull();
  expect(screen.getByText('Creator 8')).toBeTruthy();
});

it('lets a listener show an account email and edit the label and email later', async () => {
  await act(async () => { render(<YouTubeAccounts/>) });
  fireEvent.change(screen.getByLabelText('New account label'), { target: { value: 'Creator' } });
  fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'creator@example.com' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add account' })) });
  expect(await screen.findByText('creator@example.com')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit label' })) });
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Creator main' } });
  fireEvent.change(screen.getAllByLabelText('Email (optional)').at(-1)!, { target: { value: 'main@example.com' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save label' })) });
  expect(await screen.findByText('Creator main')).toBeTruthy();
  expect(screen.getByText('main@example.com')).toBeTruthy();
});

it('stores a personal catalog key through the settings route and clears the entry on submit',async()=>{
  const previous=hubRequest.getMockImplementation()!;
  hubRequest.mockImplementation(async (op,body)=>body.action==='search-settings'
    ? {hasKey:!!body.apiKey,useAccount:false,editable:true}:previous(op,body));
  await act(async()=>{render(<YouTubeAccounts/>)});
  const field=await screen.findByLabelText('YouTube Data API key') as HTMLInputElement;
  const value='fixture'.repeat(5);
  fireEvent.change(field,{target:{value}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Save key'}))});
  expect(field.value).toBe('');
  expect(hubRequest).toHaveBeenCalledWith('youtube-accounts',{action:'search-settings',apiKey:value});
  expect(screen.getByText('Personal API key saved on your server.')).toBeTruthy();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Remove key'}))});
  expect(screen.getByText('No personal API key saved.')).toBeTruthy();
});

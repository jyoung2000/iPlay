// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { YouTubeAccounts } from './YouTubeAccounts';

const { hubRequest, profileDiagnostics, testProfileAccount } = vi.hoisted(() => ({
  hubRequest:vi.fn(), profileDiagnostics:vi.fn(), testProfileAccount:vi.fn(),
}));
vi.mock('./engine/profile-diagnostics', () => ({profileDiagnostics,testProfileAccount}));
vi.mock('./engine/downloads', () => ({hubRequest, dl:{
  ytAccountsActive:async () => {}, ytAccounts:async () => ({accounts:{a:{saved:true},b:{saved:true}}}),
}}));
vi.mock('./engine/yt-sign-in', () => ({ ytSignInChanged:vi.fn() }));
vi.mock('./engine/yt-signed-in', () => ({ setYtSignedIn:vi.fn() }));

beforeEach(() => {
  vi.stubGlobal('AirwaveNative', { docker:true });
  hubRequest.mockResolvedValue({rev:4, activeId:'a', autoSwitch:true, accounts:[
    {id:'a',label:'Personal',connected:true}, {id:'b',label:'Other',connected:false},
  ]});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('reads profile status without probing, counts down locally and keeps checks separate from public search', async () => {
  vi.useFakeTimers();
  const now = Date.now();
  profileDiagnostics.mockResolvedValue({ requestsToday:0, inFlight:1, cooldownUntil:now + 61000 });
  testProfileAccount.mockResolvedValueOnce({requestsToday:1,inFlight:0,lastSuccess:now + 62000})
    .mockRejectedValueOnce(Error('raw-secret'));
  await act(async () => { render(<YouTubeAccounts/>); });
  const row = within(screen.getByText('Personal').closest('article')!);
  expect(profileDiagnostics).toHaveBeenCalledWith('a');
  expect(testProfileAccount).not.toHaveBeenCalled();
  expect(row.getByText(/Handling public searches/i).parentElement?.textContent).toMatch(/No.*private/i);
  expect(row.getByText('Requests today').parentElement?.textContent).toContain('0');
  expect(row.getByText(/1:01/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(row.getByText(/0:59/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(row.getByText('Cooldown').parentElement?.textContent).toContain('None');
  expect(testProfileAccount).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(row.getByText('Test connection')); });
  expect(testProfileAccount).toHaveBeenCalledWith('a',false);
  expect(row.getByText('Requests today').parentElement?.textContent).toContain('1');
  await act(async () => { fireEvent.click(row.getByText('Retry')); });
  expect(testProfileAccount).toHaveBeenCalledWith('a',true);
  expect(row.getByRole('alert')).toBeTruthy();
  expect(document.body.innerHTML).not.toContain('raw-secret');
  const other = within(screen.getByText('Other').closest('article')!);
  expect((other.getByText('Test connection') as HTMLButtonElement).disabled).toBe(true);
  expect(other.getByText('Requests today').parentElement?.textContent).toMatch(/Unavailable/);
});

it.each(['bot','network','web','unknown','rotated','ok'])('reports native %s checks once without switching on ambiguous failures', async verdict => {
  vi.stubGlobal('AirwaveNative', { downloads:vi.fn() });
  profileDiagnostics.mockResolvedValue(undefined);
  testProfileAccount.mockResolvedValue({native:true,verdict,requestsToday:2,inFlight:0,
    ...(verdict === 'ok' ? {lastSuccess:Date.now()} : {lastFailure:Date.now(),reason:verdict === 'bot' ? 'YouTube refused this check. Wait before retrying.' : 'raw-secret'})});
  await act(async () => { render(<YouTubeAccounts/>); });
  const row = within(screen.getByText('Personal').closest('article')!);
  expect(row.queryByText('Test sign-in')).toBeNull();
  expect(testProfileAccount).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(row.getByText('Retry')); });
  expect(testProfileAccount).toHaveBeenCalledExactlyOnceWith('a',true);
  if (verdict === 'bot') expect(row.getByText('Last failure').parentElement?.textContent).toMatch(/refused|verification/i);
  expect(row.getByText('Sign-in checks today').parentElement?.textContent).toContain('2');
  expect(row.getByText(/Handling public searches/i).parentElement?.textContent).toMatch(/No.*private/i);
  expect(hubRequest).toHaveBeenCalledWith('youtube-accounts',expect.objectContaining({action:'health',accountId:'a',
    state:verdict === 'ok' ? 'available' : verdict === 'rotated' ? 'needs_sign_in' : 'unknown'}));
  expect(hubRequest).not.toHaveBeenCalledWith('youtube-accounts',expect.objectContaining({action:'switch'}));
  expect(document.body.innerHTML).not.toContain('raw-secret');
});

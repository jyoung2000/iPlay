// ANDROID-SYNC-CODE-GENERATE-001: the Docker web Settings can generate a code for Android too.
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({ ...(await orig<typeof import('./engine/downloads')>()), hubRequest }));
vi.mock('./DockerAdmin', () => ({ AdminUnlock: () => null }));

import { AccountMenu, HubSettings, useHubSync } from './HubSettings';
import { api } from './api';

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AirwaveNative', { docker: true, hubMode: 'guest', downloads: () => undefined });
});

afterEach(() => {
  cleanup();
  hubRequest.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.removeItem('jplay.issue-ticket');
});

it('Docker guest Settings generates an Android sync code without an account', async () => {
  hubRequest.mockImplementation(async (action: string) => action === 'ticket' ? { code: 'one-time-123' } : { connected: false, web: true });
  render(<SyncedSettings/>);
  await screen.findByLabelText('Android sync code');
  const btn = await screen.findByRole('button', { name: 'Generate Android code' });
  fireEvent.click(btn);
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('ticket', {}));
  const code = await screen.findByLabelText('One-time Android code') as HTMLInputElement;
  expect(code.value).toBe('one-time-123');
  fireEvent.click(screen.getByRole('button', {name:'Hide code'}));
  expect(screen.queryByLabelText('One-time Android code')).toBeNull();
});

it('disables pairing over an insecure connection', async () => {
  vi.stubGlobal('isSecureContext', false);
  hubRequest.mockResolvedValue({connected:false,web:true});
  render(<SyncedSettings/>);
  await screen.findByLabelText('Android sync code');
  expect((screen.getByRole('button', {name:'Generate Android code'}) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Android sync code') as HTMLInputElement).disabled).toBe(true);
});

function SyncedSettings() {
  useHubSync(async () => {}, [], () => false);
  return <HubSettings/>;
}

it('respects a saved browser opt-out and syncs immediately when enabled',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true,account:true,linked:true,downloads:()=>undefined});
  localStorage.setItem('jplay.auto-sync.browser-off','off');
  hubRequest.mockResolvedValue({connected:true,web:true,account:'Test account',library:'browser-off'});
  const sync=vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],changed:false,rev:1});
  render(<SyncedSettings/>);
  const toggle=await screen.findByLabelText(/Automatically sync every minute/) as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  expect(sync).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(()=>expect(sync).toHaveBeenCalledTimes(1));
  expect(localStorage.getItem('jplay.auto-sync.browser-off')).toBe('on');
  window.dispatchEvent(new Event('jplay-settings-saved'));
  await waitFor(()=>expect(sync).toHaveBeenCalledTimes(2));
});

it('syncs a burst of queue edits once and resumes immediately when discovery finishes', async () => {
  mockAccount();
  function Queue({keys,busy=false}:{keys:string[];busy?:boolean}) {
    useHubSync(async()=>{}, keys.map(key=>({key})) as import('./api').Track[], ()=>busy);
    return null;
  }
  const {rerender}=render(<Queue keys={['a']}/>);
  await waitFor(()=>expect(api.hubSync).toHaveBeenCalledTimes(1));
  rerender(<Queue keys={['a','b']}/>);
  rerender(<Queue keys={['b','a']}/>);
  await waitFor(()=>expect(api.hubSync).toHaveBeenCalledTimes(2));
  rerender(<Queue keys={['b','c','a']} busy/>);
  expect(api.hubSync).toHaveBeenCalledTimes(2);
  rerender(<Queue keys={['b','c','a']}/>);
  await waitFor(()=>expect(api.hubSync).toHaveBeenCalledTimes(3));
});

it('imports the guest queue before switching to the private library, storing only a resume flag', async () => {
  hubRequest.mockImplementation(async (action:string) => action === 'ticket' ? { upgraded:true } : {connected:false,web:true});
  const sync = vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],changed:false,rev:1});
  const reload = vi.spyOn(window.location,'reload').mockImplementation(() => {});
  render(<SyncedSettings/>);
  await screen.findByLabelText('Android sync code');
  fireEvent.click(screen.getByRole('button',{name:'Generate Android code'}));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(sync).toHaveBeenCalledBefore(reload);
  expect(sessionStorage.getItem('jplay.issue-ticket')).toBe('1');
});

function mockAccount(viewer=false) {
  const profile = { connected:true, web:true, account:'Test account', viewer, email:'', phones:0, avatar:null };
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],changed:false,rev:1});
  hubRequest.mockImplementation(async (action:string, payload) => {
    if (action === 'info') return {...profile};
    if (action === 'name') profile.account = payload.name;
    if (action === 'email') profile.email = payload.email;
    if (action === 'avatar') profile.avatar = payload.avatar;
    if (action === 'ticket') return {code:'android-ticket'};
    return {};
  });
}

it('edits the profile independently, confirms passwords, and preserves password whitespace', async () => {
  mockAccount();
  render(<SyncedSettings/>);
  const name = await screen.findByLabelText('Display name') as HTMLInputElement;
  await waitFor(() => expect(name.value).toBe('Test account'));
  fireEvent.change(name,{target:{value:' Listener '}});
  fireEvent.click(screen.getByRole('button',{name:'Save display name'}));
  await screen.findByText('Display name saved.');
  expect(hubRequest).toHaveBeenCalledWith('name',{name:'Listener'});
  fireEvent.change(screen.getByLabelText('Add email (optional)'),{target:{value:'listener@example.test'}});
  fireEvent.click(screen.getByRole('button',{name:'Save email'}));
  await screen.findByText('Email · listener@example.test');
  fireEvent.click(screen.getByText('Change password'));
  const password = ' test password ';
  fireEvent.change(screen.getByLabelText('New password'),{target:{value:password}});
  fireEvent.change(screen.getByLabelText('Confirm password'),{target:{value:'wrong password'}});
  fireEvent.click(screen.getByRole('button',{name:'Save password'}));
  expect(screen.getByRole('alert').textContent).toContain('don’t match');
  expect(hubRequest).not.toHaveBeenCalledWith('password',expect.anything());
  fireEvent.change(screen.getByLabelText('Confirm password'),{target:{value:password}});
  fireEvent.click(screen.getByRole('button',{name:'Save password'}));
  await screen.findByText('Password saved.');
  expect(hubRequest).toHaveBeenCalledWith('password',{password});
  expect((screen.getByLabelText('New password') as HTMLInputElement).value).toBe('');
});

it('opens the owner editor from the sidebar, updates the icon immediately and protects unsaved edits', async () => {
  mockAccount();
  vi.stubGlobal('AirwaveNative',{docker:true,linked:true,account:true,downloads:()=>undefined});
  const settings=vi.fn(),saved=vi.fn();
  const confirm=vi.fn().mockReturnValue(false);
  vi.stubGlobal('confirm',confirm);
  function Menu(){
    useHubSync(async()=>{},[],()=>false);
    return <AccountMenu openSettings={settings}/>;
  }
  render(<Menu/>);
  await waitFor(()=>expect(api.hubSync).toHaveBeenCalled());
  window.addEventListener('jplay-profile-saved',saved,{once:true});
  fireEvent.click(screen.getByRole('button',{name:'My account'}));
  await screen.findByRole('dialog',{name:'Account settings'});
  fireEvent.click(screen.getByRole('button',{name:'Headphones'}));
  await screen.findByText('Profile icon saved.');
  expect(hubRequest).toHaveBeenCalledWith('avatar',{avatar:'headphones'});
  expect(saved).toHaveBeenCalledOnce();
  expect(screen.getByRole('button',{name:'Headphones'}).getAttribute('aria-pressed')).toBe('true');
  fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'Unsaved'}});
  fireEvent.click(screen.getByRole('button',{name:'Done'}));
  expect(confirm).toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeTruthy();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button',{name:'Sync and devices'}));
  expect(settings).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('issues a single fresh ticket after importing a guest library', async () => {
  mockAccount();
  sessionStorage.setItem('jplay.issue-ticket','1');
  render(<SyncedSettings/>);
  const code = await screen.findByLabelText('One-time Android code') as HTMLInputElement;
  expect(code.value).toBe('android-ticket');
  expect(sessionStorage.getItem('jplay.issue-ticket')).toBeNull();
  expect(hubRequest.mock.calls.filter(([action]) => action === 'ticket')).toHaveLength(1);
});

it('checks for newer queue changes before pairing and stops for conflicts', async () => {
  mockAccount();
  render(<SyncedSettings/>);
  await waitFor(() => expect(api.hubSync).toHaveBeenCalled());
  vi.mocked(api.hubSync).mockResolvedValueOnce({conflicts:['queue'],changed:false,rev:1});
  fireEvent.click(await screen.findByRole('button',{name:'Generate Android code'}));
  await screen.findByText('Choose a library copy above before linking Android.');
  expect(screen.getByRole('button',{name:'Keep server copy'})).toBeTruthy();
  expect(hubRequest).not.toHaveBeenCalledWith('ticket',{});
  fireEvent.click(screen.getByRole('button',{name:'Keep server copy'}));
  await waitFor(() => expect(api.hubSync).toHaveBeenCalledWith('server'));
});

it('keeps profile and account password controls out of a linked viewer session', async () => {
  mockAccount(true);
  render(<SyncedSettings/>);
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('info'));
  await waitFor(() => expect(screen.queryByLabelText('Display name')).toBeNull());
  expect(screen.queryByText('Change password')).toBeNull();
  expect(screen.queryByLabelText('Password for sync code')).toBeNull();
  expect(screen.queryByRole('button',{name:'Generate Android code'})).toBeNull();
  expect(screen.getByRole('button',{name:'Sync now'})).toBeTruthy();
});

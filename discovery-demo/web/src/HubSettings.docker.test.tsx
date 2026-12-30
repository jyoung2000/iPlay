// ANDROID-SYNC-CODE-GENERATE-001: the Docker web Settings can generate a code for Android too.
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({ ...(await orig<typeof import('./engine/downloads')>()), hubRequest }));

import { AccountMenu, HubSettings, useHubSync } from './HubSettings';
import { SettingsView } from './Settings';
import { api, type Settings } from './api';
import { SoundPreset } from './SoundPreset';
import { BUILT_IN_ALGORITHM, BUILT_IN_ID, createFrom } from './engine/algorithms';

beforeEach(() => {
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api,'settings').mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AirwaveNative', { docker: true, hubMode: 'guest', downloads: () => undefined });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  hubRequest.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.removeItem('jplay.issue-ticket');
});

it('keeps Android updates in Settings and the compact profile in My Algorithm', async () => {
  vi.stubGlobal('AirwaveNative', {
    hubAvailable: () => true,
    updateInfo: () => JSON.stringify({ version: '0.20.153', code: 213, kind: 'arm64' }),
  });
  vi.spyOn(api,'health').mockImplementation(()=>new Promise(()=>{}));
  vi.spyOn(api,'status').mockImplementation(()=>new Promise(()=>{}));
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false}));
  render(<SettingsView settings={null} onSettings={vi.fn()} onReset={vi.fn()} onResetTaste={vi.fn()}/>);
  const updates = await screen.findByRole('region', { name: 'App updates' });
  expect(screen.queryByRole('region', {name:'Profile'})).toBeNull();
  render(<HubSettings overview/>);
  const profile = screen.getByRole('region', { name: 'Profile' });
  expect(profile.dataset.compact).toBe('true');
  expect(profile.querySelector('#profile-options')?.hasAttribute('hidden')).toBe(true);
  fireEvent.click(within(profile).getByRole('button', { name:'Sync code' }));
  expect(profile.querySelector('#profile-options')?.hasAttribute('hidden')).toBe(false);
  expect(within(profile).getByLabelText('Sync code')).toBeTruthy();
  expect(within(updates).getByRole('button', { name: 'Check for updates' })).toBeTruthy();
  expect(within(profile).getByText(/Private libraries also upload/)).toBeTruthy();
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
  const toggle=await screen.findByLabelText(/Automatically sync this library/) as HTMLInputElement;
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

it('pushes queue edits during discovery and pulls new revisions only for the linked library', async () => {
  hubRequest.mockResolvedValue({connected:true,web:true,account:'Test',library:'one'});
  const sync=vi.spyOn(api,'hubSync').mockResolvedValue({changed:false,rev:3,conflicts:[]});
  const refresh=vi.fn(async()=>{});
  function View(){ useHubSync(refresh,[],()=>true); return null }
  render(<View/>);
  await waitFor(()=>expect(sync).toHaveBeenCalledTimes(1));
  window.dispatchEvent(new Event('jplay-queue-edited'));
  window.dispatchEvent(new Event('jplay-queue-edited'));
  await waitFor(()=>expect(sync).toHaveBeenCalledTimes(2));
  const hint=(library:string,revision:number)=>window.dispatchEvent(new CustomEvent('jplay-queue-revision',{detail:{library,revision}}));
  hint('other',9);hint('one',3);
  await new Promise(r=>setTimeout(r,100));
  expect(sync).toHaveBeenCalledTimes(2);
  sync.mockResolvedValueOnce({changed:true,rev:4,queueCleared:true,conflicts:[]});
  hint('one',4);
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(true));
  expect(sync).toHaveBeenCalledTimes(3);
});

function linkedQueue() {
  vi.useFakeTimers();
  hubRequest.mockResolvedValue({connected:true,web:true,account:'Test',library:'sync-fixture'});
  const unchanged = {changed:false,rev:24,queueRev:9,conflicts:[]};
  const sync = vi.spyOn(api,'hubSync').mockResolvedValue(unchanged);
  const refresh = vi.fn(async () => {});
  function View({order, priority=order}:{order:string[];priority?:string[]}) {
    const tracks = priority.map(key=>({key})) as import('./api').Track[];
    useHubSync(refresh,tracks,()=>false,undefined,undefined,order.join('\n'));
    return null;
  }
  const advance = (ms:number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) });
  return {sync,refresh,View,advance,unchanged};
}

it('recovers a timed-out queue exchange even if the service already consumed the update', async () => {
  const {sync,refresh,View,advance}=linkedQueue();
  sync.mockRejectedValueOnce(new Error('SocketTimeoutException: timeout'));
  render(<View order={['a','b']}/>);
  await advance(1999);
  expect(sync).toHaveBeenCalledOnce();
  await advance(1);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
  await advance(12000);
  expect(sync).toHaveBeenCalledTimes(2);
});

it('backs off after a 503, cancels the retry on reconnect and leaves an expired pairing alone', async () => {
  const {sync,View,advance}=linkedQueue();
  sync.mockRejectedValueOnce(Object.assign(new Error('The music engine stopped.'),{status:503}))
    .mockRejectedValueOnce(new Error('HTTP 503'));
  const ui=render(<View order={['a']}/>);
  await advance(2000);
  expect(sync).toHaveBeenCalledTimes(2);
  fireEvent(window,new Event('online'));
  await advance(10000);
  expect(sync).toHaveBeenCalledTimes(3);
  ui.unmount();
  sync.mockRejectedValueOnce(new Error('Invalid or expired pairing.'));
  render(<View order={['a']}/>);
  await advance(10000);
  expect(sync).toHaveBeenCalledTimes(4);
});

it('retries a failed view refresh on a no-op exchange and stops retrying after success', async () => {
  const {sync,refresh,View,advance,unchanged} = linkedQueue();
  sync.mockResolvedValueOnce({...unchanged,queueChanged:true});
  refresh.mockRejectedValueOnce(new Error('Store temporarily unavailable'));
  render(<View order={['11','22']}/>);
  await advance(0);
  expect(refresh).toHaveBeenCalledTimes(1);
  await advance(15000);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(2);
  await advance(15000);
  expect(sync).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('repairs a stale visible order on a no-op reply without treating it as a server edit', async () => {
  const {sync,refresh,View,advance,unchanged}=linkedQueue();
  sync.mockResolvedValueOnce({...unchanged,committedQueue:{count:2,order:'abcdef00'}});
  const ui=render(<View order={['a','b']}/>);
  await advance(0);
  expect(refresh).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledWith(undefined);
  const current=sync.mock.calls[0]![1]!;
  sync.mockResolvedValue({...unchanged,committedQueue:current});
  await advance(15000);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
  ui.unmount();
});

it('rereads a same-length reorder already committed by the service while the page was asleep', async () => {
  const {sync,refresh,View,advance} = linkedQueue();
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(true);
  let stored = ['11','22'];
  let visible = stored;
  refresh.mockImplementation(async () => { visible = stored });
  render(<View order={visible}/>);
  await advance(0);
  stored = ['22','11'];
  fireEvent(document,new Event('visibilitychange'));
  await advance(0);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(visible).toEqual(['11','22']);
  hidden.mockReturnValue(false);
  fireEvent(document,new Event('visibilitychange'));
  await advance(0);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(visible).toEqual(['22','11']);
});

it('does not schedule a second exchange when Play rotates preload priorities without editing the queue', async () => {
  const {sync,View,advance} = linkedQueue();
  const order = ['11','22','33'];
  const {rerender} = render(<View order={order}/>);
  await advance(0);
  fireEvent(window,new Event('jplay-queue-edited'));
  rerender(<View order={order} priority={['22','33','11']}/>);
  await advance(60);
  expect(sync).toHaveBeenCalledTimes(2);
  await advance(500);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(sync.mock.calls[1]).toEqual(sync.mock.calls[0]);
});

it('sends only count and a stable order fingerprint for empty and reordered visible queues', async () => {
  const {sync,View,advance} = linkedQueue();
  const {rerender} = render(<View order={[]}/>);
  await advance(0);
  rerender(<View order={['11','22','33']}/>);
  await advance(350);
  rerender(<View order={['22','11','33']}/>);
  await advance(350);
  expect(sync.mock.calls).toEqual([
    [undefined,{count:0,order:'811c9dc5'}],
    [undefined,{count:3,order:'ae8b4f6d'}],
    [undefined,{count:3,order:'d5c35795'}],
  ]);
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

it('shows one mobile identity row and keeps the account editor available on tap', async () => {
  vi.stubGlobal('navigator', {userAgent:'Macintosh',maxTouchPoints:5});
  mockAccount();
  render(<SyncedSettings/>);
  const identity=await screen.findByRole('button',{name:'Open profile for Test account'});
  expect(screen.queryByLabelText('Display name')).toBeNull();
  expect(screen.getByText('Link to Android').closest('details')?.open).toBe(false);
  fireEvent.click(identity);
  const editor=within(await screen.findByRole('dialog',{name:'Account settings'}));
  expect((editor.getByLabelText('Display name') as HTMLInputElement).value).toBe('Test account');
  fireEvent.click(editor.getByRole('button',{name:'Done'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button',{name:'Sync now'})).toBeTruthy();
});

it('updates the default label on a display name save without changing the login or custom algorithms', async () => {
  const profile = {connected:true,web:true,library:'rename-owner',account:'bob',signInName:'bob'};
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],changed:false,rev:1});
  hubRequest.mockImplementation(async (action:string, payload) => {
    if(action==='info') return {...profile};
    if(action==='name') {
      profile.account=payload.name;
      return {ok:true,name:profile.account};
    }
    return {};
  });
  const settings={algorithms:[createFrom(BUILT_IN_ALGORITHM,'Drive','drive')],active_algorithm:BUILT_IN_ID} as Settings;
  render(<><SyncedSettings/><SoundPreset settings={settings} onSaved={vi.fn()} manage={vi.fn()}/></>);
  const picker=screen.getByRole('combobox',{name:'Current algorithm'}) as HTMLSelectElement;
  await within(picker).findByRole('option',{name:"bob's default"});
  fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'Bobby'}});
  fireEvent.click(screen.getByRole('button',{name:'Save display name'}));
  await screen.findByText('Display name saved.');
  expect(picker.selectedOptions[0]?.textContent).toBe("Bobby's default");
  expect(picker.value).toBe(BUILT_IN_ID);
  expect(within(picker).getByRole('option',{name:'Drive'})).toBeTruthy();
  expect(screen.getByText('Your sign-in name stays bob.')).toBeTruthy();
});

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

it('keeps account password controls out of a linked viewer session', async () => {
  mockAccount(true);
  render(<SyncedSettings/>);
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('info'));
  await waitFor(() => expect(screen.queryByLabelText('Display name')).toBeNull());
  expect(screen.queryByText('Change password')).toBeNull();
  expect(screen.queryByLabelText('Password for sync code')).toBeNull();
  expect(screen.queryByRole('button',{name:'Generate Android code'})).toBeNull();
  expect(screen.getByRole('button',{name:'Sync now'})).toBeTruthy();
});

function linkedViewer(claim=false) {
  vi.stubGlobal('AirwaveNative',{docker:true,linked:true,account:true,downloads:()=>undefined});
  const profile={connected:true,web:true,library:'paired-browser',account:'Android library',viewer:true,canSetPassword:claim,canClaim:claim,hasPassword:!claim,phones:1};
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],changed:false,rev:1});
  hubRequest.mockImplementation(async (route:string,body)=>{
    if(route==='info')return {...profile};
    if(route!=='profile')return {};
    if(body.action==='name')profile.account=body.name;
    if(body.action==='signin'||body.action==='claim'){
      if(body.password!=='test-owner-pass')throw Error();
      profile.viewer=false;
      return {ok:true};
    }
    return {name:profile.account,avatar:null};
  });
  return profile;
}

it('opens the linked profile from My Algorithm, hides the Android download and requires the owner password for account access',async()=>{
  linkedViewer();
  const onSettings=vi.fn();
  vi.spyOn(api,'health').mockImplementation(()=>new Promise(()=>{}));
  vi.spyOn(api,'status').mockImplementation(()=>new Promise(()=>{}));
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false}));
  function LinkedSettings(){
    useHubSync(async()=>{},[],()=>false);
    return <><HubSettings overview/><SettingsView settings={null} onSettings={onSettings} onReset={vi.fn()} onResetTaste={vi.fn()}/></>;
  }
  render(<LinkedSettings/>);
  await screen.findByRole('button',{name:'Open profile for Android library'});
  expect(screen.queryByText('Download Android app')).toBeNull();
  const tile=await screen.findByRole('button',{name:'Open profile for Android library'});
  expect(tile.querySelector('.jplay-avatar')).toBeTruthy();
  fireEvent.click(tile);
  const modal=within(await screen.findByRole('dialog',{name:'Account settings'}));
  fireEvent.change(modal.getByLabelText('Display name'),{target:{value:'New listener'}});
  fireEvent.click(modal.getByRole('button',{name:'Save display name'}));
  await modal.findByText('Display name saved.');
  expect(hubRequest).toHaveBeenCalledWith('profile',{action:'name',name:'New listener'});
  expect(screen.getByRole('button',{name:'Open profile for New listener'})).toBeTruthy();
  expect(modal.queryByText('Sign in as owner')).toBeNull();
  expect(modal.queryByLabelText('Owner password')).toBeNull();
  fireEvent.click(modal.getByRole('button',{name:'Done'}));
  const editor=within(screen.getByRole('region',{name:'Profile'}));
  const admin=screen.getByRole('heading',{name:'Admin mode'});
  expect(admin.closest('.settings [data-topic]')?.getAttribute('data-topic')).toBe('Advanced');
  expect(editor.queryByText('Admin mode')).toBeNull();
  fireEvent.click(editor.getByRole('button',{name:'Sync and devices'}));
  fireEvent.click(editor.getByText('Sign in as owner'));
  const password=editor.getByLabelText('Owner password');
  fireEvent.change(password,{target:{value:'incorrect-test'}});
  fireEvent.click(editor.getByRole('button',{name:'Sign in'}));
  await editor.findByRole('alert');
  expect(editor.queryByLabelText('Add email (optional)')).toBeNull();
  expect(editor.queryByText('Change password')).toBeNull();
  fireEvent.change(password,{target:{value:'test-owner-pass'}});
  fireEvent.click(editor.getByRole('button',{name:'Sign in'}));
  fireEvent.click(await editor.findByRole('button',{name:/Open profile for/}));
  const owner=within(await screen.findByRole('dialog',{name:'Account settings'}));
  await owner.findByLabelText('Add email (optional)');
  expect(owner.getByText('Change password')).toBeTruthy();
  fireEvent.click(owner.getByRole('button',{name:'Done'}));
  expect(screen.queryByText('Download Android app')).toBeNull();
  const versions=await screen.findByRole('checkbox',{name:'Include artist previews, demos, unreleased songs, leaks, remixes and mashups'});
  expect((versions as HTMLInputElement).checked).toBe(false);
  fireEvent.click(versions);
  expect(onSettings).toHaveBeenCalledWith({include_unofficial:true});
});

it('lets a linked sync-code viewer set or change a password from the profile modal',async()=>{
  const profile=linkedViewer();
  profile.hasPassword=false;
  hubRequest.mockImplementation(async (route:string,body)=>{
    if(route==='info')return {...profile};
    if(route==='password'){profile.hasPassword=true;return {ok:true};}
    if(route==='profile')return {name:profile.account,avatar:null};
    return {};
  });
  render(<SyncedSettings/>);
  fireEvent.click(await screen.findByRole('button',{name:'Open profile for Android library'}));
  const modal=within(await screen.findByRole('dialog',{name:'Account settings'}));
  expect(modal.getByText('Set password')).toBeTruthy();
  fireEvent.click(modal.getByText('Set password'));
  fireEvent.change(modal.getByLabelText('New password'),{target:{value:'new-owner-pass'}});
  fireEvent.change(modal.getByLabelText('Confirm password'),{target:{value:'new-owner-pass'}});
  fireEvent.click(modal.getByRole('button',{name:'Save password'}));
  await modal.findByText('Password saved.');
  expect(hubRequest).toHaveBeenCalledWith('password',{password:'new-owner-pass'});
});

it('requires the active phone code and matching passwords to claim an Android library in Settings',async()=>{
  linkedViewer(true);
  render(<SyncedSettings/>);
  fireEvent.click(await screen.findByRole('button',{name:'Open profile for Android library'}));
  const modal=within(await screen.findByRole('dialog',{name:'Account settings'}));
  expect(modal.queryByText('Claim this library')).toBeNull();
  fireEvent.click(modal.getByRole('button',{name:'Done'}));
  const editor=within(screen.getByRole('region',{name:'Profile'}));
  fireEvent.click(editor.getByText('Claim this library'));
  fireEvent.change(editor.getByLabelText('Android sync code'),{target:{value:' phone-code '}});
  fireEvent.change(editor.getByLabelText('Password for sync code'),{target:{value:'test-owner-pass'}});
  fireEvent.change(editor.getByLabelText('Confirm password'),{target:{value:'does not match'}});
  fireEvent.click(editor.getByRole('button',{name:'Set password'}));
  expect(editor.getByRole('alert').textContent).toContain('don’t match');
  expect(hubRequest).not.toHaveBeenCalledWith('profile',expect.anything());
  fireEvent.change(editor.getByLabelText('Confirm password'),{target:{value:'test-owner-pass'}});
  fireEvent.click(editor.getByRole('button',{name:'Set password'}));
  await editor.findByLabelText('Add email (optional)');
  expect(hubRequest).toHaveBeenCalledWith('profile',{action:'claim',password:'test-owner-pass',code:'phone-code'});
});

// ANDROID-SYNC-CODE-001: the Android APK Settings shows a clear Accept sync code section that sends the
// entered code and server address to the server's pair/connect bridge.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { hubRequest } = vi.hoisted(() => ({ hubRequest: vi.fn() }));
vi.mock('./engine/downloads', async (orig) => ({ ...(await orig<typeof import('./engine/downloads')>()), hubRequest }));
vi.mock('./DockerAdmin', () => ({ AdminUnlock: () => null }));

import { HubSettings, useHubSync } from './HubSettings';
import { SoundPreset } from './SoundPreset';
import { BUILT_IN_ALGORITHM, createFrom } from './engine/algorithms';
import type { Settings } from './api';
import { SettingsNav } from './SettingsNav';
import { forgetPhoneProfile, phoneProfile, receiveProfile } from './engine/phone-profile';
import { api } from './api';

afterEach(() => { cleanup(); vi.useRealTimers(); hubRequest.mockReset(); vi.restoreAllMocks(); delete (window as { AirwaveNative?: unknown }).AirwaveNative; });

it.each(['Android','Windows'])('refreshes the linked %s default after a rename and clears it on account changes',async platform=>{
  (window as {AirwaveNative?: unknown}).AirwaveNative=platform==='Android'?{hubAvailable:()=>true}:{desktopHub:true};
  let link={connected:true,library:'bob-library'};
  receiveProfile(link.library,{name:'bob',avatar:null});
  hubRequest.mockImplementation(async action=>action==='info'?link:{});
  vi.spyOn(api,'hubSync').mockResolvedValue({rev:1,changed:false,conflicts:[]});
  const settings={algorithms:[createFrom(BUILT_IN_ALGORITHM,'Drive','drive')]} as Settings;
  function Discover(){
    useHubSync(async()=>{},[],()=>false);
    return <SoundPreset settings={settings} onSaved={vi.fn()} manage={vi.fn()}/>;
  }
  try {
    const first=render(<Discover/>);
    const option=await screen.findByRole('option',{name:"bob's default"});
    expect(option.getAttribute('value')).toBe(BUILT_IN_ALGORITHM.id);
    expect(screen.getByRole('option',{name:'Drive'})).toBeTruthy();
    vi.mocked(api.hubSync).mockImplementationOnce(async()=>{
      receiveProfile(link.library,{name:'Bobby',avatar:null});
      return {rev:1,changed:false,conflicts:[]};
    });
    act(()=>{window.dispatchEvent(new Event('online'))});
    await screen.findByRole('option',{name:"Bobby's default"});
    expect(screen.getByRole('option',{name:'Drive'})).toBeTruthy();
    first.unmount();
    link={connected:true,library:'another-library'};
    const other=render(<Discover/>);
    await screen.findByRole('option',{name:'jPlay default'});
    expect(screen.queryByText("Bobby's default")).toBeNull();
    other.unmount();
    link={connected:false,library:''};
    render(<Discover/>);
    await screen.findByRole('option',{name:'jPlay default'});
    expect(BUILT_IN_ALGORITHM.name).toBe('jPlay default');
  } finally {forgetPhoneProfile()}
});

it('Android Settings offers Accept sync code and submits the code with the server address', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { hubAvailable: () => true, downloads: () => undefined };
  hubRequest.mockResolvedValue({ connected: false });
  render(<HubSettings />);
  expect(screen.getByRole('heading', { name: 'Accept sync code' })).toBeTruthy();
  const addr = screen.getByLabelText('Server address') as HTMLInputElement;
  expect(addr.value).toBe('https://jplay.jymedia.cc');
  const input = screen.getByLabelText('Sync code') as HTMLInputElement;
  fireEvent.click(screen.getByRole('button', {name: 'Link this phone'}));
  expect(document.activeElement).toBe(input);
  expect(screen.getByText(/Private libraries also upload/).textContent).toContain('mobile data');
  fireEvent.change(input, { target: { value: 'abc123code' } });
  fireEvent.click(screen.getByRole('button', { name: 'Accept sync code' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('connect', { url: 'https://jplay.jymedia.cc', code: 'abc123code' }));
});

it('Android Generate sync code creates a private library and shows the persistent code for Docker', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { hubAvailable: () => true, downloads: () => undefined };
  hubRequest.mockImplementation(async (action: string) => {
    if (action === 'connect') return { connected: true };
    if (action === 'info') return { connected: true, url: 'https://jplay.jymedia.cc' };
    if (action === 'show') return { code: 'persistent-sync-code-123' };
    return {};
  });
  render(<HubSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Generate sync code' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('connect', { url: 'https://jplay.jymedia.cc', code: 'new-private-library' }));
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('show', {}));
  const code = await screen.findByLabelText('Persistent sync code') as HTMLInputElement;
  expect(code.value).toBe('persistent-sync-code-123');
});

it('syncs the Android queue immediately on pairing and offers cache playback for personal libraries', async () => {
  (window as { AirwaveNative?: unknown }).AirwaveNative = { hubAvailable: () => true, downloads: () => undefined };
  let connected = false;
  hubRequest.mockImplementation(async (action: string) => {
    if (action === 'connect') connected = true;
    if (action === 'work') return {personal:true,enabled:true};
    return { connected, url:'https://jplay.jymedia.cc', preload:true };
  });
  const sync = vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:1,changed:true});
  const refresh = vi.fn().mockResolvedValue(undefined);
  function Settings() {
    useHubSync(refresh, [], () => false);
    return <HubSettings/>;
  }
  render(<Settings/>);
  fireEvent.change(await screen.findByLabelText('Sync code'),{target:{value:' a-one-time-code '}});
  fireEvent.click(screen.getByRole('button',{name:'Accept sync code'}));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(sync).toHaveBeenCalled();
  expect(hubRequest).toHaveBeenCalledWith('connect',{url:'https://jplay.jymedia.cc',code:'a-one-time-code'});
  expect((screen.getByRole('checkbox',{name:/Preload upcoming music/}) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/Android streams ready songs/).textContent).toContain('Imports and saved files are excluded.');
  const devices = screen.getByText('Manage linked devices').closest('details')!;
  expect(devices.open).toBe(false);
  fireEvent.click(within(devices).getByText('Manage linked devices'));
  expect(devices.open).toBe(true);
  expect(within(devices).getByRole('button',{name:'Show sync code'})).toBeTruthy();
  expect(within(devices).getByRole('button',{name:'Disconnect server'})).toBeTruthy();
  expect(screen.queryByRole('checkbox',{name:/Save playlist and album folders/})).toBeNull();
});

it('syncs every 15 seconds on active Android, reports the actual song and stops both when disabled',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={hubAvailable:()=>true, downloads:()=>undefined};
  hubRequest.mockResolvedValue({connected:true,library:'timer-phone',work:{enabled:false}});
  const sync=vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:1,changed:false});
  function Linked(){
    useHubSync(async()=>{},[],()=>false,undefined,{title:'Example',artist:'Listener',playing:true});
    return <HubSettings/>;
  }
  vi.useFakeTimers();
  await act(async()=>{render(<Linked/>)});
  const tick=(n:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(n)});
  expect(sync).toHaveBeenCalledTimes(1);
  await tick(14999);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(hubRequest).toHaveBeenCalledWith('presence',expect.objectContaining({state:'playing',title:'Example'}));
  await tick(1);
  expect(sync).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByLabelText(/Automatically sync this library/));
  expect(localStorage.getItem('jplay.auto-sync.timer-phone')).toBe('off');
  expect(hubRequest).toHaveBeenCalledWith('presence',expect.objectContaining({state:'idle'}));
  hubRequest.mockClear();
  window.dispatchEvent(new Event('jplay-settings-saved'));
  await tick(120000);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(hubRequest.mock.calls.some(([action])=>action==='presence')).toBe(false);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Sync now'}))});
  expect(sync).toHaveBeenCalledTimes(3);
  await act(async()=>{fireEvent.click(screen.getByLabelText(/Automatically sync this library/))});
  expect(sync).toHaveBeenCalledTimes(4);
});

it.each([true,false])('registers a linked browser before library exchange, automatic=%s',async enabled=>{
  (window as {AirwaveNative?:unknown}).AirwaveNative={docker:true,account:true,downloads:()=>undefined};
  const library='legacy-viewer-'+enabled;
  localStorage.setItem('jplay.auto-sync.'+library,enabled?'on':'off');
  hubRequest.mockImplementation(async action=>action==='info'
    ? {connected:true,web:true,account:'Linked',viewer:true,library} : {});
  const sync=vi.spyOn(api,'hubSync').mockRejectedValue(Error('Interrupted sync'));
  function Linked(){useHubSync(async()=>{},[],()=>false);return null}
  render(<Linked/>);
  await waitFor(()=>expect(hubRequest).toHaveBeenCalledWith('queue-work',{library,automatic:enabled,preload:enabled}));
  expect(sync).toHaveBeenCalledTimes(enabled?1:0);
  localStorage.removeItem('jplay.auto-sync.'+library);
});

it('reports a successful exchange even when refreshing the library view fails',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={hubAvailable:()=>true,downloads:()=>undefined};
  hubRequest.mockResolvedValue({connected:true,library:'refresh-test',work:{enabled:false}});
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:2,changed:true});
  function Linked(){
    useHubSync(async()=>{throw Error('view unavailable')},[],()=>false);
    return <HubSettings/>;
  }
  render(<Linked/>);
  await screen.findByText('Sync complete. Retrying the library refresh automatically.');
  expect(screen.queryByText(/Sync unavailable/)).toBeNull();
});

it('keeps the minute sync running during long discovery without resolving a queue conflict automatically',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={hubAvailable:()=>true, downloads:()=>undefined};
  hubRequest.mockResolvedValue({connected:true,library:'long-discovery',work:{enabled:false}});
  const sync=vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:['queue'],rev:1,changed:false});
  const refresh=vi.fn(async()=>{});
  function Linked({busy}:{busy:boolean}){
    useHubSync(refresh,[],()=>busy);
    return <HubSettings/>;
  }
  vi.useFakeTimers();
  const pane=render(<Linked busy/>);
  const tick=(n:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(n)});
  await tick(0);
  expect(sync).toHaveBeenCalledTimes(1);
  await tick(120000);
  expect(sync.mock.calls).toEqual([[undefined],[undefined],[undefined]]);
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:'Keep server copy'})).toBeTruthy();
  pane.rerender(<Linked busy={false}/>);
  await tick(0);
  expect(sync).toHaveBeenCalledTimes(4);
});

it('displays the paired profile on Android, reuses the thumbnail and clears it on replacement',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={hubAvailable:()=>true, downloads:()=>undefined};
  hubRequest.mockResolvedValue({connected:true,library:'pair',work:{enabled:false}});
  const avatar='photo-'+'a'.repeat(43);
  const png='iVBORw0KGgoAAA==';
  receiveProfile('pair',{name:'Before',avatar,png});
  receiveProfile('pair',{name:'Linked profile',avatar});
  expect(phoneProfile('other')).toBeUndefined();
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:1,changed:false});
  function Linked(){
    useHubSync(async()=>{},[],()=>false);
    return <HubSettings preloadLabel="1 song preloaded"/>;
  }
  render(<Linked/>);
  const icon=await screen.findByRole('button',{name:'Open profile for Linked profile'});
  expect(within(icon).getByText('1 song preloaded').getAttribute('aria-live')).toBe('polite');
  expect(icon.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,'+png);
  receiveProfile('pair',{name:'Updated',avatar:'wave'});
  expect(phoneProfile('pair')?.png).toBeUndefined();
  forgetPhoneProfile();
  expect(phoneProfile('pair')).toBeUndefined();
});

it('opens the Android profile from its name, reads a missing profile, saves the icon and jumps to sync settings',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={hubAvailable:()=>true, downloads:()=>undefined};
  hubRequest.mockImplementation(async(action:string,body)=>{
    if(action==='info')return {connected:true,library:'edit-phone',work:{personal:true,enabled:true}};
    if(action==='profile')return {name:'Linked listener',avatar:body.avatar??null};
    return {};
  });
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:1,changed:false});
  function Linked(){
    useHubSync(async()=>{},[],()=>false);
    return <HubSettings preloadLabel="8 songs preloaded"/>;
  }
  render(<Linked/>);
  await waitFor(()=>expect(api.hubSync).toHaveBeenCalled());
  fireEvent.click(screen.getByText('Linked library'));
  const dialog=await screen.findByRole('dialog',{name:'Account settings'});
  expect(within(dialog).getByText('8 songs preloaded')).toBeTruthy();
  expect((await screen.findByLabelText('Display name') as HTMLInputElement).value).toBe('Linked listener');
  expect(hubRequest).toHaveBeenCalledWith('profile',{action:'read'});
  expect(screen.queryByLabelText('Add email (optional)')).toBeNull();
  expect(screen.queryByText('Sign in as owner')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Headphones'}));
  await screen.findByText('Profile icon saved.');
  expect(hubRequest).toHaveBeenCalledWith('profile',{action:'avatar',avatar:'headphones'});
  expect(phoneProfile('edit-phone')?.avatar).toBe('headphones');
  fireEvent.click(screen.getByRole('button',{name:'Sync and devices'}));
  expect(document.activeElement?.id).toBe('acct-sync');
  expect(screen.queryByRole('dialog')).toBeNull();
  forgetPhoneProfile();
});

it('keeps Windows pairing under Profile and updates the count without opening a phone editor',async()=>{
  (window as { AirwaveNative?: unknown }).AirwaveNative={desktopHub:true};
  hubRequest.mockResolvedValue({connected:true,account:'Desktop listener',library:'desktop',web:true});
  vi.spyOn(api,'hubSync').mockResolvedValue({conflicts:[],rev:1,changed:false});
  function Linked({label}:{label:string}){
    useHubSync(async()=>{},[],()=>false);
    return <div className="settings"><SettingsNav/><HubSettings preloadLabel={label}/></div>;
  }
  const {rerender}=render(<Linked label="1 song preloaded"/>);
  const panel=within(screen.getByRole('region',{name:'Profile'}));
  await panel.findByText('Desktop listener');
  expect(panel.getByText('Synced with Android')).toBeTruthy();
  expect(panel.getByText('1 song preloaded')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:'Go to Profile'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(<Linked label="12 songs preloaded"/>);
  expect(panel.getByText('12 songs preloaded').getAttribute('aria-live')).toBe('polite');
  expect(panel.queryByText('1 song preloaded')).toBeNull();
  expect(panel.getByRole('button',{name:'Sync now'})).toBeTruthy();
  expect(hubRequest.mock.calls.some(([action])=>action==='profile')).toBe(false);
});

it('requires library permission, then copies to a private phone library with preload and auto-sync off',async()=>{
  (window as {AirwaveNative?:unknown}).AirwaveNative={hubAvailable:()=>true};
  const library='copy-disabled-auto';
  localStorage.setItem('jplay.auto-sync.'+library,'off');
  let allowSaved=false;
  const pairs=[['track1','https://music.youtube.com/watch?v=abcdefghijk']];
  hubRequest.mockImplementation(async(action:string)=>{
    if(action==='info')return {library,connected:true,preload:false,folders:false};
    if(action==='work')return {personal:true,allowSaved,savedCopy:true,enabled:false};
    if(action==='saved-matches')return {sources:pairs};
    if(action==='copy-saved')return {saved:['track1'],missing:[],full:false};
    return {};
  });
  vi.spyOn(api,'saved').mockResolvedValue({items:[{track:{key:'track1'}}]} as never);
  const sync=vi.spyOn(api,'hubSync');
  function Phone(){
    useHubSync(async()=>{},[],()=>false);
    return <HubSettings/>;
  }
  render(<Phone/>);
  fireEvent.click(await screen.findByText('Saved music and folders'));
  await screen.findByText(/Saving is off for this library/);
  expect(screen.queryByRole('button',{name:'Copy saved music to jPlay'})).toBeNull();
  allowSaved=true;
  fireEvent.click(screen.getByRole('button',{name:'Check saving permission'}));
  fireEvent.click(await screen.findByRole('button',{name:'Copy saved music to jPlay'}));
  await screen.findByText('1 of 1 saved on jPlay.');
  expect(hubRequest).toHaveBeenCalledWith('copy-saved',{library,pairs});
  expect(sync).not.toHaveBeenCalled();
  localStorage.removeItem('jplay.auto-sync.'+library);
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DockerYouTubeAccount, DockerYouTubeAdmin } from './DockerYouTube';
import { YouTubeSignIn } from './YouTubeSignIn';

const { hubRequest } = vi.hoisted(() => ({hubRequest:vi.fn()}));
vi.mock('./engine/downloads', () => ({hubRequest}));

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AirwaveNative', {docker:true});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  hubRequest.mockReset();
});

async function openCredentials() {
  render(<DockerYouTubeAdmin/>);
  expect(hubRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('YouTube sign-in'));
  await screen.findByRole('status');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube'});
}

async function openManualSetup() {
  await openCredentials();
  fireEvent.click(screen.getByText(/Advanced · Manual credentials/));
  await screen.findByRole('button',{name:'Save credentials'});
}

const catalogView = (over: Record<string, unknown> = {}) => ({
  rev: 1, accounts: [], activeId: null, autoSwitch: true, spread: false, oauth: true, publicCatalog: false, ...over,
});

const pair = [
  { id:'first', label:'Primary', connected:true, connectionId:'first-marker' },
  { id:'second', label:'Secondary', connected:true, connectionId:'second-marker' },
];

it.each(['metadata','removed','replaced','repeated'])('resolves a stale admin selection: %s', async scenario => {
  let current = catalogView({ accounts:pair, activeId:'first' });
  const writes: unknown[] = [];
  hubRequest.mockImplementation(async (_, p) => {
    if (p.action === 'youtube') return {oauth:true};
    if (p.operation === 'list') return current;
    writes.push([p.accountId,p.rev]);
    if (writes.length === 1 || scenario === 'repeated') {
      const accounts = scenario === 'removed' ? pair.slice(0,1) : scenario === 'replaced'
        ? [pair[0],{...pair[1],connectionId:'other'}] : pair;
      current = catalogView({rev:1+writes.length, accounts, activeId:'first', spread:true});
      throw Object.assign(Error('YouTube accounts changed on another device.'), { accountConflict:true });
    }
    return catalogView({rev:3, accounts:pair, activeId:p.accountId, spread:true});
  });
  await openCredentials();
  const select = await screen.findByRole('button',{name:'Use this account'});
  await act(async () => fireEvent.click(select));
  expect((screen.getByRole('switch',{name:/Split searches/}) as HTMLInputElement).checked).toBe(true);
  if (scenario === 'metadata') {
    expect(screen.getByText('Secondary').closest('article')?.dataset.active).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  } else expect(screen.getByRole('alert').textContent).toMatch(/removed|changed|review/i);
  expect(writes).toEqual(['removed','replaced'].includes(scenario) ? [['second',1]] : [['second',1],['second',2]]);
});

it('waits for a different connection marker before closing a Google reconnect popup', async () => {
  const popup={opener:window,closed:false,document:{title:'',body:{textContent:''}},location:{replace:vi.fn()},close:vi.fn()};
  vi.spyOn(window,'open').mockReturnValue(popup as unknown as Window);
  let account = pair[0]!;
  hubRequest.mockImplementation(async (_,p) => p.action === 'youtube' ? {oauth:true} : p.action === 'youtube-signin'
    ? {url:'https://accounts.google.com/o/oauth2/v2/auth?state=fixture',connected:true,connectionId:'first-marker'}
    : catalogView({accounts:[account],activeId:'first'}));
  await openCredentials();
  await act(async () => fireEvent.click(await screen.findByRole('button',{name:'Reconnect Google'})));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(popup.close).not.toHaveBeenCalled();
  account={...account,connectionId:'new-marker'};
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(popup.close).toHaveBeenCalledOnce();
});

it('uses masked write-only fields, accepts keys independently and never sends empty fields on save', async () => {
  let key = false;
  hubRequest.mockImplementation(async (route: string, body: Record<string, unknown>) => {
    if (route === 'admin' && body?.action === 'youtube') {
      if (body.apiKey !== undefined) key = !!body.apiKey;
      return {key,oauth:true,clientSecret:'ignored-response-value'};
    }
    if (route === 'admin' && body?.action === 'youtube-accounts') return catalogView({oauth:true});
    return {};
  });
  await openManualSetup();
  expect(screen.getByText(location.origin + '/hub/youtube/return')).toBeTruthy();
  const inputs = ['API key','Client ID','Client secret'].map(name => screen.getByLabelText(name) as HTMLInputElement);
  expect(inputs.every(input => input.type === 'password' && input.value === '')).toBe(true);
  expect(document.body.innerHTML).not.toContain('ignored-response-value');
  fireEvent.change(inputs[0]!,{target:{value:' example-key '}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  await screen.findByText(/API key saved/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:'example-key'});
  expect(inputs[0]?.value).toBe('');
  fireEvent.change(inputs[1]!,{target:{value:'example-id'}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  expect(screen.getByRole('alert').textContent).toContain('Enter both');
  expect(hubRequest).toHaveBeenCalledTimes(3);
  fireEvent.change(inputs[2]!,{target:{value:'example-secret'}});
  vi.stubGlobal('confirm',vi.fn().mockReturnValueOnce(false).mockReturnValue(true));
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  expect(hubRequest).toHaveBeenCalledTimes(3);
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Save credentials'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',clientId:'example-id',clientSecret:'example-secret'});
  expect(inputs.every(input => input.value === '')).toBe(true);
});

it('requires confirmation for clearing credentials and keeps the other integration intact', async () => {
  hubRequest.mockImplementation(async (route: string, body: Record<string, unknown>) =>
    route === 'admin' && body?.action === 'youtube-accounts' ? catalogView() : {key:true,oauth:true});
  await openManualSetup();
  vi.stubGlobal('confirm',vi.fn().mockReturnValueOnce(false).mockReturnValue(true));
  fireEvent.click(screen.getByRole('button',{name:'Remove API key'}));
  expect(hubRequest).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Remove API key'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:''});
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Remove OAuth client'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',clientId:'',clientSecret:''});
});

it('keeps connection actions hidden if OAuth is unavailable, and makes no request outside secure Docker', async () => {
  hubRequest.mockResolvedValue({enabled:false,connected:false});
  await act(async () => { render(<DockerYouTubeAccount/>) });
  expect(screen.queryByRole('button')).toBeNull();
  expect(hubRequest).toHaveBeenCalledWith('youtube',{action:'status'});
  cleanup();
  hubRequest.mockClear();
  vi.stubGlobal('AirwaveNative',{});
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  expect(screen.queryByText('YouTube sign-in')).toBeNull();
  cleanup();
  vi.stubGlobal('AirwaveNative',{docker:true});
  vi.stubGlobal('isSecureContext',false);
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  expect(hubRequest).not.toHaveBeenCalled();
});

it('uses same-tab Google consent when popups are blocked and never echoes the response or authorization URL on failure', async () => {
  vi.spyOn(window,'open').mockReturnValue(null);
  const assign = vi.spyOn(window.location,'assign').mockImplementation(() => {});
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=example';
  hubRequest.mockResolvedValueOnce({enabled:true,connected:false})
    .mockResolvedValueOnce({url:'https://accounts.google.com.invalid/o/oauth2/v2/auth?state=example'})
    .mockResolvedValueOnce({url});
  render(<DockerYouTubeAccount/>);
  const button = await screen.findByRole('button',{name:'Sign in with Google'});
  fireEvent.click(button);
  await screen.findByRole('alert');
  expect(assign).not.toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain('state=example');
  await act(async () => { fireEvent.click(button) });
  expect(assign).toHaveBeenCalledWith(url);
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'connect'});
});

it('routes the actual Docker Settings button to account OAuth, opens before the request and confirms through Docker',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true,account:true});
  const popup={opener:window,closed:false,document:{title:'',body:{textContent:''}},location:{replace:vi.fn()},close:vi.fn()};
  const open=vi.spyOn(window,'open').mockReturnValue(popup as unknown as Window);
  const url='https://accounts.google.com/o/oauth2/v2/auth?state=fixture';
  hubRequest.mockResolvedValueOnce({viewer:false}).mockResolvedValueOnce({enabled:true,connected:false})
    .mockImplementationOnce(async()=>{
      expect(open).toHaveBeenCalledOnce();
      expect(popup.opener).toBeNull();
      return {url};
    }).mockResolvedValueOnce({enabled:true,connected:true});
  const preference=vi.fn();
  render(<YouTubeSignIn onPreferExplicit={preference}/>);
  const connect=await screen.findByRole('button',{name:'Sign in with Google'});
  expect(screen.queryByText(/exported cookies/)).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(preference).toHaveBeenCalledWith(true);
  fireEvent.click(connect);
  await screen.findByText(/Finish signing in/);
  expect(popup.location.replace).toHaveBeenCalledWith(url);
  expect(document.body.innerHTML).not.toContain('state=fixture');
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'connect'});
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  await screen.findByRole('button',{name:'Disconnect YouTube'});
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'status'});
  expect(popup.close).toHaveBeenCalledOnce();
});

it('explains missing Docker access and setup without exposing native sign-in or cookie controls',async()=>{
  hubRequest.mockResolvedValueOnce({youtubePublic:false});
  const form=render(<YouTubeSignIn/>);
  await screen.findByText(/Sign in to a jPlay account/);
  expect(hubRequest).toHaveBeenCalledWith('info');
  vi.stubGlobal('AirwaveNative',{docker:true,account:true});
  hubRequest.mockResolvedValueOnce({viewer:true}).mockResolvedValueOnce({enabled:true,connected:false});
  form.rerender(<YouTubeSignIn/>);
  await screen.findByRole('button',{name:'Sign in with Google'});
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'status'});
  form.unmount();
  hubRequest.mockResolvedValueOnce({viewer:false}).mockResolvedValueOnce({enabled:false,connected:false});
  render(<YouTubeSignIn/>);
  await screen.findByText(/add an OAuth client/);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('lets an admin enable public discovery and disable it later without resending the key', async()=>{
  hubRequest.mockResolvedValueOnce({key:false,oauth:false,publicCatalog:false});
  await openManualSetup();
  const toggle=screen.getByRole('checkbox',{name:/public YouTube searches for everyone/});
  const save=screen.getByRole('button',{name:'Save credentials'});
  fireEvent.click(toggle);
  fireEvent.click(save);
  expect(screen.getByRole('alert').textContent).toContain('Sign in with Google first');
  expect(hubRequest).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('API key'),{target:{value:'test-public-fixture'}});
  hubRequest.mockResolvedValueOnce({key:true,oauth:false,publicCatalog:true});
  fireEvent.click(save);
  await screen.findByText(/Public YouTube search is on/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:'test-public-fixture',publicCatalog:true});
  expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
  hubRequest.mockResolvedValueOnce({key:true,oauth:false,publicCatalog:false});
  fireEvent.click(toggle);
  fireEvent.click(save);
  await screen.findByText(/Public YouTube search is off/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',publicCatalog:false});
});

it('imports only Google web client fields, opens the server picker synchronously and manages the new account', async () => {
  const popup={opener:window,closed:false,document:{title:'',body:{textContent:''}},location:{replace:vi.fn()},close:vi.fn()};
  const open=vi.spyOn(window,'open').mockReturnValue(popup as unknown as Window);
  const url='https://accounts.google.com/o/oauth2/v2/auth?state=fixture';
  let oauth = false;
  let accounts: Array<{id:string;label:string;email?:string;connected:boolean}> = [];
  const view = () => catalogView({oauth,accounts,activeId:null,publicCatalog:accounts.some(a=>a.connected)});
  hubRequest.mockImplementation(async (route: string, body: Record<string, unknown>) => {
    if (route === 'admin' && body?.action === 'youtube') {
      if (body.clientId) oauth = true;
      return {key:false,oauth,publicCatalog:accounts.some(a=>a.connected)};
    }
    if (route === 'admin' && body?.action === 'youtube-accounts') {
      if (body.operation === 'add') {
        const account = {id:'acct-1',label:String(body.label||'Primary'),connected:false};
        accounts.push(account);
        return {...view(), added:{id:account.id}};
      }
      if (body.operation === 'remove') {
        accounts = accounts.filter(a => a.id !== body.accountId);
        return view();
      }
      if (body.operation === 'rename') {
        accounts = accounts.map(a => a.id === body.accountId ? { ...a, label: String(body.label), email: body.email ? String(body.email) : undefined } : a);
        return view();
      }
      return view();
    }
    if (route === 'admin' && body?.action === 'youtube-signin') {
      expect(open).toHaveBeenCalledOnce();
      expect(popup.opener).toBeNull();
      return {url};
    }
    return {};
  });
  await openCredentials();
  const input=screen.getByLabelText('Import Google client JSON');
  const select=(redirect:string)=>fireEvent.change(input,{target:{files:[new File([JSON.stringify({web:{
    client_id:'fixture.apps.googleusercontent.com',client_secret:'fixture-secret',redirect_uris:[redirect],
    token_uri:'https://example.invalid'
  }})],'web.json',{type:'application/json'})]}});
  select('https://example.invalid/callback');
  await screen.findByText(/Add the redirect URI/);
  expect(hubRequest).toHaveBeenCalledTimes(1);
  select(location.origin+'/hub/youtube/return');
  const label=await screen.findByLabelText('New account label');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube',clientId:'fixture.apps.googleusercontent.com',clientSecret:'fixture-secret'});
  expect(document.body.innerHTML).not.toContain('fixture-secret');
  fireEvent.change(label,{target:{value:'Primary'}});
  fireEvent.click(screen.getByRole('button',{name:'Add account & sign in'}));
  await screen.findByText(/Finish signing in/);
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube-accounts',operation:'add',rev:1,label:'Primary'});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube-signin',operation:'connect',accountId:'acct-1'});
  expect(popup.location.replace).toHaveBeenCalledWith(url);
  accounts[0]!.connected = true;
  accounts[0]!.email = 'owner@example.com';
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  await screen.findByText(/Public YouTube search is on/);
  expect(screen.getByText('owner@example.com')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Edit label'}));
  fireEvent.change(screen.getByLabelText('Label'),{target:{value:'Main'}});
  fireEvent.click(screen.getByRole('button',{name:'Save label'}));
  await screen.findByText('Main');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube-accounts',operation:'rename',rev:1,accountId:'acct-1',label:'Main',email:'owner@example.com'});
  expect(popup.close).toHaveBeenCalledOnce();
  vi.stubGlobal('confirm',vi.fn(()=>true));
  fireEvent.click(screen.getByRole('button',{name:'Remove'}));
  await screen.findByText(/Public YouTube search is off/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube-accounts',operation:'remove',rev:1,accountId:'acct-1'});
});

it.each(['guest','viewer','owner'])('shows shared public YouTube discovery to a %s without personal sign-in',async role=>{
  vi.stubGlobal('AirwaveNative',{docker:true,account:role!=='guest'});
  hubRequest.mockResolvedValueOnce({viewer:role==='viewer',youtubePublic:true});
  if(role!=='guest')hubRequest.mockResolvedValueOnce({enabled:false,connected:false});
  await act(async()=>{render(<YouTubeSignIn/>)});
  expect(screen.getByText(/Public YouTube search is available without signing in/)).toBeTruthy();
  expect(screen.queryByText(/Sign in to a jPlay account|add an OAuth client|Sign in as the library owner/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(hubRequest.mock.calls.map(c=>c[0])).toEqual(role!=='guest'?['info','youtube']:['info']);
});

it('disconnects the current account and restores its connect action', async () => {
  hubRequest.mockResolvedValueOnce({enabled:true,connected:true}).mockResolvedValueOnce({enabled:true,connected:false});
  render(<DockerYouTubeAccount/>);
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect YouTube'}));
  await screen.findByRole('button',{name:'Sign in with Google'});
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'disconnect'});
});

it('updates an open profile after saving OAuth credentials and never redisplays them on reopen',async()=>{
  let configured=false;
  hubRequest.mockImplementation(async (route,body)=>{
    if(route==='admin'){
      if(body.clientId && body.clientSecret)configured=true;
      return {key:false,oauth:configured};
    }
    return {enabled:configured,connected:false};
  });
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  const open=screen.getByText('YouTube sign-in');
  fireEvent.click(open);
  await screen.findByRole('status');
  expect(screen.queryByRole('button',{name:'Sign in with Google'})).toBeNull();
  fireEvent.click(screen.getByText(/Advanced · Manual credentials/));
  await screen.findByRole('button',{name:'Save credentials'});
  fireEvent.change(screen.getByLabelText('Client ID'),{target:{value:'fixture.apps.googleusercontent.com'}});
  fireEvent.change(screen.getByLabelText('Client secret'),{target:{value:'fixture-only'}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Add account & sign in'})).toBeTruthy());
  fireEvent.click(open);
  await waitFor(()=>expect(screen.queryByLabelText('Client secret')).toBeNull());
  fireEvent.click(open);
  await screen.findByText(/OAuth client saved/);
  expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
  expect(document.body.innerHTML).not.toContain('fixture-only');
});

it('lets an admin split public searches across signed-in accounts', async () => {
  let snap = catalogView({
    rev: 4,
    activeId: 'acct-1',
    publicCatalog: true,
    accounts: [
      { id: 'acct-1', label: 'First Google', connected: true, health: { docker: { state: 'working' } } },
      { id: 'acct-2', label: 'Second Google', connected: true, health: { docker: { state: 'working' } } },
    ],
  });
  hubRequest.mockImplementation(async (route: string, body: Record<string, unknown>) => {
    if (route === 'admin' && body?.action === 'youtube') return { key: false, oauth: true, publicCatalog: true };
    if (route === 'admin' && body?.action === 'youtube-accounts') {
      if (body.operation === 'spread') snap = { ...snap, rev: snap.rev + 1, spread: !!body.enabled };
      return snap;
    }
    return {};
  });
  await openCredentials();
  expect(await screen.findByText('2 of 2 signed in')).toBeTruthy();
  const split = screen.getByRole('switch', { name: 'Split searches across accounts' }) as HTMLInputElement;
  expect(split.checked).toBe(false);
  expect(screen.queryByText('In rotation')).toBeNull();
  fireEvent.click(split);
  await waitFor(() => expect(hubRequest).toHaveBeenCalledWith('admin', { action: 'youtube-accounts', operation: 'spread', rev: 4, enabled: true }));
  expect(await screen.findByText(/searches split across 2 accounts/)).toBeTruthy();
  expect(screen.getAllByText('In rotation')).toHaveLength(2);
  fireEvent.click(split);
  await waitFor(() => expect(hubRequest).toHaveBeenLastCalledWith('admin', { action: 'youtube-accounts', operation: 'spread', rev: 5, enabled: false }));
  expect(await screen.findByText('2 of 2 signed in')).toBeTruthy();
  expect(screen.queryByText(/searches split across/)).toBeNull();
});

it('distinguishes a zero-request sign-in from the exhausted server search budget',async () => {
  hubRequest.mockImplementation(async (_,p) => {
    if (p.action === 'youtube') return {oauth:true,publicCatalog:true};
    return catalogView({activeId:'first', publicCatalog:true, searchBudget:{used:90,limit:90},
      lastAutoSwitch:{from:'second',to:'first',reason:'unused'},
      accounts:pair.map((a,i)=>({...a,diagnostics:{requestsToday:i?11:0,inFlight:0}}))});
  });
  await openManualSetup();
  expect(await screen.findByText('90 of 90 server searches used today')).toBeTruthy();
  expect(screen.getByText(/All accounts share this limit/)).toBeTruthy();
  expect(screen.getByText(/Secondary → Primary \(Zero requests today\)/)).toBeTruthy();
  expect(screen.getByText(/Reconnecting resets that counter/)).toBeTruthy();
});

it('shows public search activity, counts down the shared limit, and checks only the requested account without resetting a draft', async () => {
  vi.useFakeTimers({ toFake:['Date','setInterval','clearInterval'] });
  const now = Date.now();
  let calls = 0;
  hubRequest.mockImplementation(async (_,p) => {
    if (p.action === 'youtube') return {oauth:true, publicCatalog:true};
    if (p.operation !== 'list') calls++;
    return catalogView({rev:4 + calls, publicCatalog:true, activeId:'first', quotaUntil:now + 3000,
      accounts:[pair[0], {...pair[1], diagnostics:{lastSuccess:now - 2000, lastFailure:now - 1000,
        reason:'rate-limited', requestsToday:7 + calls, inFlight:calls ? 0 : 1}}]});
  });
  await openManualSetup();
  const row = within(screen.getByText('Secondary').closest('article')!);
  const other = within(screen.getByText('Primary').closest('article')!);
  expect(row.getByText(/Handling public searches/i).parentElement?.textContent).toContain('Yes');
  expect(other.getByText(/Handling public searches/i).parentElement?.textContent).toContain('Unavailable');
  expect(row.getByText('Requests today').parentElement?.textContent).toContain('7');
  expect(row.getByText('Last failure').parentElement?.textContent).toMatch(/rate limit/i);
  expect(row.getByText('Last success').parentElement?.querySelector('time')?.dateTime).toBe(new Date(now - 2000).toISOString());
  expect(row.getByText(/Shared quota/)).toBeTruthy();
  expect(calls).toBe(0);
  const share = screen.getByRole('checkbox',{name:/public YouTube searches for everyone/}) as HTMLInputElement;
  fireEvent.click(share);
  fireEvent.click(row.getByText('Edit label'));
  const label = row.getByLabelText('Label') as HTMLInputElement;
  fireEvent.change(label, {target:{value:'Still editing'}});
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(row.queryByText(/Shared quota/)).toBeNull();
    for (const [operation,button,rev] of [['test','Test connection',4],['retry','Retry',5]] as const) {
      await act(async () => { fireEvent.click(row.getByRole('button',{name:button})); });
      expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube-accounts',operation,accountId:'second',rev});
    }
    expect(row.getByText('Requests today').parentElement?.textContent).toContain('9');
    expect(row.getByText(/Handling public searches/i).parentElement?.textContent).toContain('No');
    expect(share.checked).toBe(false);
    expect(label.value).toBe('Still editing');
  } finally { vi.useRealTimers(); }
});

it('does not leak diagnostic failures or let a delayed status read undo a check', async () => {
  let finish!: (value:unknown) => void;
  const snapshot = (count:number) => catalogView({lastAutoSwitch:{from:'first',to:'second',reason:'raw_secret'},
    accounts:[{...pair[0],diagnostics:{requestsToday:count,inFlight:0,
    lastFailure:1234567890000,reason:'Bearer raw-secret'}}]});
  hubRequest.mockResolvedValueOnce({oauth:true}).mockResolvedValueOnce(snapshot(1))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(3)).mockRejectedValueOnce(Error('raw-secret'));
  vi.useFakeTimers();
  try {
    render(<DockerYouTubeAdmin/>);
    await act(async () => { fireEvent.click(screen.getByText('YouTube sign-in')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(hubRequest).toHaveBeenCalledTimes(3);
    await act(async () => { fireEvent.click(screen.getByText('Test connection')); });
    await act(async () => { finish(snapshot(2)); });
    expect(screen.getByText('Requests today').parentElement?.textContent).toContain('3');
    await act(async () => { fireEvent.click(screen.getByText('Retry')); });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/raw[-_]secret/);
  } finally { vi.useRealTimers(); }
});

it('refreshes public activity passively and sends the current revision without clobbering sharing settings', async () => {
  vi.useFakeTimers();
  const snapshot = (rev:number, inFlight:number) => catalogView({rev,publicCatalog:true,accounts:[{...pair[0],diagnostics:{requestsToday:5,inFlight}}]});
  hubRequest.mockResolvedValueOnce({oauth:true,publicCatalog:true}).mockResolvedValueOnce(snapshot(4,0))
    .mockResolvedValueOnce(snapshot(5,2)).mockResolvedValueOnce(snapshot(6,0));
  render(<DockerYouTubeAdmin/>);
  await act(async () => { fireEvent.click(screen.getByText('YouTube sign-in')); });
  fireEvent.click(screen.getByText(/Advanced · Manual credentials/));
  const share = screen.getByRole('checkbox',{name:/public YouTube searches for everyone/}) as HTMLInputElement;
  fireEvent.click(share);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube-accounts',operation:'list'});
  expect(screen.getByText(/Handling public searches/i).parentElement?.textContent).toContain('Yes');
  await act(async () => { fireEvent.click(screen.getByText('Retry')); });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube-accounts',operation:'retry',accountId:'first',rev:5});
  expect(share.checked).toBe(false);
});

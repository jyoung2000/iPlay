// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AdminUnlock, DockerAdmin, useAdmin } from './DockerAdmin';

const { hubRequest } = vi.hoisted(() => ({ hubRequest:vi.fn() }));
vi.mock('./engine/downloads',async orig => ({...await orig<typeof import('./engine/downloads')>(),hubRequest}));

const snapshot = {
  admin:true,
  caches:[{scope:'Shared', count:3, bytes:3000000, limit:1000000000, active:true}],
  events:Array.from({length:66},(_,i) => ({
    id:100-i, at:1730000000000-i*1000, action:i === 0 ? 'failed' : 'cached', scope:'Account 20a3cc',
    track:String(10000000+i), reason:i === 0 ? 'Source unavailable' : undefined, bytes:2000000,
    ignored:'sensitive field outside the log schema',
  })),
};
let admin = false;
let allowSaved = false;
let sharedDiscovery = false;
let guestStart = false;
let canPublish = false;
let activity:()=>unknown;
let userLog:(query:{before?:number; history?:boolean})=>unknown;
let users:()=>unknown;
const calls = () => hubRequest.mock.calls.filter(([,p]) => p.action === 'preload-log').length;
const userCalls = () => hubRequest.mock.calls.filter(([,p]) => p.action === 'users').length;
const user = {id:'u1',name:'first-login',displayName:'Listener',email:'music@example.test',disabled:0,sessions:2,
  hasPassword:true,passwordChangedAt:1730000000000,avatar:null};

function AdminPage() {
  useAdmin();
  const song={key:'dz:1',title:'Example',provider:'deezer',id:'1',platform_id:'1'} as const;
  return <><AdminUnlock/><DockerAdmin queue={[song]} quick={[{...song,key:'dz:2'}]} artists={[{...song,key:'dz:3'}]}/></>;
}
async function section(name:string) {
  const nav=screen.getByRole('navigation',{name:'Admin sections'});
  await act(async()=>{fireEvent.click(within(nav).getByRole('button',{name}))});
}
async function openAdmin() {
  await act(async () => { render(<AdminPage/>) });
  await act(async () => {
    const password = screen.getByLabelText('Admin password');
    fireEvent.submit(password.closest('form')!);
  });
}
async function advance(ms:number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AirwaveNative',{docker:true});
  admin = false;
  allowSaved = false;
  sharedDiscovery = false;
  guestStart = false;
  canPublish = false;
  activity = () => snapshot;
  userLog = () => ({admin:true,events:[],scopes:[],more:false});
  users = () => [];
  hubRequest.mockImplementation(async (_op:string,{action,allowSaved:next,sharedDiscovery:shared,enabled,...query}) => {
    if (action === 'unlock') admin = true;
    if (action === 'lock') admin = false;
    if (action === 'work'&&typeof next==='boolean') allowSaved=next;
    if (action === 'work'&&typeof shared==='boolean') sharedDiscovery=shared;
    if (action === 'guest-start') guestStart=enabled;
    if (action === 'users') return {users:await users(),work:{allowSaved,sharedDiscovery,guestStart,canPublishGuestStart:canPublish,guestCount:3,guestGb:1,personalGb:null,limitGb:300,autoAllocate:true,queueBytes:6*1024**3,queueShares:2,savedGb:0,savedBytes:0,parallel:10,songs:10000,adaptive:false,enabled:true}};
    if (action === 'preload-log') return activity();
    if (action === 'user-log') return userLog(query);
    return {admin,configured:true};
  });
});
afterEach(async () => {
  const lock = screen.queryAllByRole('button',{name:'Lock admin mode'})[0];
  if (lock) await act(async () => { fireEvent.click(lock) });
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  hubRequest.mockReset();
});

it('publishes a guest snapshot on explicit opt-in and can refresh or revoke it',async()=>{
  canPublish=true;
  await openAdmin(); await section('Guest listening');
  const box=screen.getByRole('checkbox',{name:/start new guests/i}) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(hubRequest.mock.calls.some(([,p])=>p.action==='guest-start')).toBe(false);
  await act(async()=>{fireEvent.click(box)});
  expect(hubRequest).toHaveBeenCalledWith('admin',expect.objectContaining({
    action:'guest-start',enabled:true,queue:[expect.objectContaining({key:'dz:1'})],
    quick:[expect.objectContaining({key:'dz:2'})],artists:[expect.objectContaining({key:'dz:3'})],
  }));
  expect(box.checked).toBe(true);
  expect(screen.getByText(/3 songs shared/)).toBeTruthy();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Update guest music'}))});
  expect(hubRequest.mock.calls.filter(([,p])=>p.action==='guest-start')).toHaveLength(2);
  await act(async()=>{fireEvent.click(box)});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'guest-start',enabled:false});
  expect(box.checked).toBe(false);
});

it('requires a library owner to publish even when the Admin tab is unlocked',async()=>{
  await openAdmin(); await section('Guest listening');
  expect((screen.getByRole('checkbox',{name:/start new guests/i}) as HTMLInputElement).disabled).toBe(true);
});

it('starts with admin-only playlist storage and reflects the server permission after each change',async()=>{
  await openAdmin(); await section('Network & limits');
  const box=screen.getByRole('checkbox',{name:/allow guests and non-admins/i}) as HTMLInputElement;
  expect(box.checked).toBe(false);
  for(const next of [true,false]){
    await act(async()=>{fireEvent.click(box)});
    expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',allowSaved:next});
    expect(box.checked).toBe(next);
  }
});

it('grants saved storage to one library without enabling it for guests',async()=>{
  users=()=>[user];
  await openAdmin();
  fireEvent.click(screen.getByRole('button',{name:/Show details/}));
  for(const [value,enabled] of [['allow',true],['block',false],['default',null]]){
    await act(async()=>{fireEvent.change(screen.getByLabelText(/Save playlist music on jPlay/),{target:{value}})});
    expect(hubRequest).toHaveBeenCalledWith('admin',{action:'saved-access',id:user.id,enabled});
  }
  expect(allowSaved).toBe(false);
});

it('searches across panels using a single input and focuses the requested control',async()=>{
  await openAdmin();
  const field=screen.getByRole('searchbox');
  fireEvent.change(field,{target:{value:'slots download'}});
  fireEvent.keyDown(field,{key:'Enter'});
  expect(document.activeElement).toBe(screen.getByLabelText('jPlay download slots'));
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  fireEvent.change(field,{target:{value:'my music'}});
  fireEvent.click(screen.getByRole('button',{name:/Save playlist music on jPlay/}));
  expect(screen.getByText(/Open Details for the user/)).toBeTruthy();
  expect((field as HTMLInputElement).value).toBe('');
});
it('controls the shared discovery pool separately from default and individual limits',async()=>{
  users=()=>[{...user,queueGb:8}];
  await openAdmin(); await section('Network & limits');
  const change=async(label:string,value:string)=>{
    await act(async()=>{fireEvent.change(screen.getByLabelText(label),{target:{value}})});
  };
  await change('Guest queue limit','2');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',guestGb:2});
  await change('Guest queue limit','100');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',guestGb:100});
  await change('Default account queue limit','100');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',personalGb:100});
  await section('Users');
  fireEvent.click(screen.getByRole('button',{name:/Show details/}));
  await change('Private queue limit','100');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'quota',id:user.id,limitGb:100});
  await change('Private queue limit','');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'quota',id:user.id,limitGb:null});
  await section('Network & limits');
  await act(async()=>{fireEvent.click(screen.getByRole('checkbox',{name:/Share discovery storage/}))});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',sharedDiscovery:true});
  expect(screen.queryByLabelText('Guest queue limit')).toBeNull();
});

it('does not poll activity without admin access or outside Docker', async () => {
  await act(async () => { render(<AdminPage/>) });
  await advance(31000);
  expect(calls()).toBe(0);
  expect(hubRequest.mock.calls.some(([,p])=>p.action==='user-log')).toBe(false);
  expect(screen.queryByText('Preload activity')).toBeNull();
  cleanup();
  vi.stubGlobal('AirwaveNative',{});
  hubRequest.mockClear();
  render(<AdminPage/>);
  await advance(31000);
  expect(hubRequest).not.toHaveBeenCalled();
});

it('filters user logs and exports all matching pages with short IDs and no private fields', async () => {
  const scope='Account 123abc';
  const entries=[{id:2,at:1730000001000,scope,source:'android',event:'sync failed 503',extra:'private'},
    {id:1,at:1730000000000,scope,source:'server',event:'sync failed 403',extra:'private'}];
  userLog=({before})=>({admin:true,events:[entries[before?1:0]],more:!before,
    scopes:before?undefined:[{scope,name:'Test listener'},{scope:'Guest 524abc',name:'Guest 524abc'}]});
  await openAdmin(); await section('User logs');
  const list=screen.getByRole('table',{name:'User log events'});
  expect(list.textContent).toContain('Test listener');
  expect(list.textContent).toContain('Android');
  expect(screen.getByRole('option',{name:'Guest 524abc'})).toBeTruthy();
  await act(async()=>{fireEvent.change(screen.getByLabelText('User log account'),{target:{value:scope}})});
  await act(async()=>{fireEvent.change(screen.getByLabelText('User log period'),{target:{value:'60'}})});
  fireEvent.change(screen.getByLabelText('Search settings and log events'),{target:{value:'sync failed'}});
  await advance(350);
  const filters={action:'user-log',scope,minutes:60,search:'sync failed'};
  expect(hubRequest).toHaveBeenCalledWith('admin',expect.objectContaining(filters));
  fireEvent.click(screen.getByRole('button',{name:'Older events'}));
  await advance(350);
  expect(screen.getByText('sync failed 403')).toBeTruthy();
  const createURL=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:logs');
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Export JSON'}))});
  for(const before of [undefined,2]){
    expect(hubRequest).toHaveBeenCalledWith('admin',{...filters,before,history:true});
  }
  expect(click).toHaveBeenCalledOnce();
  expect(JSON.parse(await (createURL.mock.calls[0]![0] as Blob).text())).toEqual({
    events:entries.map(({at,scope,source,event})=>({at:new Date(at).toISOString(),scope,source,event})),
  });
});

it('switches from one account to Apple checks across guests and users, copies and exports matching results, then clears',async()=>{
  const scope='Account 123abc';
  const entries=[
    {id:2,at:1730000001000,scope:'Guest 524abc',source:'web',event:'apple-check passed 25200 25100 2 0'},
    {id:1,at:1730000000000,scope,source:'web',event:'apple-check stalled 21000 0 0 0'},
  ];
  userLog=()=>({admin:true,events:entries,scopes:[{scope,name:'Listener'}],more:false});
  const createURL=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:logs');
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const writeText=vi.fn().mockResolvedValue(undefined);
  const prior=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  try {
    await openAdmin(); await section('User logs');
    await act(async()=>{fireEvent.change(screen.getByLabelText('User log account'),{target:{value:scope}})});
    await act(async()=>{fireEvent.change(screen.getByLabelText('User log period'),{target:{value:'10'}})});
    fireEvent.click(screen.getByRole('button',{name:'Pause live'}));
    fireEvent.click(screen.getByRole('button',{name:'Apple checks'}));
    await advance(350);
    const filters={action:'user-log',scope:'',minutes:1440,search:'apple-check',before:undefined};
    expect(hubRequest).toHaveBeenCalledWith('admin',filters);
    expect(screen.getByText(/playback advance \(ms\)/)).toBeTruthy();
    expect(screen.getByText(entries[1]!.event).getAttribute('data-issue')).toBe('true');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Copy to clipboard'}))});
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Guest 524abc  web  apple-check passed'));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Export JSON'}))});
    expect(hubRequest.mock.calls.filter(([,p])=>p.history&&p.search==='apple-check'&&p.scope==='')).toHaveLength(2);
    expect(JSON.parse(await (createURL.mock.calls[0]![0] as Blob).text()).events).toHaveLength(2);
    hubRequest.mockClear();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Clear Apple checks filter'}))});
    expect(hubRequest).toHaveBeenCalledWith('admin',{...filters,search:''});
    expect(screen.queryByText(/playback advance \(ms\)/)).toBeNull();
  } finally {
    if(prior) Object.defineProperty(navigator,'clipboard',prior);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('starts a gesture-bound clipboard write before fetching every filtered page and copies only log fields',async()=>{
  const scope='Account 123abc';
  let finish!:()=>void;
  const first = new Promise<void>(resolve=>{finish=resolve});
  userLog=async({before,history})=>{
    if (history && !before) await first;
    return {admin:true,events:[{id:before?1:2,at:1730000000000,scope,source:'web',
      event:before?'playback failed':'playback waiting',extra:'private'}],
      scopes:[{scope,name:'Private name'}],more:!before};
  };
  const write=vi.fn(async ([item]:{data:Record<string,Promise<Blob>>}[])=>{await item!.data['text/plain']});
  vi.stubGlobal('ClipboardItem',class { constructor(public data:Record<string,Promise<Blob>>){} });
  const prior=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write}});
  try {
    await openAdmin(); await section('User logs');
    await act(async()=>{fireEvent.change(screen.getByLabelText('User log account'),{target:{value:scope}})});
    await act(async()=>{fireEvent.change(screen.getByLabelText('User log period'),{target:{value:'10'}})});
    fireEvent.change(screen.getByLabelText('Search settings and log events'),{target:{value:'playback'}});
    await advance(350);
    fireEvent.click(screen.getByRole('button',{name:'Copy to clipboard'}));
    expect(write).toHaveBeenCalledOnce();
    expect((screen.getByRole('button',{name:'Export JSON'}) as HTMLButtonElement).disabled).toBe(true);
    await act(async()=>{finish()});
    for (const before of [undefined,2]) {
      expect(hubRequest).toHaveBeenCalledWith('admin',{action:'user-log',scope,minutes:10,search:'playback',history:true,before});
    }
    const content=await write.mock.calls[0]![0][0]!.data['text/plain']!;
    expect(await content.text()).toEqual(['waiting','failed'].map(state=>
      new Date(1730000000000).toISOString()+'  '+scope+'  web  playback '+state).join('\n'));
    expect(screen.getByText('Copied 2 events.')).toBeTruthy();
  } finally {
    if(prior) Object.defineProperty(navigator,'clipboard',prior);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('offers sanitized manual copy on denial and never copies a partial failed page',async()=>{
  const reply={admin:true,events:[{id:2,at:1730000001000,scope:'Guest 524abc',source:'web',event:'playback failed',extra:'private'}],more:false};
  userLog=()=>reply;
  const writeText=vi.fn().mockRejectedValue(Error('Denied'));
  const prior=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  try {
    await openAdmin(); await section('User logs');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Copy to clipboard'}))});
    const fallback=screen.getByLabelText('Filtered logs to copy') as HTMLTextAreaElement;
    expect(fallback.value).toContain('Guest 524abc  web  playback failed');
    expect(fallback.value).not.toContain('private');
    userLog=({before})=>{
      if(before) throw Error('Not available');
      return {...reply,more:true};
    };
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Copy to clipboard'}))});
    expect(writeText).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Filtered logs to copy')).toBeNull();
    expect(screen.getByText('Could not copy the full log. Try again.')).toBeTruthy();
  } finally {
    if(prior) Object.defineProperty(navigator,'clipboard',prior);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('stops user log polls on pause and discards an export when admin access is revoked',async()=>{
  let finish!:(value:unknown)=>void;
  const reply={admin:true,events:[{id:1,at:1730000001000,scope:'Guest 524abc',source:'web',event:'playback failed'}],more:false};
  userLog=({history})=>history?new Promise(resolve=>{finish=resolve}):reply;
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const reads=()=>hubRequest.mock.calls.filter(([,p])=>p.action==='user-log').length;
  await openAdmin(); await section('User logs');
  await advance(5300);
  expect(reads()).toBe(2);
  fireEvent.click(screen.getByRole('button',{name:'Pause live'}));
  await advance(12500);
  expect(reads()).toBe(2);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Refresh logs'}))});
  expect(reads()).toBe(3);
  fireEvent.click(screen.getByRole('button',{name:'Export JSON'}));
  admin=false;
  await advance(3500);
  expect(screen.queryByText('playback failed')).toBeNull();
  await act(async()=>{finish(reply)});
  expect(click).not.toHaveBeenCalled();
});

it('shows aggregate and individual queue usage with independent fair allocation and private limits',async()=>{
  users=()=>[{...user,queueUsedBytes:4*1024**3,queueLimitBytes:150*1024**3}];
  await openAdmin(); await section('Network & limits');
  expect(screen.getByText('6 GB of 300 GB used')).toBeTruthy();
  const toggle=screen.getByRole('checkbox',{name:'Automatically allocate queue storage'}) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  await act(async()=>{fireEvent.click(toggle)});
  await section('Users');
  fireEvent.click(screen.getByRole('button',{name:/Show details/}));
  expect(screen.getByText(/4 GB used · 150 GB current allowance/)).toBeTruthy();
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',autoAllocate:false});
  expect(hubRequest.mock.calls.some(([,p])=>p.action==='quota')).toBe(false);
});

it('prepares all songs within a 300 GB queue by default, separately from permanent storage', async () => {
  await openAdmin(); await section('Network & limits');
  const queue=screen.getByLabelText('jPlay queue cache') as HTMLSelectElement;
  expect(queue.value).toBe('300');
  const songs=screen.getByLabelText('Upcoming songs to prepare') as HTMLSelectElement;
  expect(songs.selectedOptions[0]?.textContent).toBe('All songs');
  expect(songs.value).toBe('10000');
  await act(async()=>{fireEvent.change(songs,{target:{value:'500'}})});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',songs:500});
  expect((screen.getByLabelText('Saved playlist music limit') as HTMLSelectElement).value).toBe('0');
  await act(async()=>{fireEvent.change(queue,{target:{value:'20'}})});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',limitGb:20});
});

it('shows the profile, original name, and password status without private values', async () => {
  users = () => [{...user,verifier:'ignored-private-field'},{
    ...user,id:'u2',displayName:null,name:'Second',email:null,hasPassword:false,disabled:1,
  }];
  await openAdmin();
  const first = screen.getByRole('article',{name:'Listener (first-login)'});
  expect(first.querySelector('.jplay-avatar')?.textContent).toBe('L');
  expect(first.querySelector('strong')?.textContent).toBe('Listener');
  expect(within(first).getByText('Original name · first-login')).toBeTruthy();
  expect(within(first).getByText('music@example.test')).toBeTruthy();
  expect(within(first).getByText('2 connected')).toBeTruthy();
  expect(within(first).getByText('Password set')).toBeTruthy();
  expect(first.querySelector('time')?.dateTime).toBe(new Date(user.passwordChangedAt).toISOString());
  expect(document.body.innerHTML).not.toContain('ignored-private-field');
  const second = screen.getByRole('article',{name:'Second'});
  expect(within(second).getByText('No password')).toBeTruthy();
  expect(within(second).getByText('No email')).toBeTruthy();
  expect(within(second).getByText('Suspended')).toBeTruthy();
  expect(second.querySelector('time')).toBeNull();
  expect(within(second).queryByText(/Original name/)).toBeNull();
  fireEvent.click(within(second).getByRole('button',{name:/Show details/}));
  expect(within(second).queryByRole('button',{name:'Sign out all'})).toBeNull();
  await act(async () => { fireEvent.click(within(second).getByRole('button',{name:'Enable'})) });
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'enable',id:'u2'});
  vi.stubGlobal('confirm',vi.fn().mockReturnValue(true));
  fireEvent.click(within(first).getByRole('button',{name:/Show details/}));
  await act(async () => { fireEvent.click(within(first).getByRole('button',{name:'Sign out all'})) });
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'disconnect',id:'u1'});
  await act(async () => { fireEvent.click(within(first).getByRole('button',{name:'Suspend'})) });
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'suspend',id:'u1'});
});

it('refreshes saved profiles from the server immediately and ignores older snapshots', async () => {
  let finish!:(value:unknown)=>void;
  users = () => new Promise(resolve => { finish = resolve });
  await openAdmin();
  users = () => [{...user,displayName:'Server profile',email:'new@example.test',avatar:'headphones'}];
  await act(async () => { window.dispatchEvent(new Event('jplay-profile-saved')) });
  expect(userCalls()).toBe(2);
  expect(screen.getByText('Server profile')).toBeTruthy();
  expect(screen.getByRole('article').querySelector('.jplay-avatar svg')).toBeTruthy();
  await act(async () => { finish([user]) });
  expect(screen.queryByText('Listener')).toBeNull();
  expect(screen.getByText('new@example.test')).toBeTruthy();
  users = () => [{...user,displayName:'Another device'}];
  await advance(5000);
  expect(screen.getByText('Another device')).toBeTruthy();
  expect(screen.getByRole('article').querySelector('.jplay-avatar')?.textContent).toBe('AD');
});

const listening = {
  ...user,
  usage:{totalBytes:2000000000,dayBytes:45000000,tenMinuteBytes:12000,since:1700000000000,
    lastSeen:1730000200000,ip:'192.0.2.24',location:'Local network'},
  nowPlaying:{state:'playing',title:'Sample track',artist:'Demo performer',at:1730000100000},
  taste:{algorithm:'Custom mix',adventurous:0,popularity:61,newness:100,genres:['Indie','Alternative'],artists:['Example Band']},
};

it('puts users first and exposes live playback, network history and read-only taste on demand', async () => {
  users = () => [listening];
  await openAdmin();
  expect(document.querySelector('.docker-admin h3')?.textContent).toBe('Users');
  const row = screen.getByRole('article');
  expect(within(row).getByText('Playing')).toBeTruthy();
  expect(within(row).getByText('Sample track')).toBeTruthy();
  expect(within(row).getByText('Demo performer')).toBeTruthy();
  expect(within(row).getByText('45 MB')).toBeTruthy();
  expect(within(row).queryByText('192.0.2.24')).toBeNull();
  fireEvent.click(within(row).getByRole('button',{name:/Show details/}));
  expect(within(row).getByText('12 kB')).toBeTruthy();
  expect(within(row).getByText('2.00 GB')).toBeTruthy();
  expect(within(row).getByText('192.0.2.24')).toBeTruthy();
  expect(within(row).getByText('Local network')).toBeTruthy();
  expect(within(row).getByText('Tracking since').nextElementSibling?.querySelector('time')?.dateTime).toBe(new Date(listening.usage.since).toISOString());
  expect(within(row).getByText('Last seen').nextElementSibling?.querySelector('time')?.dateTime).toBe(new Date(listening.usage.lastSeen).toISOString());
  expect(within(row).getByText('Custom mix')).toBeTruthy();
  expect(within(row).getByText(/Indie, Alternative/)).toBeTruthy();
  expect(within(row).getByText(/Example Band/)).toBeTruthy();
  expect(within(row).getByLabelText('Familiar to adventurous').getAttribute('value')).toBe('0');
  expect(within(row).getByLabelText('Underground to mainstream').getAttribute('value')).toBe('61');
  expect(within(row).getByLabelText('Older to newer').getAttribute('value')).toBe('100');
  expect(within(row).queryByRole('slider')).toBeNull();
  users = () => [{...listening,nowPlaying:{...listening.nowPlaying,state:'recent'},taste:{...listening.taste,newness:null}}];
  await advance(5000);
  expect(within(row).getByText('Last played')).toBeTruthy();
  expect(within(row).queryByText('Playing')).toBeNull();
  expect(within(row).getByText('Not set')).toBeTruthy();
  expect(within(row).queryByLabelText('Older to newer')).toBeNull();
  fireEvent.click(within(row).getByRole('button',{name:/Hide details/}));
  expect(within(row).queryByText('192.0.2.24')).toBeNull();
});

it('filters, searches and sorts the current snapshot locally, including missing usage', async () => {
  users = () => [listening, {...user,id:'u2',displayName:'A listener',nowPlaying:{...listening.nowPlaying,state:'paused',title:'Paused song'}}];
  await openAdmin();
  expect(screen.getAllByRole('article')[0]?.querySelector('strong')?.textContent).toBe('A listener');
  fireEvent.change(screen.getByLabelText('Sort users'),{target:{value:'dayBytes'}});
  expect(screen.getAllByRole('article')[0]?.querySelector('strong')?.textContent).toBe('Listener');
  fireEvent.change(screen.getByLabelText('Filter users'),{target:{value:'paused'}});
  expect(screen.getByRole('article').textContent).toContain('Paused song');
  const search = screen.getByLabelText('Search settings and users');
  fireEvent.change(search,{target:{value:'No such artist'}});
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Clear filters'}));
  expect(screen.getAllByRole('article')).toHaveLength(2);
  for (const value of ['eXample bAND','192.0.2.24','  sample TRACK ']) {
    fireEvent.change(search,{target:{value}});
    expect(screen.getByRole('article').textContent).toContain('Sample track');
  }
  expect(userCalls()).toBe(1);
});

it('distinguishes new accounts and missing network or taste details from reported activity', async () => {
  users = () => [{...user,usage:{totalBytes:0,dayBytes:0,tenMinuteBytes:0,since:null,lastSeen:null,ip:null,location:null}}];
  await openAdmin();
  const row = within(screen.getByRole('article'));
  expect(row.getByText('No recent playback')).toBeTruthy();
  fireEvent.click(row.getByRole('button',{name:/Show details/}));
  expect(row.getByText('Tracking since').nextElementSibling?.textContent).toBe('Not started');
  expect(row.getByText('Total').nextElementSibling?.textContent).toBe('0 B');
  expect(row.getByText('IP address').nextElementSibling?.textContent).toBe('Unknown');
  expect(row.getByText('Approx. location').nextElementSibling?.textContent).toBe('Unknown');
  expect(row.getByText('No listening profile yet.')).toBeTruthy();
});

it('refreshes users when visible again and drops the profile listener on lock', async () => {
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(false);
  await openAdmin();
  hidden.mockReturnValue(true);
  users = () => [user];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('jplay-profile-saved'));
  });
  await advance(21000);
  expect(userCalls()).toBe(1);
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) });
  expect(userCalls()).toBe(2);
  expect(screen.getByText('Listener')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getAllByRole('button',{name:'Lock admin mode'})[0]!) });
  await act(async () => { window.dispatchEvent(new Event('jplay-profile-saved')) });
  expect(userCalls()).toBe(2);
  expect(screen.queryByText('Listener')).toBeNull();
});

it('shows the latest sixty events and exports only the displayed fields', async () => {
  await openAdmin(); await section('Preloads');
  const list = screen.getByRole('list',{name:'Preload events'});
  const events = within(list).getAllByRole('listitem');
  expect(events).toHaveLength(60);
  expect(events[0]?.textContent).toContain('Account 20a3cc · #10000000 · Source unavailable');
  expect(events[59]?.textContent).toContain('#10000059');
  expect(screen.getByText(/3 songs cached/)).toBeTruthy();
  const createURL = vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:activity');
  const click = vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => {});
  fireEvent.click(screen.getByRole('button',{name:'Export log'}));
  expect(click).toHaveBeenCalledTimes(1);
  const text = await (createURL.mock.calls[0]![0] as Blob).text();
  expect(text.split('\n')).toHaveLength(60);
  expect(text).toContain('#10000000');
  expect(text).not.toContain('#10000060');
  expect(text).not.toContain('sensitive');
  const writeText=vi.fn().mockResolvedValue(undefined);
  const prior=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  try {
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Copy preload log'}))});
    expect(writeText).toHaveBeenCalledWith(text);
    expect(click).toHaveBeenCalledTimes(1);
  } finally {
    if(prior) Object.defineProperty(navigator,'clipboard',prior);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('stops polling on pause, document hide, or admin revocation and refreshes on resume', async () => {
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(false);
  await openAdmin(); await section('Preloads');
  expect(calls()).toBe(1);
  await advance(4000);
  expect(calls()).toBe(2);
  fireEvent.click(screen.getByRole('button',{name:'Pause log'}));
  await advance(12500);
  expect(calls()).toBe(2);
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Resume log'})) });
  expect(calls()).toBe(3);
  hidden.mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) });
  await advance(12000);
  expect(calls()).toBe(3);
  expect(screen.queryByRole('list',{name:'Preload events'})).toBeNull();
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) });
  expect(calls()).toBe(4);
  admin = false;
  await advance(3100);
  expect(screen.queryByText('Preload activity')).toBeNull();
  await advance(12000);
  expect(calls()).toBe(4);
});

it('never stacks polls and drops an in-flight response after pausing', async () => {
  let finish!:(value:unknown)=>void;
  activity = () => new Promise(resolve => { finish = resolve });
  await openAdmin(); await section('Preloads');
  await advance(13000);
  expect(calls()).toBe(1);
  fireEvent.click(screen.getByRole('button',{name:'Pause log'}));
  await act(async () => { finish(snapshot) });
  expect(screen.queryByRole('list',{name:'Preload events'})).toBeNull();
  activity = () => { throw Error('server unavailable') };
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Resume log'})) });
  expect(screen.getByText('Retrying')).toBeTruthy();
  activity = () => ({...snapshot,events:[]});
  await advance(4000);
  expect(screen.getByText('No recent preload activity.')).toBeTruthy();
});

it('starts the selected log only and stops polling when switching sections',async()=>{
  await openAdmin();
  const calls=()=>hubRequest.mock.calls.filter(([,p])=>p.action==='preload-log').length;
  expect(calls()).toBe(0);
  await section('Preloads');
  expect(calls()).toBe(1);
  await section('Security');
  expect(screen.getByLabelText('Current admin password')).toBeTruthy();
  await advance(12000);
  expect(calls()).toBe(1);
  await section('Users');
  expect(screen.queryByLabelText('Current admin password')).toBeNull();
});

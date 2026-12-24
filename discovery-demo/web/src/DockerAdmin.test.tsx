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
let activity:()=>unknown;
const calls = () => hubRequest.mock.calls.filter(([,p]) => p.action === 'preload-log').length;

function AdminPage() {
  useAdmin();
  return <><AdminUnlock/><DockerAdmin/></>;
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
  activity = () => snapshot;
  hubRequest.mockImplementation(async (_op:string,{action}) => {
    if (action === 'unlock') admin = true;
    if (action === 'lock') admin = false;
    if (action === 'users') return {users:[],work:{limitGb:50,savedGb:0,savedBytes:0,parallel:10,songs:500,adaptive:false,enabled:true}};
    if (action === 'preload-log') return activity();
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

it('does not poll activity without admin access or outside Docker', async () => {
  await act(async () => { render(<AdminPage/>) });
  await advance(31000);
  expect(calls()).toBe(0);
  expect(screen.queryByText('Preload activity')).toBeNull();
  cleanup();
  vi.stubGlobal('AirwaveNative',{});
  hubRequest.mockClear();
  render(<AdminPage/>);
  await advance(31000);
  expect(hubRequest).not.toHaveBeenCalled();
});

it('shows the 50 GB Docker queue separately from permanent playlist storage', async () => {
  await openAdmin();
  const queue=screen.getByLabelText('Docker queue cache') as HTMLSelectElement;
  expect(queue.value).toBe('50');
  expect((screen.getByLabelText('Saved playlist music limit') as HTMLSelectElement).value).toBe('0');
  await act(async()=>{fireEvent.change(queue,{target:{value:'20'}})});
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'work',limitGb:20});
});

it('shows the latest sixty events and exports only the displayed fields', async () => {
  await openAdmin();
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
});

it('stops polling on pause, document hide, or admin revocation and refreshes on resume', async () => {
  const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(false);
  await openAdmin();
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
  await openAdmin();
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

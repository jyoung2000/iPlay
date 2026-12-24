// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DockerStorage } from './DockerStorage';

const request=vi.hoisted(()=>vi.fn());
vi.mock('./engine/downloads',()=>({hubRequest:request}));
const GB=1024**3;
const active='/data';
let pending:string|null;
const snapshot=(path=active)=>{
  const total=100*GB;
  const names=path==='/'?['data','storage']:path==='/storage'?['Archive','Library']:path===active?['QueueStorage']:[];
  return {ok:true,path,active,pending,parent:path==='/'?null:path.slice(0,path.lastIndexOf('/'))||'/',
    total,used:20*GB,free:total-20*GB,queueBytes:2.5*GB,hostPath:'/mnt/user/appdata/jplay/data',
    folders:names.map(name=>({name,path:path==='/'?'/'+name:path+'/'+name}))};
};
const button=(name:string)=>screen.getByRole('button',{name});
async function click(name:string){
  await act(async()=>{fireEvent.click(button(name));});
}
async function open(){
  await act(async()=>{render(<DockerStorage/>);});
  await click('Choose folder');
}
beforeEach(()=>{
  pending=null;
  request.mockReset().mockImplementation(async (_:string,{op,path,name})=>{
    if(op==='select')pending=path===active?null:path;
    return snapshot(op==='mkdir'?(path===active?'/data/QueueStorage':path)+'/'+name:path);
  });
});
afterEach(cleanup);

it('keeps real server paths and active drive usage visible, selects only after confirmation and can undo before restart',async()=>{
  await open();
  expect(request).toHaveBeenCalledWith('storage',{op:'list'});
  expect(screen.getByText('/mnt/user/appdata/jplay/data')).toBeTruthy();
  expect(screen.getByText(/2.5 GB in the queue/)).toBeTruthy();
  expect(screen.getByText('80 GB free of 100 GB')).toBeTruthy();
  await click('Locations');
  expect(screen.queryByRole('button',{name:'New folder'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Use this folder'})).toBeNull();
  await click('Open storage');
  expect(screen.getByText('80 GB free of 100 GB')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'LIB'}});
  expect(screen.queryByRole('button',{name:'Open Archive'})).toBeNull();
  await click('Open Library');
  await click('Use this folder');
  expect(request.mock.calls.some(([,body])=>body.op==='select')).toBe(false);
  await click('Save location');
  expect(request).toHaveBeenLastCalledWith('storage',{op:'select',path:'/storage/Library'});
  expect(screen.getByText(/Restart the jPlay container/)).toBeTruthy();
  expect(screen.getByText('80 GB free of 100 GB')).toBeTruthy();
  await click('Undo change');
  expect(request).toHaveBeenLastCalledWith('storage',{op:'select',path:active});
  expect(screen.queryByText(/Restart the jPlay container/)).toBeNull();
});

it('supports nested browsing, filtering, folder creation and cancellation without changing the active location',async()=>{
  await open();
  await click('New folder');
  const field=screen.getByRole('textbox',{name:'Folder name'});
  for (const invalid of ['../other','..','a/b','a\\b','  ','QueueStorage','.hidden','bad.']){
    fireEvent.change(field,{target:{value:invalid}});
    expect((button('Create') as HTMLButtonElement).disabled).toBe(true);
  }
  fireEvent.change(field,{target:{value:' Album files '}});
  await click('Create');
  expect(request).toHaveBeenLastCalledWith('storage',{op:'mkdir',path:active,name:'Album files'});
  expect(screen.getByText('/data/QueueStorage/Album files')).toBeTruthy();
  await click('Up one folder');
  expect(request).toHaveBeenLastCalledWith('storage',{op:'list',path:'/data/QueueStorage'});
  await click('Use this folder');
  await click('Cancel');
  await click('Close picker');
  expect(request.mock.calls.every(([,body])=>body.op!=='select')).toBe(true);
});

it('shows unavailable mounts and incomplete moves without reporting the pending path as active',async()=>{
  request.mockResolvedValueOnce({...snapshot(),pending:'/storage/Archive',pendingUnavailable:true,incomplete:3});
  await open();
  expect(screen.getByText('Folder unavailable')).toBeTruthy();
  expect(screen.getByText(/3 caches are still/)).toBeTruthy();
  expect(screen.getByText('/mnt/user/appdata/jplay/data')).toBeTruthy();
  expect(button('Undo change')).toBeTruthy();
});

it('retries a failed initial read and keeps a failed change available for retry',async()=>{
  request.mockRejectedValueOnce(new Error('Storage unavailable'));
  await act(async()=>{render(<DockerStorage/>);});
  expect(screen.getByRole('alert').textContent).toBe('Storage unavailable');
  await click('Refresh storage');
  await click('Choose folder');
  await click('Up one folder');
  await click('Open storage');
  await click('Use this folder');
  request.mockRejectedValueOnce(new Error('No write access'));
  await click('Save location');
  expect(screen.getByRole('alert').textContent).toBe('No write access');
  expect(screen.queryByText(/Restart the jPlay container/)).toBeNull();
  await click('Save location');
  expect(screen.getByText(/Restart the jPlay container/)).toBeTruthy();
});

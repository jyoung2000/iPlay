// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ListeningChoices, SpotifyImport } from './MusicSync';
import { BUILT_IN_ALGORITHM, createFrom } from './engine/algorithms';
import { NextPage } from './NextPage';
import type { Settings } from './api';
import { api } from './api';

const {hub}=vi.hoisted(()=>({hub:vi.fn()}));
vi.mock('./engine/downloads',()=>({dl:{},hubRequest:hub}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();vi.resetAllMocks()});
it('can stop learning without deleting and requires confirmation before removing any imports',async()=>{
  const save=vi.fn();
  const remove=vi.spyOn(api,'removeImports').mockResolvedValue({signals:2,playlists:1,
    listening_targets:{spotify:[]},import_pauses:{spotify:'all'}});
  render(<ListeningChoices settings={{listening_targets:{youtube:['run']}} as Settings} save={save}/>);
  fireEvent.click(screen.getByLabelText('Use Spotify for recommendations'));
  expect(save).toHaveBeenCalledWith({listening_targets:{youtube:['run'],spotify:[]}});
  fireEvent.click(screen.getByText('Remove Spotify data…'));
  const include=()=>screen.getByLabelText('Also remove imported playlists') as HTMLInputElement;
  expect(include().checked).toBe(false);
  fireEvent.click(include());
  fireEvent.click(screen.getByText('Cancel'));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Remove Spotify data…'));
  expect(include().checked).toBe(false);
  fireEvent.click(include());
  fireEvent.click(screen.getByText('Confirm removal'));
  await waitFor(()=>expect(remove).toHaveBeenCalledWith('spotify',true));
  expect((await screen.findByRole('status')).textContent).toContain('Removed 2 listening records');
});
it('only reads another page after scrolling and never submits the same cursor twice',()=>{
  let intersect=()=>{};
  const observe=vi.fn(), load=vi.fn();
  vi.stubGlobal('IntersectionObserver',class {
    constructor(cb:(entries:{isIntersecting:boolean}[])=>void){intersect=()=>cb([{isIntersecting:true}])}
    observe=observe;
    disconnect=vi.fn();
  });
  render(<NextPage cursor={1} scrollOnly load={load}>More</NextPage>);
  expect(observe).not.toHaveBeenCalled();
  fireEvent.scroll(window);
  expect(observe).toHaveBeenCalledOnce();
  intersect();intersect();
  expect(load).toHaveBeenCalledOnce();
});
it('keeps provider scopes separate including an empty custom selection',()=>{
  const save=vi.fn();
  const settings:Settings={adventurous:0.5,audio:true,daily_mb:100,request_mb:10,sample_mode:false,
    algorithms:[createFrom(BUILT_IN_ALGORITHM,'Run','run')],listening_targets:{spotify:[],youtube:['run']}};
  render(<ListeningChoices settings={settings} save={save}/>);
  fireEvent.click(screen.getAllByLabelText('Run')[0]!);
  expect(save).toHaveBeenCalledWith({listening_targets:{spotify:['run'],youtube:['run']}});
  fireEvent.click(screen.getAllByLabelText('All algorithms')[1]!);
  expect(save).toHaveBeenLastCalledWith({listening_targets:{spotify:[],youtube:undefined}});
});
it('sends only selected Spotify list IDs and the grant revision to the signed-in hub',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true});
  const link={enabled:true,connected:true,connectionId:'rev',ids:[]};
  hub.mockImplementation(async (route,p)=>{
    if(route==='info')return {connected:true,library:'mine'};
    if(p.action==='library')return {playlists:[{id:'p',name:'Drive',count:8}],next:null};
    return link;
  });
  render(<SpotifyImport/>);
  fireEvent.click(screen.getByText('Import from Spotify'));
  fireEvent.click(await screen.findByText('Choose playlists'));
  fireEvent.click(await screen.findByLabelText('Drive (8)'));
  fireEvent.click(screen.getByLabelText('Liked Songs'));
  fireEvent.click(screen.getByText('Sync selection'));
  await waitFor(()=>expect(hub).toHaveBeenCalledWith('spotify',{action:'save',library:'mine',
    connectionId:'rev',ids:['p','saved'],mirror:true}));
});

it('turns off a service on the current preset without removing other assignments',()=>{
  const save=vi.fn();
  const settings={active_algorithm:'run',algorithms:[createFrom(BUILT_IN_ALGORITHM,'Run','run')],
    listening_targets:{spotify:['run']}} as Settings;
  render(<ListeningChoices activeOnly settings={settings} save={save}/>);
  fireEvent.click(screen.getByLabelText('Use YouTube & YouTube Music for Run'));
  expect(save).toHaveBeenCalledWith({listening_targets:{spotify:['run'],youtube:[BUILT_IN_ALGORITHM.id]}});
  fireEvent.click(screen.getByLabelText('Use Spotify for Run'));
  expect(save).toHaveBeenLastCalledWith({listening_targets:{spotify:[]}});
});

it('bulk-selects Spotify likes and all eligible pages without submitting or duplicating IDs',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true});
  const link={enabled:true,connected:true,connectionId:'rev',ids:[]};
  const first={id:'a',name:'First',count:5};
  hub.mockImplementation(async (route,p)=>{
    if(route==='info')return {connected:true,library:'mine'};
    if(p.action==='library')return p.offset===2?{playlists:[first,{id:'b',name:'Last',count:500}],next:null}:
      {playlists:[first,{id:'huge',name:'Large',count:501}],next:2};
    return link;
  });
  render(<SpotifyImport/>);
  fireEvent.click(screen.getByText('Import from Spotify'));
  fireEvent.click(await screen.findByText('Select all available'));
  await screen.findByText('3 selected');
  expect((screen.getByLabelText('Large (501)') as HTMLInputElement).checked).toBe(false);
  expect(hub.mock.calls.some(c=>c[1]?.action==='save')).toBe(false);
  fireEvent.click(screen.getByText('Import once'));
  await waitFor(()=>expect(hub).toHaveBeenCalledWith('spotify',{action:'save',library:'mine',connectionId:'rev',ids:['saved','a','b']}));
});

it('switches Spotify profiles without reusing the prior selection',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true});
  hub.mockImplementation(async(route,p)=>route==='info'?{connected:true,library:'mine'}:
    {enabled:true,profiles:['','Work'],connected:true,connectionId:p.profile||'first',ids:p.profile?[]:['saved']});
  render(<SpotifyImport/>);
  fireEvent.click(screen.getByText('Import from Spotify'));
  fireEvent.click(await screen.findByRole('button',{name:'Work'}));
  const liked=await screen.findByLabelText('Liked Songs');
  expect((liked as HTMLInputElement).checked).toBe(false);
  fireEvent.click(liked);
  fireEvent.click(screen.getByText('Sync selection'));
  await waitFor(()=>expect(hub).toHaveBeenCalledWith('spotify',expect.objectContaining({profile:'Work',connectionId:'Work',action:'save'})));
});

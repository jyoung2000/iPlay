// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ListeningChoices, SpotifyImport } from './MusicSync';
import { BUILT_IN_ALGORITHM, createFrom } from './engine/algorithms';
import { NextPage } from './NextPage';
import type { Settings } from './api';

const {hub}=vi.hoisted(()=>({hub:vi.fn()}));
vi.mock('./engine/downloads',()=>({dl:{},hubRequest:hub}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.resetAllMocks()});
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

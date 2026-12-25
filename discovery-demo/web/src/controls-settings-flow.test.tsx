// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
vi.mock('./api', async original => {
 const real=await original<typeof import('./api')>();
 return { ...real, api: { ...real.api, seeds:vi.fn(),settings:vi.fn(),putSettings:vi.fn(),feedbackState:vi.fn(),last:vi.fn(),
 playlists:vi.fn(async()=>({lists:[]})),saved:vi.fn(async()=>({items:[]})),impressions:vi.fn(async()=>({recorded:0})),
 favArtists:vi.fn(async()=>({artists:[]})),recommend:vi.fn(),openFill:vi.fn(),job:vi.fn(),cancelJob:vi.fn(async()=>({ok:true})),
 discoverCustom:vi.fn(),health:vi.fn(()=>new Promise(()=>{})),status:vi.fn(()=>new Promise(()=>{})) } };
});
vi.mock('./Search',()=>({Search:()=>null}));
vi.mock('./Player',()=>({Player:()=>null}));
import { api } from './api';
import { App } from './App';
import { CUSTOM_KEY } from './CustomDiscovery';
import * as nativeHttp from './engine/native-http';
const settings={fresh:false,adventurous:.4,audio:false,daily_mb:135,request_mb:21,queue_size:11,sample_mode:false,cache_gb:1,rank_v2:true};
const empty={items:[],count:0,asked:11,phase:'final',sources:{},audio:{},timings:{},transfer:{}};
const realFetch=globalThis.fetch;
beforeEach(()=>{
 localStorage.clear();vi.clearAllMocks();
 globalThis.fetch=((x:any,...rest:any[])=>String(x).startsWith('/radio-native')?Promise.resolve(new Response('{"native":false}')):(realFetch as any)(x,...rest)) as typeof fetch;
 vi.mocked(api.settings).mockResolvedValue(settings as never);vi.mocked(api.seeds).mockResolvedValue({seeds:[]});vi.mocked(api.last).mockResolvedValue(empty as never);
 vi.mocked(api.feedbackState).mockResolvedValue({state:{},events:0,taste:null});
 vi.mocked(api.putSettings).mockImplementation(async patch=>({...settings,...patch}) as never);
 vi.mocked(api.openFill).mockResolvedValue({job:null});
 vi.mocked(api.recommend).mockResolvedValue({job:null,reason:'Choose an artist first.'});
 vi.mocked(api.job).mockReset().mockResolvedValue({done:true,error:'cancelled'} as never);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();globalThis.fetch=realFetch;});
async function mount(){render(<App/>);await waitFor(()=>expect(api.feedbackState).toHaveBeenCalled());await waitFor(()=>expect((screen.getByRole('slider',{name:'Familiar to adventurous'}) as HTMLInputElement).value).toBe('0.4'));}

describe('the startup queue fill (START-QUEUE-100-001)', () => {
 it('shows progress and Stop when Find encounters an existing service search', async () => {
  vi.mocked(api.recommend).mockResolvedValueOnce({ job: null, active_job: 'live', reason: 'Discovery is already running.' });
  vi.mocked(api.job).mockImplementationOnce(() => new Promise(() => {}));
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Find new music' }));
  await waitFor(() => expect(api.job).toHaveBeenCalledWith('live'));
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(api.cancelJob).toHaveBeenCalledWith('live');
  expect(api.recommend).toHaveBeenCalledTimes(1);
 });
 it('keeps Stop in effect when a resumed Android job arrives late', async () => {
  vi.spyOn(nativeHttp, 'isNative').mockReturnValue(true);
  vi.spyOn(api, 'pendingDiscovery').mockResolvedValue({ job: null, done: false, pending_id: 'saved' });
  let resolve!: (value: Awaited<ReturnType<typeof api.resumePendingDiscoveries>>) => void;
  vi.spyOn(api, 'resumePendingDiscoveries').mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  await mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
  await act(async () => resolve({ job: 'late', done: false } as never));
  expect(api.cancelJob).toHaveBeenCalledWith('saved');
  expect(api.cancelJob).toHaveBeenCalledWith('late');
  expect(api.job).not.toHaveBeenCalled();
  expect(api.openFill).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Find new music' })).toBeTruthy();
 });
 it('unlocks Find when the startup job is gone and lets the listener start again', async () => {
  vi.mocked(api.openFill).mockResolvedValueOnce({ job: 'gone' });
  vi.mocked(api.job).mockRejectedValueOnce(Object.assign(new Error('unknown job'), { status: 404 }));
  await mount();
  await waitFor(() => expect(api.job).toHaveBeenCalledWith('gone'));
  expect(await screen.findByText(/previous search is no longer available/)).toBeTruthy();
  const find = await screen.findByRole('button', { name: 'Find new music' });
  fireEvent.click(find);
  await waitFor(() => expect(api.recommend).toHaveBeenCalledTimes(1));
  expect(api.cancelJob).not.toHaveBeenCalled();
 });
 it('accepts a completed Android handoff even when its original job is no longer in memory', async () => {
  vi.spyOn(nativeHttp, 'isNative').mockReturnValue(true);
  const items = [{ track: { key: 'newer', title: 'Newer addition', artist: 'Artist', provider: 'deezer', platform_id: '42' },
    playback: { open: [], preview: '/fixture', embed: null }, reasons: [], sources: [], rank: 1, score: 1 }];
  vi.mocked(api.last).mockResolvedValueOnce({ ...empty, items, count: items.length } as never);
  vi.spyOn(api, 'pendingDiscovery').mockResolvedValue({ job: 'completed', done: true, result: empty } as never);
  const finish = vi.spyOn(api, 'finishDiscoveryHandoff').mockResolvedValue({ ok: true });
  await mount();
  await waitFor(() => expect(finish).toHaveBeenCalledWith('completed'));
  expect(await screen.findByText('Newer addition', {selector: '.queue .mq__inner'})).toBeTruthy();
  expect(api.job).not.toHaveBeenCalled();
  expect(api.openFill).not.toHaveBeenCalled();
 });
 it('resumes a pending request after the service restarts before checking the queue size', async () => {
  vi.spyOn(nativeHttp, 'isNative').mockReturnValue(true);
  vi.spyOn(api, 'pendingDiscovery').mockResolvedValue({ job: null, done: false });
  const resume = vi.spyOn(api, 'resumePendingDiscoveries')
    .mockResolvedValueOnce({ job: null, done: false, reason: 'Another discovery is finishing.' })
    .mockResolvedValue({ job: 'resumed', done: false } as never);
  vi.spyOn(api, 'finishDiscoveryHandoff').mockResolvedValue({ ok: true });
  vi.mocked(api.job).mockResolvedValueOnce({ job: 'resumed', done: true, result: empty } as never);
  await mount();
  await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(api.job).toHaveBeenCalledWith('resumed'), { timeout: 3500 });
  expect(resume).toHaveBeenCalledTimes(2);
  expect(api.openFill).not.toHaveBeenCalled();
  expect(api.recommend).not.toHaveBeenCalled();
 });
 it('starts only after the saved queue settles, once even under StrictMode',async()=>{
  let finish!:(value:Awaited<ReturnType<typeof api.last>>)=>void;
  vi.mocked(api.last).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
  render(<StrictMode><App/></StrictMode>);
  await waitFor(()=>expect(api.feedbackState).toHaveBeenCalled());
  expect(api.openFill).not.toHaveBeenCalled();
  await act(async()=>{finish(empty as never);});
  await waitFor(()=>expect(api.openFill).toHaveBeenCalledTimes(1));
 });
 it('a failed saved-queue read still starts the fill once',async()=>{
  vi.mocked(api.last).mockRejectedValueOnce(new Error('queue read failed'));
  render(<App/>);
  await waitFor(()=>expect(api.openFill).toHaveBeenCalledTimes(1));
 });
});

describe('settings and discovery actions use one current state',()=>{
 it('recovers a drag interrupted before the settings store acknowledged the final position',async()=>{
  const { rememberDials, pendingDials } = await import('./engine/dial-recovery');
  rememberDials({newness: .1, popularity: 0});
  rememberDials({newness: .85});
  rememberDials({newness: .1}, true);
  await mount();
  expect(api.putSettings).toHaveBeenCalledWith({popularity:0,newness:.85});
  expect((screen.getByRole('slider',{name:'Older to newer releases'}) as HTMLInputElement).value).toBe('0.85');
  expect(pendingDials()).toEqual({});
 });
 it('switches to seven days of plays and back without changing the queue',async()=>{
  const { recordPlayback } = await import('./engine/listening-history');
  await mount();
  localStorage.setItem('jplay.play-log.v1',JSON.stringify([{title:'Old',artist:'Band',at:Date.now()-8*86400000}]));
  recordPlayback('Recent','Band');
  fireEvent.click(screen.getByRole('button',{name:/History · 7 days/}));
  await screen.findByText('Recent');
  expect(screen.queryByText('Old')).toBeNull();
  await act(async()=>recordPlayback('Another','Band'));
  await screen.findByText('Another');
  const back=screen.getByRole('button',{name:'Back to queue',pressed:true});
  expect(back.querySelector('svg')).not.toBeNull();
  fireEvent.click(back);
  expect(screen.queryByText('Recent')).toBeNull();
  expect(api.recommend).not.toHaveBeenCalled();
 });
 it('resets all three discovery sliders in one saved change without starting a search', async () => {
  let stored = { ...settings, popularity: 0.17, newness: 0.92 };
  vi.mocked(api.putSettings).mockImplementation(async patch => {
   stored = { ...stored, ...patch };
   return stored as never;
  });
  vi.mocked(api.settings).mockResolvedValue(stored as never);
  await mount();
  expect(screen.queryByText('Tune discovery')).toBeNull();
  const values = () => ['Familiar to adventurous', 'Underground to mainstream', 'Older to newer releases']
   .map(name => (screen.getByRole('slider', { name }) as HTMLInputElement).valueAsNumber);
  expect(values()).toEqual([0.4, 0.17, 0.92]);
  fireEvent.click(screen.getByRole('button', { name: 'Reset discovery sliders' }));
  await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1));
  expect(api.putSettings).toHaveBeenCalledWith({ adventurous: 0.5, popularity: 0.5, newness: 0.5 });
  expect(values()).toEqual([0.5, 0.5, 0.5]);
  expect(api.recommend).not.toHaveBeenCalled();
 });

 it('stores both new dials on change and replaces the releases checkbox',async()=>{
  let stored={...settings};
  vi.mocked(api.putSettings).mockImplementation(async patch=>{stored={...stored,...patch};return stored as never;});
  await mount();
  const underground=screen.getByRole('slider',{name:'Underground to mainstream'}) as HTMLInputElement;
  const releases=screen.getByRole('slider',{name:'Older to newer releases'}) as HTMLInputElement;
  expect(screen.queryByText('Prefer new releases')).toBeNull();
  fireEvent.change(underground,{target:{value:'0.12'}});
  fireEvent.change(releases,{target:{value:'0.86'}});
  await waitFor(()=>expect(api.putSettings).toHaveBeenCalledWith({popularity:0.12}));
  await waitFor(()=>expect(api.putSettings).toHaveBeenCalledWith({newness:0.86}));
  expect(underground.getAttribute('aria-valuetext')).toContain('Deep underground');
  expect(releases.getAttribute('aria-valuetext')).toContain('New releases first');
 });
 it('saves input without pointer-up and keeps a newer optimistic value while an earlier response arrives',async()=>{
 await mount();let finish!:(value:any)=>void;
 vi.mocked(api.putSettings).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
 const slider=screen.getByRole('slider',{name:'Familiar to adventurous'}) as HTMLInputElement;
 fireEvent.change(slider,{target:{value:'0.2'}});await waitFor(()=>expect(api.putSettings).toHaveBeenCalledTimes(1));
 fireEvent.change(slider,{target:{value:'0.7'}});expect(slider.value).toBe('0.7');
 await act(async()=>{finish({...settings,adventurous:.2});});
 expect(slider.value).toBe('0.7');await waitFor(()=>expect(api.putSettings).toHaveBeenCalledTimes(2));expect(slider.value).toBe('0.7');
 });
 it('waits for a setting write before discovering, and rejects duplicate presses before a job ID exists',async()=>{
 await mount();let finish!:(value:any)=>void;vi.mocked(api.putSettings).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
 fireEvent.change(screen.getByRole('slider',{name:'Familiar to adventurous'}),{target:{value:'0.2'}});
 const button=screen.getByRole('button',{name:'Find new music'});fireEvent.click(button);fireEvent.click(button);
 expect(api.recommend).not.toHaveBeenCalled();await waitFor(()=>expect(api.putSettings).toHaveBeenCalledTimes(1));await act(async()=>{finish({...settings,adventurous:.2});});
 await waitFor(()=>expect(api.recommend).toHaveBeenCalledTimes(1));await screen.findByText('Choose an artist first.');expect((screen.getByRole('button',{name:'Find new music'}) as HTMLButtonElement).disabled).toBe(false);
 });
 it('honors Stop during Customize startup and does not leave Find my next favorite disabled',async()=>{
 localStorage.setItem(CUSTOM_KEY,JSON.stringify({artists:[],genres:['trap'],count:11,adventurous:.4,era:0,artistSources:{}}));await mount();
 let finish!:(value:any)=>void;vi.mocked(api.discoverCustom).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
 fireEvent.click(screen.getByRole('button',{name:'Customize discovery'}));fireEvent.click(await screen.findByRole('button',{name:'Find 11 songs'}));
 await waitFor(()=>expect(api.discoverCustom).toHaveBeenCalledTimes(1));fireEvent.click(screen.getByRole('button',{name:'Stop'}));
 await act(async()=>{finish({job:'late-id'});});await waitFor(()=>expect(api.cancelJob).toHaveBeenCalledWith('late-id'));
 await screen.findByText('Stopped. Nothing was added.');fireEvent.click(screen.getByRole('button',{name:'Close custom discovery'}));expect((screen.getByRole('button',{name:'Find new music'}) as HTMLButtonElement).disabled).toBe(false);
 });
});


it('reset clears the volume/microphone/custom choices and reloads starred artists without restarting',async()=>{
 const {volumeStore}=await import('./volume-store');
 const {favArtistsStore}=await import('./fav-artists-store');
 vi.mocked(api.favArtists).mockResolvedValue({artists:[{name:'Sade',deezerId:null,fans:null,picture:null,pageId:null,addedAt:1}]});
 await favArtistsStore.reload();
 volumeStore.set(.23);localStorage.setItem('airwave.mic','external-mic');
 localStorage.setItem(CUSTOM_KEY,JSON.stringify({artists:[],genres:['trap'],count:11,adventurous:.4,era:0,artistSources:{}}));
 const reset=vi.spyOn(api,'reset').mockImplementation(async()=>{vi.mocked(api.favArtists).mockResolvedValue({artists:[]});return {ok:true} as never;});
 await waitFor(()=>expect(favArtistsStore.get().map(a=>a.name)).toEqual(['Sade']));
 // ARTIST-LIST-PROFILE-001: the starred list is drawn on the Profile tab now, so what reset reloads is checked
 // through the store it shares with every star button (the list itself: fav-artists-ui.test.tsx).
 await mount();fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 fireEvent.click(await screen.findByRole('button',{name:'Reset the app to defaults'}));
 fireEvent.click(screen.getByRole('button',{name:'Reset everything'}));
 await waitFor(()=>expect(reset).toHaveBeenCalledTimes(1));
 await waitFor(()=>expect(volumeStore.level()).toBe(.8));
 await waitFor(()=>expect(localStorage.getItem('airwave.mic')).toBeNull());
 expect(localStorage.getItem(CUSTOM_KEY)).toBeNull();
 await waitFor(()=>expect(favArtistsStore.get()).toEqual([]));
 reset.mockRestore();
});

it('Stop releases the controls before a late discovery id arrives and cancels only that run',async()=>{
 await mount();
 let finish!:(value:{job:string})=>void;
 vi.mocked(api.recommend).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
 fireEvent.click(screen.getByRole('button',{name:'Find new music'}));
 await waitFor(()=>expect(api.recommend).toHaveBeenCalledTimes(1));
 fireEvent.click(screen.getByRole('button',{name:'Stop'}));
 const next=screen.getByRole('button',{name:'Find new music'}) as HTMLButtonElement;
 expect(next.disabled).toBe(false);
 fireEvent.click(next);
 await screen.findByText('Choose an artist first.');
 await act(async()=>{finish({job:'old'});});
 expect(api.cancelJob).toHaveBeenCalledWith('old');
 expect(api.job).not.toHaveBeenCalledWith('old');
 expect(screen.getByText('Choose an artist first.')).toBeTruthy();
});

it('keeps the existing queue during a smaller preview and accepts later batches in the same phase', async () => {
  const row = (key: string) => ({
    track: { key, title: key, artist: 'Artist', provider: 'deezer', platform_id: key },
    playback: { open: [], preview: '/fixture', embed: null }, reasons: [], sources: [], rank: 1, score: 1,
  });
  const items = [row('First song'), row('Second song')];
  vi.mocked(api.last).mockResolvedValueOnce({ ...empty, items, count: 2 } as never);
  await mount();
  await screen.findByText('First song', {selector: '.queue .mq__inner'});
  vi.mocked(api.recommend).mockResolvedValueOnce({ job: 'refill' });
  const status = (batch: typeof items) => ({ job: 'refill', phase: 'gathering', done: false,
    result: { ...empty, phase: 'gathering', items: batch, count: batch.length }, sources: {}, elapsed_ms: 100 });
  vi.mocked(api.job).mockResolvedValueOnce(status([row('Partial only')]) as never)
    .mockResolvedValueOnce(status([...items, row('Newly found')]) as never);
  fireEvent.click(screen.getByRole('button', { name: 'Find new music' }));
  await waitFor(() => expect(api.job).toHaveBeenCalledWith('refill'));
  expect(screen.queryByText('Partial only')).toBeNull();
  expect(screen.getByText('Second song', {selector: '.queue .mq__inner'})).toBeTruthy();
  await screen.findByText('Newly found', {selector: '.queue .mq__inner'}, { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
});

it('keeps Stop usable during a poll and ignores a late successful result',async()=>{
 await mount();
 let finish!:(value:Awaited<ReturnType<typeof api.job>>)=>void;
 vi.mocked(api.recommend).mockResolvedValueOnce({job:'running'});
 vi.mocked(api.job).mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
 fireEvent.click(screen.getByRole('button',{name:'Find new music'}));
 await waitFor(()=>expect(api.job).toHaveBeenCalledWith('running'));
 expect(api.cancelJob).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Stop'}));
 expect(api.cancelJob).toHaveBeenCalledWith('running');
 expect((screen.getByRole('button',{name:'Find new music'}) as HTMLButtonElement).disabled).toBe(false);
 await act(async()=>finish({job:'running',done:true,error:null,result:{...empty,started_from:'discard me'}} as never));
 expect(screen.queryByText('discard me')).toBeNull();
 expect(screen.getByText('Stopped. Nothing more will be added.')).toBeTruthy();
});

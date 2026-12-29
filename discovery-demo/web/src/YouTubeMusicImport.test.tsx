// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { YouTubeMusicImport } from './YouTubeMusicImport';
import { playlistId, readYouTubeSelection, takeoutMusic } from './engine/youtube-library';

const {hubRequest, save} = vi.hoisted(()=>({hubRequest:vi.fn(),save:vi.fn()}));
vi.mock('./engine/downloads',()=>({hubRequest,dl:{musicListens:async()=>({enabled:false,granted:false,rows:[]})}}));
vi.mock('./engine/youtube-import',()=>({importYouTubeMusic:save}));
const sample={title:'Watched Track one',header:'YouTube Music',time:'2026-01-01T10:00:00Z',
  subtitles:[{name:'Artist - Topic'}],titleUrl:'https://music.youtube.com/watch?v=fixture0001'};
const song={title:'Track one',artist:'Artist',id:'fixture0001'};
let grant:string;
beforeEach(()=>{
  grant='original';
  vi.stubGlobal('AirwaveNative',{docker:true,account:true});
  vi.stubGlobal('isSecureContext',true);
  save.mockResolvedValue({playlists:1,songs:1,signals:1});
  hubRequest.mockImplementation(async(route,q)=>{
    if (route==='info') return {connected:true,library:'mine',viewer:false};
    if(q.action==='status') return {enabled:true,connected:!!grant,connectionId:grant};
    if(q.action==='connect') return {url:'https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account'};
    if(q.action==='library') return {channel:grant,playlists:[{name:'On the road',id:'PL1234567890',count:1}]};
    if(q.action==='likes') return {songs:[song]};
    if(q.action==='items') return q.pageToken ? {songs:[song]} : {songs:[],nextPage:'next'};
    throw Error('Unexpected call');
  });
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();hubRequest.mockReset();save.mockReset()});
function open(){
  render(<YouTubeMusicImport/>);
  fireEvent.click(screen.getByRole('button',{name:'Import from YouTube Music'}));
}
it('reads only music history and deduplicates a watch without exposing export data',()=>{
  const general={...sample,titleUrl:'https://www.youtube.com/watch?v=fixture0002',header:'YouTube',subtitles:[{name:'Other'}]};
  const other={...sample,titleUrl:'https://music.youtube.com.bad.example/watch?v=fixture0003'};
  const rows=[sample,sample,general,other,{...sample,time:'invalid'},{title:'Searched for songs'}];
  expect(takeoutMusic(JSON.stringify(rows))).toEqual({total:1,songs:[{...song,time:'2026-01-01T10:00:00.000Z'}]});
  expect(playlistId('https://music.youtube.com/playlist?list=PL1234567890&si=example')).toBe('PL1234567890');
  expect(playlistId('https://evil.invalid/?list=PL1234567890')).toBe('');
});
it('reaches liked music after dozens of pages of non-music videos',async()=>{
  let pages=0;
  hubRequest.mockImplementation(async(route,q)=>{
    expect(route).toBe('youtube');
    expect(q.action).toBe('likes');
    expect(q.accountId).toBe('secondary');
    return ++pages===61?{songs:[song]}:{songs:[],nextPage:String(pages)};
  });
  const result=await readYouTubeSelection('mine','original',[],true,[],()=>{},new AbortController().signal,
    async()=>{},{accountId:'secondary'});
  expect(result.input.likes).toEqual([song]);
  expect(pages).toBe(61);
});

it('imports only selected data after confirmation and reads all playlist pages',async()=>{
  open();
  fireEvent.click(await screen.findByText('On the road'));
  fireEvent.click(screen.getByText('Use liked music for recommendations'));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Import selected'}));
  await screen.findByText('Import complete');
  expect(save).toHaveBeenCalledWith({playlists:[{name:'On the road',id:'PL1234567890',songs:[song]}],likes:[song],history:[]});
  expect(hubRequest).toHaveBeenCalledWith('youtube',expect.objectContaining({pageToken:'next',connectionId:'original'}));
});
it('can save liked music without adding taste signals and requests immediate linked sync',async()=>{
  const sync=vi.fn();
  window.addEventListener('jplay-settings-saved',sync,{once:true});
  open();
  fireEvent.click(await screen.findByText('Save liked music as a playlist'));
  fireEvent.click(screen.getByText('Import selected'));
  await screen.findByText('Import complete');
  expect(save).toHaveBeenCalledWith({playlists:[{id:'LL',name:'Liked Music',songs:[song]}],likes:[],history:[]});
  expect(sync).toHaveBeenCalledOnce();
});
it('switching Google accounts waits for a new grant before offering another selection',async()=>{
  const replace=vi.fn();
  vi.spyOn(window,'open').mockReturnValue({closed:false,document:{body:{}},location:{replace},close:vi.fn()} as unknown as Window);
  open();
  fireEvent.click(await screen.findByText('On the road'));
  fireEvent.click(screen.getByText('Switch Google account'));
  await screen.findByText('Cancel sign-in');
  expect(replace).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account');
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  expect(screen.getByText('Cancel sign-in')).toBeTruthy();
  grant='Second channel';
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  await screen.findByText('Second channel');
  expect((screen.getByRole('button',{name:'Import selected'}) as HTMLButtonElement).disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});
it.each([['Android',{hubAvailable:()=>true}],['Windows',{desktopHub:true}]])('opens %s consent via the paired server and resumes the modal when the user returns',async(_,shell)=>{
  grant='';
  vi.stubGlobal('AirwaveNative',shell);
  const popup=vi.spyOn(window,'open');
  open();
  fireEvent.click(await screen.findByText('Continue with Google'));
  await screen.findByText('Cancel sign-in');
  expect(popup).not.toHaveBeenCalled();
  expect(hubRequest).toHaveBeenCalledWith('youtube',{library:'mine',action:'connect'});
  grant='phone';
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))});
  await screen.findByText('phone');
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(save).not.toHaveBeenCalled();
});
it('allows a local history import without a Google connection',async()=>{
  hubRequest.mockResolvedValue({connected:false});
  open();
  await screen.findByText(/Sign in to a personal jPlay library/);
  fireEvent.change(screen.getByLabelText('Choose history file'), {target:{files:[new File([JSON.stringify([sample])],'watch-history.json')]}});
  await screen.findByText(/1 recent listens selected/);
  fireEvent.click(screen.getByText('Import selected'));
  await screen.findByText('Import complete');
  expect(save).toHaveBeenCalledWith({history:[{...song,time:'2026-01-01T10:00:00.000Z'}],likes:[],playlists:[]});
  expect(hubRequest).toHaveBeenCalledTimes(1);
});

it('lets a linked browser choose a personal account using the configured Google client',async()=>{
  grant='';
  const replace=vi.fn();
  vi.spyOn(window,'open').mockReturnValue({closed:false,document:{body:{}},location:{replace},close:vi.fn()} as unknown as Window);
  hubRequest.mockResolvedValueOnce({connected:true,library:'mine',viewer:true});
  open();
  fireEvent.click(await screen.findByText('Continue with Google'));
  await screen.findByText('Cancel sign-in');
  expect(replace).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account');
  expect(document.querySelector('details.ytm-history[open]')).toBeNull();
  expect(hubRequest.mock.calls.map(([route,p])=>route==='youtube'?p.action:route))
    .toEqual(['info','status','watch-status','connect']);
  grant='Personal account';
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  await screen.findByText('Personal account');
  expect(save).not.toHaveBeenCalled();
});
it('selects across library pages once, clears choices and confirms before writing',async()=>{
  const original=hubRequest.getMockImplementation()!;
  hubRequest.mockImplementation(async(route,q)=>{
    if(q?.action!=='library') return original(route,q);
    const list={name:'Morning',id:'PL1234567890',count:1};
    return q.pageToken ? {playlists:[list,{...list,id:'PL1234567891',name:'Evening'}]} : {playlists:[list],nextPage:'cursor'};
  });
  open();
  fireEvent.click(await screen.findByText('Select all available'));
  await screen.findByText('3 selected including liked music');
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Clear selection'));
  expect((screen.getByText('Import selected') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Select all available'));
  fireEvent.click(screen.getByText('Import selected'));
  await screen.findByText('Import complete');
  expect(save.mock.calls[0]![0].playlists.map((p:{name:string})=>p.name)).toEqual(['Morning','Evening','Liked Music']);
  expect(save.mock.calls[0]![0].likes).toEqual([song]);
});
it('offers a validated new tab when a browser blocks popups',async()=>{
  grant='';
  const popup=vi.spyOn(window,'open').mockReturnValue(null);
  open();
  fireEvent.click(await screen.findByText('Continue with Google'));
  fireEvent.click(await screen.findByText('Open Google in a new tab'));
  expect(popup).toHaveBeenLastCalledWith('https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account','_blank','noopener,noreferrer');
  expect(save).not.toHaveBeenCalled();
});
it('rejects a changed grant before writing the selected music',async()=>{
  open();
  fireEvent.click(await screen.findByText('On the road'));
  grant='another';
  fireEvent.click(screen.getByText('Import selected'));
  await screen.findByRole('alert');
  expect(save).not.toHaveBeenCalled();
});

it('can cancel an oversized request burst without submitting the next page',async()=>{
  const active=new AbortController();
  const lists=Array.from({length:12},(_,i)=>({id:'PL000000000'+i,name:'List '+i,count:500}));
  hubRequest.mockImplementation(async(_,q)=>{
    const n=Number(q.pageToken||0)+1;
    return {songs:Array(50).fill(song),nextPage:n<10?String(n):undefined};
  });
  const result=readYouTubeSelection('mine','original',lists,false,[],message=>{
    if (message.includes('waiting')) queueMicrotask(()=>active.abort());
  },active.signal);
  await expect(result).rejects.toThrow();
  expect(hubRequest).toHaveBeenCalledTimes(100);
});

it('watches selected playlists independently of one-time imports and lets the user stop',async()=>{
  open();
  fireEvent.click(await screen.findByText('On the road'));
  fireEvent.click(screen.getByRole('button',{name:'Watch selected music'}));
  expect(JSON.parse(localStorage.getItem('jplay.ytm.watch.v1')!)).toMatchObject({library:'mine',ids:['PL1234567890']});
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Stop playlist sync'}));
  expect(localStorage.getItem('jplay.ytm.watch.v1')).toBeNull();
});

it('hands a watch to Docker and stops it without needing the import dialog to stay open',async()=>{
  const original=hubRequest.getMockImplementation()!;
  hubRequest.mockImplementation(async(route,p)=>{
    if(p?.action==='watch-status'||p?.action==='watch-stop')return {watching:false};
    if(p?.action==='watch-start')return {watching:true,count:1};
    return original(route,p);
  });
  open();
  fireEvent.click(await screen.findByText('On the road'));
  fireEvent.click(screen.getByRole('button',{name:'Watch selected music'}));
  const stop=await screen.findByRole('button',{name:'Stop Docker sync'});
  expect(hubRequest).toHaveBeenCalledWith('youtube',{action:'watch-start',library:'mine',connectionId:'original',
    ids:['PL1234567890'],likes:false,saveLikes:false});
  expect(localStorage.getItem('jplay.ytm.watch.v1')).toBeNull();
  fireEvent.click(stop);
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Stop Docker sync'})).toBeNull());
  expect(hubRequest).toHaveBeenCalledWith('youtube',{action:'watch-stop',library:'mine'});
});

it('routes a second YouTube selection to its own saved account',async()=>{
  const original=hubRequest.getMockImplementation()!;
  hubRequest.mockImplementation(async(route,p)=>{
    if(p?.action==='watch-status')return {watching:false,profile:p.accountId||'',profiles:[{id:'other123',label:'Other channel'}]};
    if(p?.action==='watch-start')return {watching:true,count:1};
    return original(route,p);
  });
  open();
  await screen.findByText('On the road');
  fireEvent.click(await screen.findByRole('button',{name:'Other channel'}));
  await waitFor(()=>expect(hubRequest).toHaveBeenCalledWith('youtube',expect.objectContaining({accountId:'other123',action:'library'})));
  fireEvent.click(await screen.findByText('On the road'));
  fireEvent.click(screen.getByRole('button',{name:'Watch selected music'}));
  await screen.findByRole('button',{name:'Stop Docker sync'});
  expect(hubRequest).toHaveBeenCalledWith('youtube',expect.objectContaining({accountId:'other123',action:'watch-start'}));
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { YouTubeMusicImport } from './YouTubeMusicImport';
import { playlistId, takeoutMusic } from './engine/youtube-library';

const {hubRequest, save} = vi.hoisted(()=>({hubRequest:vi.fn(),save:vi.fn()}));
vi.mock('./engine/downloads',()=>({hubRequest}));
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
it('opens Android consent via the paired server and resumes the modal when the user returns',async()=>{
  grant='';
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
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
  await screen.findByText(/Sign in as the jPlay library owner/);
  fireEvent.change(screen.getByLabelText('Choose history file'), {target:{files:[new File([JSON.stringify([sample])],'watch-history.json')]}});
  await screen.findByText(/1 recent listens selected/);
  fireEvent.click(screen.getByText('Import selected'));
  await screen.findByText('Import complete');
  expect(save).toHaveBeenCalledWith({history:[{...song,time:'2026-01-01T10:00:00.000Z'}],likes:[],playlists:[]});
  expect(hubRequest).toHaveBeenCalledTimes(1);
});

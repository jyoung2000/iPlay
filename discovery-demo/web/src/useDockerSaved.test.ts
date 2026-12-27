// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlaylistSummary, SavedItem, Track } from './api';
import { useDockerSaved } from './useDockerSaved';

const {request,ready,remember,observe}=vi.hoisted(()=>({request:vi.fn(),ready:vi.fn(),remember:vi.fn(),observe:vi.fn()}));
vi.mock('./engine/downloads',()=>({hubRequest:request}));
vi.mock('./engine/queue-audio',()=>({queueAudio:{readyUrl:ready}}));
vi.mock('./engine/ready-source',()=>({readySources:{rememberMany:remember}}));
vi.mock('./engine/local-audio',()=>({localLibrary:{observe}}));
const track={key:'song',provider:'deezer'} as Track;
const saved=[{track}] as SavedItem[];
const lists=[{items:[{track},{track:{key:'second'}},{track:{key:'imported',provider:'imported'}}]}] as PlaylistSummary[];
const source='https://music.youtube.com/watch?v=fixture0001';
beforeEach(()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'account-demo'});
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();vi.resetAllMocks()});

it('does no saved-only work until the server permits this session and stops on revocation',async()=>{
  let enabled=false;
  request.mockImplementation(async()=>({enabled,sources:[]}));
  const {result}=renderHook(()=>useDockerSaved(saved,lists,false,true));
  await act(async()=>{});
  expect(result.current.pending).toEqual([]);
  expect(ready).not.toHaveBeenCalled();
  enabled=true;
  await act(async()=>{window.dispatchEvent(new Event('jplay-saved-policy'))});
  expect(result.current.pending.map(t=>t.key)).toEqual(['song','second']);
  enabled=false;
  await act(async()=>{await vi.advanceTimersByTimeAsync(30000)});
  expect(result.current).toEqual({enabled:false,pending:[]});
});

it('restores existing source hints and asks Docker to retain only a ready song from the same account',async()=>{
  const other='https://music.youtube.com/watch?v=fixture0002';
  request.mockResolvedValueOnce({enabled:true,sources:[['second',other]]}).mockResolvedValueOnce({saved:['song'],full:false});
  ready.mockReturnValue(source);
  const {result}=renderHook(()=>useDockerSaved(saved,lists,true,true));
  await act(async()=>{});
  expect(remember).toHaveBeenCalledWith([{key:'second',url:other}]);
  expect(observe).toHaveBeenCalledWith([other]);
  expect(request).toHaveBeenCalledWith('saved-cache',{action:'retain',pairs:[['song',source]]});
  expect(result.current.pending).toEqual([]);
});

it('keeps other platforms and disabled preloading out of the saved audio service',async()=>{
  const {rerender}=renderHook((active:boolean)=>useDockerSaved(saved,lists,false,active),{initialProps:false});
  vi.stubGlobal('AirwaveNative',{docker:false});
  rerender(true);
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});
  expect(request).not.toHaveBeenCalled();
});

it('uses the synced Docker copy without starting a second browser download',async()=>{
  request.mockResolvedValue({enabled:true,managed:true,sources:[['song',source]]});
  const {result}=renderHook(()=>useDockerSaved(saved,lists,false,true));
  await act(async()=>{await vi.advanceTimersByTimeAsync(31000)});
  expect(remember).toHaveBeenCalledWith([{key:'song',url:source}]);
  expect(ready).not.toHaveBeenCalled();
  expect(result.current.pending).toEqual([]);
});

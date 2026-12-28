// @vitest-environment happy-dom
/**
 * FAST-PLAY-001: a row the queue already holds as a finished local file starts from that file.
 *
 * The owner: "the music on both apps needs to load faster when playing songs from song list". The
 * player was asking the source chain for a video id on every play, even for a song the preloader had
 * already resolved and downloaded — a network round trip in front of audio that was on disk. When
 * the preloader can name the ready file, nothing is looked up: the deck loads it straight away.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { cleanup, render } from '@testing-library/react';
import { Player, type Playing } from './Player';
import { resetEngineForTests, setLocalMix, setMixSlider } from './audio-engine';
import { localLibrary } from './engine/local-audio';
import { liveLog } from './engine/diagnostics';
import * as bridge from './engine/downloads';
import { mediaAction } from './engine/mobile-browser';

const { lookedUp, held, readyUrls, sourceHints, answers, recordingProbe, recordingUrl } = vi.hoisted(() => ({
  recordingProbe: vi.fn(async ():Promise<string|null> => null),
  recordingUrl: vi.fn(():string|null => null),
  lookedUp: [] as string[],
  /** What the catalogue answers for a song key: an id, or 'hang' for a lookup that never returns. */
  answers: new Map<string, { id: string } | 'hang' | 'timeout'>(),
  /** Links the fake shell holds a finished download for. */
  held: new Set<string>(),
  /** What the preloader already knows: song key -> verified local link. */
  readyUrls: new Map<string, string>(),
  sourceHints: new Map<string, string>(),
}));

vi.mock('./engine/downloads', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./engine/downloads')>();
  return {
    ...mod,
    downloadsAvailable: () => true,
    playbackActive: () => undefined,
    dl: {
      ...mod.dl,
      cacheConfig: vi.fn(async () => ({ bytes: 0, limitBytes: 1024 ** 3 })),
      local: (url: string) => Promise.resolve({ file: held.has(url) ? { name: 'song.opus', bytes: 1 } : null, running: false }),
      start: () => Promise.resolve({ job: { id: 'j' } }),
    },
  };
});
vi.mock('./engine/queue-audio', () => ({
  cachedRecordingUrl: recordingUrl,
  probeCachedRecording: recordingProbe,
  queueAudio: {
    /** The parent's public readiness API: the verified local link, or null. */
    readyUrl: (t: { key: string }) => readyUrls.get(t.key) ?? null,
    sourceHint: (t: { key: string }) => sourceHints.get(t.key) ?? null,
    protect: async () => undefined,
    subscribe: () => () => {},
  },
}));
vi.mock('./api', () => ({
  api: {
    previewUrl: (route: string) => Promise.resolve({ url: `https://cdn.test/${route}.mp3` }),
    fullSong: (t: { key: string }) => {
      lookedUp.push(t.key);
      const answer = answers.get(t.key);
      if (answer === 'timeout') return Promise.resolve({id:null, confident:false, timedOut:true});
      if (answer === 'hang') return new Promise(() => {});
      return Promise.resolve({ id: answer?.id ?? null, confident: Boolean(answer) });
    },
    embedLocal: () => Promise.resolve({ embedded: true, already: false, source: 'local', segments: 1, seconds: 1 }),
  },
}));

const LOCAL = 'blob:ready-song';
const SRC = 'https://music.youtube.com/watch?v=dQw4w9WgXcQ';

function param() {
  const p: Record<string, unknown> = {};
  Object.assign(p, {
    value: 1,
    setValueAtTime: () => p, linearRampToValueAtTime: () => p, exponentialRampToValueAtTime: () => p,
    setValueCurveAtTime: () => p, cancelScheduledValues: () => p, cancelAndHoldAtTime: () => p,
  });
  return p;
}
const node = () => ({ connect: (d: unknown) => d, disconnect: () => {}, gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), detune: param(), type: 'peaking' });
class FakeContext {
  state = 'running';
  currentTime = 0;
  destination = node();
  resume = async () => { this.state = 'running'; };
  createGain = () => node();
  createBiquadFilter = () => node();
  createDynamicsCompressor = () => node();
  createAnalyser = () => ({ ...node(), fftSize: 2048, frequencyBinCount: 1024 });
  createMediaElementSource = () => node();
}
/** happy-dom has no media pipeline: give the elements the parts the player reads and writes. */
function stubMedia() {
  const proto = globalThis.HTMLMediaElement.prototype as unknown as Record<string, unknown>;
  const own = new WeakMap<object, Record<string, unknown>>();
  const bag = (el: object) => {
    let b = own.get(el);
    if (!b) own.set(el, (b = { paused: true, currentTime: 0, duration: 180, readyState: 4, seeking: false, ended: false }));
    return b;
  };
  for (const k of ['paused', 'currentTime', 'duration', 'readyState', 'seeking', 'ended']) {
    Object.defineProperty(proto, k, { configurable: true, get(this: object) { return bag(this)[k]; }, set(this: object, v: unknown) { bag(this)[k] = v; } });
  }
  proto['play'] = async function (this: object) { bag(this)['paused'] = false; };
  proto['pause'] = function (this: object) { bag(this)['paused'] = true; };
  proto['load'] = () => {};
}

const props = {
  upNext: [], docked: false, canPrev: true, canNext: true, shuffle: false, repeat: 'off' as const,
  actions: { flags: {}, downloadState: 'idle' as const, downloadAvailable: true, onFeedback: vi.fn(), onDownload: vi.fn(), onDownloads: vi.fn() },
  onShuffle: vi.fn(), onRepeat: vi.fn(), onPrev: vi.fn(), onNext: vi.fn(), onListen: vi.fn(),
  onWheel: vi.fn(), onSelect: vi.fn(), onMenu: vi.fn(), onPickUpNext: vi.fn(),
};
/** A row with no YouTube id and no preview of its own: today that always costs a lookup. */
const song = (key: string): Playing => ({
  track: { key, title: `Song ${key}`, artist: 'A', provider: 'deezer', platform_id: key, url: null, duration: 180 } as unknown as Playing['track'],
  playback: { open: [], preview: null, embed: null } as unknown as Playing['playback'],
});
const settle = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); }); };

beforeEach(() => {
  recordingProbe.mockReset(); recordingUrl.mockReset();
  lookedUp.length = 0; held.clear(); readyUrls.clear(); sourceHints.clear(); answers.clear();
  stubMedia();
  const g = globalThis as unknown as Record<string, unknown>;
  g['fetch'] = vi.fn(async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(4)]) }) as unknown as Response);
  (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => LOCAL;
  (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  resetEngineForTests();
  setMixSlider(0);
  setLocalMix(true);
});
afterEach(() => { cleanup(); resetEngineForTests(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('offers search from the empty desktop strip and enables Play only when the queue is ready',()=>{
  const onMenu=vi.fn(), onPlayReady=vi.fn();
  const view=render(createElement(Player,{...props,playing:null,onMenu}));
  const panel=view.container.querySelector('.np--panel.is-empty')!;
  const play=panel.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!;
  expect(play.disabled).toBe(true);
  panel.querySelector<HTMLButtonElement>('.np__idle-search')!.click();
  expect(onMenu).toHaveBeenCalledOnce();
  view.rerender(createElement(Player,{...props,playing:null,onMenu,onPlayReady}));
  expect(play.disabled).toBe(false);
  play.click();
  expect(onPlayReady).toHaveBeenCalledOnce();
  expect(panel.querySelectorAll('audio')).toHaveLength(2);
});

it('advances once after a timed-out Docker lookup even with an unusable preview',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  const selection=song('timeout');
  selection.playback.preview='https://fixture.test/preview.mp3';
  answers.set('timeout','timeout');
  const onNext=vi.fn();
  render(createElement(Player,{...props,playing:selection,onNext,onPlayReady:vi.fn()}));
  await settle();
  expect(document.querySelector('button[aria-label="Play first ready song"]')).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(750);});
  expect(lookedUp).toEqual(['timeout','timeout']);
  expect(document.querySelector('button[aria-label="Play first ready song"]')).toBeTruthy();
  expect(onNext).not.toHaveBeenCalled();
  await act(async()=>{await vi.advanceTimersByTimeAsync(2500);});
  expect(onNext).toHaveBeenCalledOnce();
});

it.each([false,true])('retries a timed-out Docker pick in place and respects a yielded deck (%s)',async yielded=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  const selection=song('transient');
  answers.set('transient','timeout');
  const onNext=vi.fn();
  render(createElement(Player,{...props,playing:selection,onNext}));
  await settle();
  if(yielded)act(()=>{window.dispatchEvent(new Event('jplay-yield-playback'));});
  answers.set('transient',{id:'retrytrack1'});
  const url='https://music.youtube.com/watch?v=retrytrack1';
  held.add(url);
  await act(async()=>{await vi.advanceTimersByTimeAsync(750);});
  await settle();
  const a=document.querySelector('audio')!;
  expect(lookedUp).toEqual(['transient','transient']);
  expect(a.src).toContain(encodeURIComponent(url));
  expect(a.paused).toBe(yielded);
  expect(onNext).not.toHaveBeenCalled();
});

it('waits for the new A lookup after a miss, a held B, and a fresh A selection',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'phone'});
  const onNext=vi.fn();
  const view=render(createElement(Player,{...props,playing:song('lookup-A'),onNext,canAdvance:false}));
  await settle();
  const source='https://soundcloud.com/fixture/held-b';
  held.add(source);readyUrls.set('held-B',source);localLibrary.markReady(source);
  view.rerender(createElement(Player,{...props,playing:song('held-B'),onNext}));
  await settle();
  answers.set('lookup-A','hang');
  view.rerender(createElement(Player,{...props,playing:song('lookup-A'),onNext}));
  await settle();
  act(()=>vi.advanceTimersByTime(2000));
  expect(lookedUp).toEqual(['lookup-A','lookup-A']);
  expect(onNext).not.toHaveBeenCalled();
});

it.each(['repair','pause','replace','still held'])('rechecks a failed linked Docker range before retrying (%s)',async action=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'phone'});
  vi.stubGlobal('navigator',{userAgent:'Windows',maxTouchPoints:0});
  const source='https://soundcloud.com/fixture/'+encodeURIComponent(action),replacement='https://soundcloud.com/fixture/other';
  for(const [key,url] of [['broken',source],['replacement',replacement]] as const){
    held.add(url);readyUrls.set(key,url);localLibrary.markReady(url);
  }
  let confirm!:(missing:boolean)=>void;
  const check=vi.spyOn(localLibrary,'confirmMissing').mockImplementation(()=>new Promise(resolve=>{confirm=resolve;}));
  const invalidate=vi.spyOn(localLibrary,'invalidate').mockImplementation(url=>{readyUrls.delete('broken');held.delete(url);});
  const repair=vi.spyOn(localLibrary,'retry').mockImplementation(async url=>{
    held.add(url);readyUrls.set('broken',url);localLibrary.markReady(url);
  });
  const view=render(createElement(Player,{...props,playing:song('broken')}));
  await settle();
  const a=document.querySelector('audio')!;
  const play=vi.spyOn(a,'play');
  act(()=>{a.currentTime=4;a.dispatchEvent(new Event('playing'));a.dispatchEvent(new Event('error'));});
  expect(check).toHaveBeenCalledWith(source);
  if(action==='replace')view.rerender(createElement(Player,{...props,playing:song('replacement')}));
  if(action==='pause')act(()=>{window.dispatchEvent(new Event('jplay-yield-playback'));});
  await act(async()=>{confirm(action!=='still held');});
  await settle();
  if(action==='repair'){
    expect(invalidate).toHaveBeenCalledWith(source);
    expect(repair).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledOnce();
    expect(a.currentTime).toBe(4);
    expect(a.paused).toBe(false);
  }else{
    expect(invalidate).not.toHaveBeenCalled();
    expect(repair).not.toHaveBeenCalled();
    if(action==='pause')expect(a.paused).toBe(true);
    if(action==='replace')expect(a.src).toContain(encodeURIComponent(replacement));
  }
});

it('checks the exact authorized recording before using a stale hint or asking the catalog', async () => {
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  const selection=song('known-id');
  selection.track.title='#FreePretti';
  selection.track.artist='prettifun';
  const url='https://www.youtube.com/watch?v=dH7sgGK9gdM';
  sourceHints.set(selection.track.key,'https://soundcloud.com/fixture/stale');
  const ensure=vi.spyOn(localLibrary,'ensure');
  recordingProbe.mockImplementationOnce(async()=>{
    recordingUrl.mockReturnValue(url);
    localLibrary.markReady(url);
    return url;
  });
  render(createElement(Player,{...props,playing:selection}));
  await settle();
  expect(recordingProbe).toHaveBeenCalledOnce();
  expect(document.querySelector('audio')?.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(url));
  expect(lookedUp).toEqual([]);
  expect(ensure).not.toHaveBeenCalled();
});

function appleGuest(){
  vi.stubGlobal('navigator',{userAgent:'iPad',maxTouchPoints:5});
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  vi.spyOn(HTMLMediaElement.prototype,'canPlayType').mockReturnValue('probably');
  const list=['a1','a2','a3'].map(k=>{
    const url='https://soundcloud.com/fixture/'+k;
    held.add(url); readyUrls.set(k,url); localLibrary.markReady(url);
    return song(k);
  });
  return list;
}
it('reports Docker playback from the selected deck and recognizes progress without another playing event',async()=>{
  vi.useFakeTimers();
  const list=appleGuest(), onPausedChange=vi.fn();
  liveLog.clear();
  render(createElement(Player,{...props,playing:list[0]!,onPausedChange}));
  await settle();
  const a=document.querySelector('audio')!;
  const transitions=()=>liveLog.snapshot().filter(s=>/ playback (playing|buffering|paused|ended) /.test(s)).map(s=>s.slice(25));
  const emit=(type:string)=>act(()=>{a.dispatchEvent(new Event(type));});
  act(()=>{document.querySelectorAll('audio')[1]!.dispatchEvent(new Event('ended'));});
  emit('play');
  expect(transitions()).toEqual([]);
  emit('playing');
  expect(onPausedChange).toHaveBeenLastCalledWith(false);
  a.currentTime=2;
  emit('timeupdate');
  emit('waiting');
  emit('waiting');
  expect(onPausedChange).toHaveBeenLastCalledWith(true);
  a.currentTime=3;
  emit('timeupdate');
  expect(onPausedChange).toHaveBeenLastCalledWith(false);
  a.pause();
  emit('pause');
  emit('play');
  emit('waiting');
  emit('playing');
  a.currentTime=4;
  emit('timeupdate');
  act(()=>{vi.advanceTimersByTime(12000);});
  expect(a.paused).toBe(true);
  expect(onPausedChange).toHaveBeenLastCalledWith(true);
  await a.play();
  emit('playing');
  a.pause();
  Object.assign(a,{ended:true,currentTime:180});
  emit('pause');
  emit('ended');
  expect(transitions()).toEqual(['playback playing 0','playback buffering 2000','playback playing 3000',
    'playback paused 3000','playback playing 4000','playback ended 180000']);
});

it('advances across a suspended iPad page on one native source, preserving the relative clock', async()=>{
  liveLog.clear();
  const list=appleGuest();
  const request=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:3});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({durations:[12,13,14]})})));
  const adopted=vi.fn();
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  function Queue(){
    const [index,select]=useState(0);
    const upNext=list.slice(index+1).map(({track})=>({key:track.key,title:track.title,artist:'test',track}));
    return createElement(Player,{...props,readyTap,playing:list[index]!,upNext,onPickUpNext:(k:string)=>{
      readyTap.current?.(list.find(x=>x.track.key===k)!.track);
      adopted(k); select(list.findIndex(x=>x.track.key===k));
    }});
  }
  render(createElement(Queue));await settle();
  const a=document.querySelector('audio')!;
  const original=a.src;
  expect(original).toContain('/hub/apple-queue/');
  expect(request).toHaveBeenCalledWith('apple-queue',expect.objectContaining({urls:list.map(x=>readyUrls.get(x.track.key))}));
  const play=vi.spyOn(a,'play');
  act(()=>{a.dispatchEvent(new Event('playing'));});
  act(()=>{a.currentTime=27;a.dispatchEvent(new Event('timeupdate'));});
  await settle();
  expect(adopted).toHaveBeenCalledWith('a3');
  expect(a.src).toBe(original);expect(a.currentTime).toBe(27);
  expect(play).not.toHaveBeenCalled();
  expect(a.paused).toBe(false);
  act(()=>{a.pause();a.dispatchEvent(new Event('pause'));});
  expect(liveLog.snapshot().filter(s=>s.includes('playback paused')).map(s=>s.slice(25))).toEqual(['playback paused 2000']);
});
it.each(['iPhone','iPad'])('keeps Safari on the same playing element when the second song is the last on %s', async device=>{
  const list=appleGuest().slice(0,2);
  vi.stubGlobal('navigator',{userAgent:device,maxTouchPoints:5});
  const request=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:2});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({durations:[12,13]})})));
  function Queue(){
    const [index,select]=useState(0);
    const upNext=list.slice(index+1).map(({track})=>({key:track.key,title:track.title,artist:'test',track}));
    return createElement(Player,{...props,playing:list[index]!,upNext,canAdvance:index===0,
      onPickUpNext:(k:string)=>select(list.findIndex(x=>x.track.key===k))});
  }
  render(createElement(Queue));await settle();
  const a=document.querySelector('audio')!;
  const original=a.src;
  expect(original).toContain('/hub/apple-queue/');
  const play=vi.spyOn(a,'play'),pause=vi.spyOn(a,'pause');
  act(()=>{a.currentTime=12.25;a.dispatchEvent(new Event('timeupdate'));});
  await settle();
  expect(a.src).toBe(original);
  expect(a.currentTime).toBe(12.25);
  expect(play).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});

it.each(['transport','row'])('starts a native queue only on explicit %s resume of a restored Safari selection',async action=>{
  const [first,second]=appleGuest();
  const track=second!.track;
  const upNext=[{key:track.key,track,title:'next',artist:'test'}];
  const request=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:2});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({durations:[120,90]})})));
  const view=render(createElement(Player,{...props,playing:{...first!,restored:true,resumeAt:42},upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.paused).toBe(true);expect(request).not.toHaveBeenCalled();
  const play=vi.spyOn(a,'play');
  if(action==='row')view.rerender(createElement(Player,{...props,playing:first!,upNext}));
  else act(()=>document.querySelector<HTMLButtonElement>('.tbtn--main')!.click());
  await settle();
  expect(a.src).toContain('/hub/apple-queue/');
  expect(a.currentTime).toBe(42);expect(a.paused).toBe(false);
  expect(play).toHaveBeenCalledOnce();
});

it('adopts the current section on Safari wake even when a shorter valid timeline has finished polling',async()=>{
  const list=appleGuest();
  vi.mocked(HTMLMediaElement.prototype.canPlayType).mockImplementation(kind=>kind==='application/x-mpegURL'?'maybe':'');
  const request=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:2});
  const fetcher=vi.fn(async()=>({ok:true,json:async()=>({durations:[12,13]})}));
  vi.stubGlobal('fetch',fetcher);
  const adopted=vi.fn();
  const upNext=list.slice(1).map(({track})=>({key:track.key,title:track.title,artist:'test',track}));
  render(createElement(Player,{...props,playing:list[0]!,upNext,onPickUpNext:adopted}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(request).toHaveBeenCalledWith('apple-queue',expect.objectContaining({allowPrefix:true}));
  const original=a.src;
  expect(original).toContain('/hub/apple-queue/');
  fetcher.mockClear();
  act(()=>{a.currentTime=20;window.dispatchEvent(new Event('pageshow'));});
  await settle();
  expect(adopted).toHaveBeenCalledWith('a2');
  expect(fetcher).not.toHaveBeenCalled();
  expect(a.src).toBe(original);
});

function ipadQueue() {
  const list=appleGuest();
  const upNext=list.slice(1).map(({track})=>({key:track.key,track,title:track.title,artist:'test'}));
  const register=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:3});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({durations:[12,13,14]})})));
  return {list,upNext,register};
}

it.each(['tap','transport'])('reuses a buffered iPad section for a %s without opening another playlist',async how=>{
  const {list,upNext,register}=ipadQueue();
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const view=render(createElement(Player,{...props,readyTap,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!, original=a.src, play=vi.spyOn(a,'play');
  Object.defineProperty(a,'buffered',{configurable:true,value:{length:1,start:()=>0,end:()=>18}});
  expect(original).toContain('/hub/apple-queue/');
  a.currentTime=4;
  if (how==='tap') readyTap.current!(list[1]!.track);
  view.rerender(createElement(Player,{...props,readyTap,playing:list[1]!,upNext:upNext.slice(1)}));
  await settle();
  expect(a.currentTime).toBe(12);
  expect(a.src).toBe(original);
  expect(play).not.toHaveBeenCalled();
  expect(register).toHaveBeenCalledTimes(1);
  // The third section has a known duration but none of its bytes are here.
  readyTap.current!(list[2]!.track);
  expect(a.src).not.toBe(original);
  expect(play).toHaveBeenCalledOnce();
});

it.each(['silent','premature end','paused'])('protects the second iPad section after a healthy first song (%s)',async action=>{
  vi.useFakeTimers();
  const {list,upNext}=ipadQueue();
  const next=vi.fn(), picked=vi.fn();
  function Queue(){
    const [index,setIndex]=useState(0);
    return createElement(Player,{...props,playing:list[index]!,upNext:upNext.slice(index),onNext:next,
      onPickUpNext:(key:string)=>{picked(key);setIndex(list.findIndex(row=>row.track.key===key));}});
  }
  render(createElement(Queue));
  await settle();
  const a=document.querySelector('audio')!,original=a.src,play=vi.spyOn(a,'play');
  act(()=>{a.currentTime=8;vi.advanceTimersByTime(8000);});
  act(()=>{
    a.currentTime=12;
    if(action==='premature end'){
      Object.assign(a,{ended:true,paused:true});
      a.dispatchEvent(new Event('pause'));
      a.dispatchEvent(new Event('ended'));
    }else if(action==='paused'){
      a.dispatchEvent(new Event('timeupdate'));
      a.pause();
      a.dispatchEvent(new Event('pause'));
    }
  });
  // A suspended page can lose both the section transition and waiting.
  if(action!=='premature end')act(()=>vi.advanceTimersByTime(17000));
  await settle();
  expect(picked.mock.calls).toEqual([['a2']]);
  expect(next).not.toHaveBeenCalled();
  if(action==='paused'){
    expect(a.paused).toBe(true);
    expect(a.src).toBe(original);
    expect(play).not.toHaveBeenCalled();
  }else{
    expect(a.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(readyUrls.get('a2')!)+'&apple=1');
    expect(a.paused).toBe(false);
    expect(play).toHaveBeenCalledOnce();
  }
});

it('opens a single ready file on the original iPad tap even with an empty prior projection',async()=>{
  const list=appleGuest();
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const view=render(createElement(Player,{...props,readyTap,playing:null,upNext:[]}));
  const a=document.querySelector('audio')!;
  const play=vi.spyOn(a,'play');
  readyTap.current!(list[0]!.track);
  expect(play).toHaveBeenCalledOnce();
  const src=a.getAttribute('src');
  expect(src).toMatch(/^\/local-audio\?/);
  view.rerender(createElement(Player,{...props,readyTap,playing:list[0]!,upNext:[]}));
  await settle();
  expect(a.getAttribute('src')).toBe(src);
  expect(play).toHaveBeenCalledOnce();
});

it('starts the iPad guest playlist inside the blue row tap, before rendering a large queue',async()=>{
  const {list,upNext,register}=ipadQueue();
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const view=render(createElement(Player,{...props,readyTap,playing:null,upNext}));
  const a=document.querySelector('audio')!;
  const play=vi.spyOn(a,'play');
  readyTap.current!(list[0]!.track);
  expect(play).toHaveBeenCalledOnce();
  const src=a.getAttribute('src');
  expect(src).toMatch(/^\/hub\/apple-queue\/[a-f0-9]{32}\/queue\.m3u8$/);
  view.rerender(createElement(Player,{...props,readyTap,playing:list[0]!,upNext}));
  await settle();
  expect(register).toHaveBeenCalledWith('apple-queue',expect.objectContaining({id:src!.split('/')[3]}));
  expect(a.getAttribute('src')).toBe(src);
  expect(play).toHaveBeenCalledOnce();
});

it.each(['waiting','playing'])('recovers a guest playlist stuck at 0 after %s with the same held song',async event=>{
  vi.useFakeTimers();
  const {list,upNext,register}=ipadQueue();
  if(event==='waiting')register.mockReturnValue(new Promise(()=>{}));
  const view=render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.src).toContain('/hub/apple-queue/');
  const play=vi.spyOn(a,'play');
  for(let i=0;i<4;i++)act(()=>{a.dispatchEvent(new Event(event));vi.advanceTimersByTime(2000);});
  await settle();
  expect(a.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(readyUrls.get('a1')!)+'&apple=1');
  expect(play).toHaveBeenCalledOnce();
  expect(a.paused).toBe(false);
  expect(lookedUp).toEqual([]);
  view.rerender(createElement(Player,{...props,playing:list[1]!,upNext:upNext.slice(1)}));
  await settle();
  expect(a.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(readyUrls.get('a2')!)+'&apple=1');
  expect(register).toHaveBeenCalledOnce();
});

it.each(['pause','progress','replace'])('never reopens an obsolete or advancing iPad playlist after %s',async action=>{
  vi.useFakeTimers();
  const {list,upNext}=ipadQueue();
  const view=render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  if(action==='pause')act(()=>document.querySelector<HTMLButtonElement>('.tbtn--main')!.click());
  if(action==='replace')view.rerender(createElement(Player,{...props,playing:list[2]!,upNext:[]}));
  const src=a.src,play=vi.spyOn(a,'play');
  // A backgrounded Safari deck can advance without sending timeupdate.
  if(action!=='pause')a.currentTime=7;
  act(()=>vi.advanceTimersByTime(9000));
  await settle();
  expect(a.src).toBe(src);
  expect(play).not.toHaveBeenCalled();
  expect(a.paused).toBe(action==='pause');
});

it.each(['timestamp','seek'])('recovers an iPad playlist when only a %s moves the clock',async action=>{
  vi.useFakeTimers();
  const {list,upNext}=ipadQueue();
  render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.src).toContain('/hub/apple-queue/');
  act(()=>{
    a.currentTime=action==='timestamp'?0.056:4;
    if(action==='seek')a.dispatchEvent(new Event('seeked'));
    a.dispatchEvent(new Event('timeupdate'));
    vi.advanceTimersByTime(10000);
  });
  await settle();
  expect(a.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(readyUrls.get('a1')!)+'&apple=1');
  expect(lookedUp).toEqual([]);
});

it('bypasses a stalled native iPad playlist and range probe on the same deck in under eight seconds',async()=>{
  vi.useFakeTimers();
  const {list,upNext,register}=ipadQueue();
  const fetcher=vi.fn(async(url:string)=>url.startsWith('/local-audio?')
    ? new Response('fixture',{headers:{'Content-Type':'audio/mp4'}})
    : new Response(JSON.stringify({durations:[12,13,14]})));
  vi.stubGlobal('fetch',fetcher);
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:held-only');
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  const view=render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.src).toContain('/hub/apple-queue/');
  Object.defineProperty(a,'readyState',{configurable:true,value:0});
  await act(async()=>vi.advanceTimersByTimeAsync(4000).then(()=>{}));
  expect(a.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(readyUrls.get('a1')!)+'&apple=1');
  await act(async()=>vi.advanceTimersByTimeAsync(3600).then(()=>{}));
  expect(a.getAttribute('src')).toBe('blob:held-only');
  expect(a.paused).toBe(false);
  expect(register).toHaveBeenCalledOnce();
  expect(lookedUp).toEqual([]);
  expect(fetcher.mock.calls.filter(([url])=>url.startsWith('/local-audio?'))).toHaveLength(1);
  view.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:held-only');
});

it('lets a genuinely late iPad start cross the first second at the deadline',async()=>{
  vi.useFakeTimers();
  const {list,upNext}=ipadQueue();
  render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!,src=a.src;
  act(()=>{
    a.currentTime=0.056;
    vi.advanceTimersByTime(8000);
    a.currentTime=1.3;
    vi.advanceTimersByTime(2000);
  });
  await settle();
  expect(a.src).toBe(src);
});

it.each(['transport','row'])('keeps a guest on the direct file when Safari requires a second %s tap after a playlist failure',async action=>{
  const {list,upNext,register}=ipadQueue();
  register.mockRejectedValue(Error('busy'));
  const proto=HTMLMediaElement.prototype;
  const play=vi.spyOn(proto,'play').mockResolvedValueOnce()
    .mockRejectedValueOnce(new DOMException('Tap required','NotAllowedError'));
  const view=render(createElement(Player,{...props,playing:list[0]!,upNext}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.paused).toBe(true);
  expect(a.src).toContain('/local-audio?');
  if(action==='row')view.rerender(createElement(Player,{...props,playing:{...list[0]!},upNext}));
  else act(()=>document.querySelector<HTMLButtonElement>('.tbtn--main')!.click());
  await settle();
  expect(register).toHaveBeenCalledOnce();
  expect(a.src).toContain('/local-audio?');
  expect(a.paused).toBe(false);
  expect(play).toHaveBeenCalledTimes(3);
});

it('uses a fresh direct file on the next tap after the native queue needs a new gesture',async()=>{
  const list=appleGuest();
  const register=vi.spyOn(bridge,'hubRequest').mockResolvedValue({count:2});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({durations:[12,13]})})));
  vi.spyOn(HTMLMediaElement.prototype,'play').mockRejectedValueOnce(new DOMException('Blocked','NotAllowedError'));
  const track=list[1]!.track;
  render(createElement(Player,{...props,playing:list[0]!,upNext:[{key:track.key,track,title:'next',artist:'test'}]}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.paused).toBe(true);
  expect(document.body.textContent).toContain('Tap Play to start listening.');
  act(()=>document.querySelector<HTMLButtonElement>('.tbtn--main')!.click());
  await settle();
  expect(register).toHaveBeenCalledOnce();
  expect(a.src).toContain('/local-audio?');
  expect(a.paused).toBe(false);
});

it('falls back to the held range file on refused iOS playlist registration',async()=>{
  const list=appleGuest();
  vi.spyOn(bridge,'hubRequest').mockRejectedValue(Error('busy'));
  const track=list[1]!.track;
  render(createElement(Player,{...props,playing:list[0]!,upNext:[{key:track.key,track,title:'next',artist:'test'}]}));
  await settle();
  const a=document.querySelector('audio')!;
  expect(a.src).toContain('/local-audio?');expect(a.paused).toBe(false);
});

it.each([false,true])('starts a prepared desktop selection inside the press, with no second play after render (Docker %s)', async docker => {
  vi.stubGlobal('AirwaveNative',{docker,localRanges:true});
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const first = song('desktop-first'), next = song('desktop-next');
  for (const item of [first,next]) {
    const source = 'https://soundcloud.com/fixture/' + item.track.key;
    held.add(source); readyUrls.set(item.track.key,source); localLibrary.markReady(source);
  }
  const upNext = [{key:next.track.key,title:next.track.title,artist:'A',track:next.track}];
  const view=render(createElement(Player,{...props,readyTap,playing:first,upNext}));
  await settle();
  const [a,b] = [...document.querySelectorAll('audio')] as [HTMLAudioElement, HTMLAudioElement];
  const original = b.src;
  expect(original).toContain('desktop-next');
  const play = vi.spyOn(b,'play'), load = vi.spyOn(b,'load');
  act(() => {
    readyTap.current!(next.track);
    expect(play).toHaveBeenCalledOnce();
    expect(a.paused).toBe(true);
    view.rerender(createElement(Player,{...props,readyTap,playing:next}));
  });
  await settle();
  expect(b.src).toBe(original);
  expect(b.paused).toBe(false);
  expect(play).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
});

it('starts a blue iPad row before rendering its selection and adopts the one play request', async () => {
  vi.stubGlobal('navigator',{userAgent:'iPad',maxTouchPoints:5});
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const next=song('first-touch');
  const source='https://soundcloud.com/fixture/touch';
  held.add(source);readyUrls.set(next.track.key,source);localLibrary.markReady(source);
  const view=render(createElement(Player,{...props,readyTap,playing:null}));
  const a=document.querySelector('audio')!;
  const play=vi.spyOn(a,'play');
  readyTap.current!(next.track);
  expect(play).toHaveBeenCalledOnce();
  expect(a.src).toContain('&apple=1');
  const original=a.src;
  view.rerender(createElement(Player,{...props,readyTap,playing:next}));
  await settle();
  expect(a.src).toBe(original);
  expect(play).toHaveBeenCalledOnce();
  expect(a.paused).toBe(false);
  expect(lookedUp).toHaveLength(0);
});

it('reopens the second range when Safari reports failure without pausing, and cancels work on a new selection', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator',{userAgent:'iPad',maxTouchPoints:5});
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  for (const key of ['one','two','three']) {
    const url='https://soundcloud.com/fixture/'+key;
    held.add(url);readyUrls.set(key,url);localLibrary.markReady(url);
  }
  const view=render(createElement(Player,{...props,playing:song('one')}));
  const a=document.querySelector('audio')!;
  const load=vi.spyOn(a,'load'), play=vi.spyOn(a,'play');
  view.rerender(createElement(Player,{...props,playing:song('two')}));
  act(()=>{a.dispatchEvent(new Event('play'));a.dispatchEvent(new Event('error'));});
  expect(a.paused).toBe(false);
  act(()=>{vi.advanceTimersByTime(800);});
  expect(load).toHaveBeenCalledOnce();
  expect(play).toHaveBeenCalledTimes(2);
  expect(a.src).toContain(encodeURIComponent(readyUrls.get('two')!));
  act(()=>{a.dispatchEvent(new Event('playing'));a.dispatchEvent(new Event('error'));});
  view.rerender(createElement(Player,{...props,playing:song('three')}));
  act(()=>{a.dispatchEvent(new Event('playing'));vi.advanceTimersByTime(3000);});
  expect(load).toHaveBeenCalledOnce();
  expect(play).toHaveBeenCalledTimes(3);
  expect(a.src).toContain(encodeURIComponent(readyUrls.get('three')!));
});

it('an iPad in desktop mode can tap the same paused or blocked song and resume within the gesture', async()=>{
  vi.stubGlobal('navigator',{userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/17.0 Safari',maxTouchPoints:5});
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true,hubMode:'guest'});
  const key='ipad-restored', source='https://soundcloud.com/artist/ipad-restored';
  held.add(source);readyUrls.set(key,source);localLibrary.markReady(source);
  let tap!:()=>void;
  function Queue(){
    const [selection,setSelection]=useState<Playing>({...song(key),restored:true,resumeAt:42});
    tap=()=>mediaAction(()=>setSelection(song(key)));
    return createElement(Player,{...props,playing:selection});
  }
  render(createElement(Queue));
  await settle();
  const deck=document.querySelector<HTMLAudioElement>('[data-deck="a"]')!;
  expect(deck.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(source)+'&apple=1');
  expect(deck.paused).toBe(true);
  expect(deck.currentTime).toBe(42);
  const play=vi.spyOn(deck,'play').mockRejectedValueOnce(new DOMException('Blocked','NotAllowedError'));
  act(()=>{tap();expect(play).toHaveBeenCalledTimes(1);});
  await settle();
  expect(deck.paused).toBe(true);
  act(()=>{tap();expect(play).toHaveBeenCalledTimes(2);});
  await settle();
  expect(deck.currentTime).toBe(42);
  expect(deck.paused).toBe(false);
  act(()=>tap());
  expect(play).toHaveBeenCalledTimes(2);
  expect(lookedUp).toEqual([]);
});

it('advances a hidden iPhone page on the existing audio element and respects a one-time repeat before shuffle', async () => {
  const audioSession={type:'auto'};
  vi.stubGlobal('navigator',{userAgent:'iPhone',maxTouchPoints:5,audioSession});
  vi.stubGlobal('AirwaveNative',{docker:true,localRanges:true});
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
  const first='https://music.youtube.com/watch?v=fixture0010', next='https://music.youtube.com/watch?v=fixture0020';
  for (const [key,source] of [['first',first],['shuffled',next]] as const) {
    held.add(source); readyUrls.set(key,source); localLibrary.markReady(source);
  }
  const advance=vi.fn();
  function Queue(){
    const [key,setKey]=useState('first');
    const [repeat,setRepeat]=useState<'once'|'off'>('once');
    return createElement(Player,{...props,playing:song(key),shuffle:true,repeat,
      onRepeatConsumed:()=>setRepeat('off'),onNext:()=>{advance();setKey('shuffled');},
      upNext:key==='first'?[{key:'shuffled',title:'Shuffled',artist:'Fixture',track:song('shuffled').track}]:[],
    });
  }
  try {
    render(createElement(Queue));
    await settle();
    const deck=document.querySelector('audio')!;
    expect(deck.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(first)+'&apple=1');
    expect(audioSession.type).toBe('playback');
    act(()=>{deck.dispatchEvent(new Event('ended'));});
    expect(advance).not.toHaveBeenCalled();
    act(()=>{deck.dispatchEvent(new Event('play'));});
    expect(fetch).toHaveBeenCalledWith('/local-audio?u='+encodeURIComponent(next)+'&apple=1',expect.objectContaining({method:'HEAD'}));
    act(()=>{
      deck.dispatchEvent(new Event('ended'));
      // No timers or later React turn are needed to start the next track.
      expect(deck.getAttribute('src')).toBe('/local-audio?u='+encodeURIComponent(next)+'&apple=1');
    });
    expect(document.querySelector('audio')).toBe(deck);
    expect(advance).toHaveBeenCalledOnce();
    expect(deck.paused).toBe(false);
    expect(lookedUp).toEqual([]);
  } finally { Reflect.deleteProperty(document,'visibilityState'); }
});

it('plays the file the queue already holds without asking any source for it again', async () => {
  readyUrls.set('one', SRC);
  held.add(SRC);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  expect(lookedUp, 'a song already on disk was looked up again').toEqual([]);
  const deck = document.querySelector('audio');
  expect(deck?.getAttribute('src')).toBe(LOCAL);
});

it('uses a previously verified link after cold start before the background poll marks it ready', async () => {
  sourceHints.set('one', SRC);
  held.add(SRC);
  render(createElement(Player, { ...props, playing: song('one') }));
  await settle();
  await settle();
  expect(lookedUp, 'a known local link must not trigger another catalog search').toEqual([]);
  expect(document.querySelector('audio')?.getAttribute('src')).toBe(LOCAL);
});

it('starts a held song from its own link without waiting for the catalogue lookup', async () => {
  const original = 'https://soundcloud.com/qa-artist/held-song';
  held.add(original);
  answers.set('cold-direct', 'hang');
  const playing = song('cold-direct');
  playing.track = { ...playing.track, provider: 'soundcloud', url: original };
  render(createElement(Player, { ...props, playing }));
  await settle(); await settle(); await settle();
  expect(document.querySelector('audio')?.getAttribute('src'), 'a file in the cache waited on a lookup that never answered').toBe(LOCAL);
});

it('falls back to the catalogue when the song own link holds no file', async () => {
  // The link may be dead, private or simply never downloaded. A guess from the track must never
  // outrank the resolved recording, or the song is stranded on a URL nothing can play.
  const dead = 'https://soundcloud.com/qa-artist/removed-song';
  answers.set('cold-fallback', { id: 'dQw4w9WgXcQ' });
  held.add(SRC);
  const playing = song('cold-fallback');
  playing.track = { ...playing.track, provider: 'soundcloud', url: dead };
  render(createElement(Player, { ...props, playing }));
  await settle(); await settle(); await settle();
  expect(lookedUp, 'an unheld link must still be resolved').toContain('cold-fallback');
  expect(document.querySelector('audio')?.getAttribute('src'), 'the player stayed on a link with no file').toBe(LOCAL);
});

it('still resolves a song the queue has no file for', async () => {
  render(createElement(Player, { ...props, playing: song('two') }));
  await settle();
  expect(lookedUp).toContain('two');
});

it.each([[false,false],[true,false],[true,true]] as const)('keeps the audible deck through 16 uncued skips (Docker %s, pause %s)', async (docker,pause) => {
  vi.stubGlobal('AirwaveNative',{docker,localRanges:true});
  const readyTap:{current:null|((t:Playing['track'])=>void)}={current:null};
  const list=Array.from({length:17},(_,i)=>song('burst-'+i));
  for (const item of list) {
    const source='https://soundcloud.com/fixture/'+item.track.key;
    held.add(source); readyUrls.set(item.track.key,source); localLibrary.markReady(source);
  }
  const view=render(createElement(Player,{...props,readyTap,playing:list[0]!}));
  await settle();
  const [a,b]=[...document.querySelectorAll('audio')] as [HTMLAudioElement,HTMLAudioElement];
  const original=a.src;
  Object.assign(b,{readyState:0});
  for (const playing of list.slice(1)) {
    act(()=>{readyTap.current!(playing.track);view.rerender(createElement(Player,{...props,readyTap,playing}));});
    await settle();
    expect(a.paused).toBe(false);
    expect(a.src).toBe(original);
    expect(b.src).toContain(playing.track.key);
  }
  act(()=>{b.dispatchEvent(new Event('play'));b.dispatchEvent(new Event('playing'));});
  expect(a.paused).toBe(false);
  if (pause) {
    act(()=>view.getByRole('button',{name:'Pause'}).click());
    expect(a.paused).toBe(true);
    expect(b.paused).toBe(true);
    return;
  }
  Object.assign(b,{readyState:4});
  act(()=>{b.dispatchEvent(new Event('playing'));});
  expect(a.paused).toBe(true);
  expect(b.paused).toBe(false);
});

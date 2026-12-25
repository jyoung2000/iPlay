// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { rangePlayback } from './range-playback';
import { liveLog } from './diagnostics';

function stalledDeck() {
  vi.useFakeTimers();
  const deck = Object.assign(new EventTarget(), {
    paused:false, ended:false, currentTime:28, error:null, readyState:0, seeking:false,
    play:vi.fn(async () => {}), pause:vi.fn(), load:vi.fn(() => { deck.currentTime=0; }),
  });
  const ui = {loading:vi.fn(), progressed:vi.fn(), stopped:vi.fn()};
  const playback = rangePlayback(deck as unknown as HTMLAudioElement, ui);
  return {deck, ui, playback};
}
afterEach(() => { liveLog.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function appleFile(){
  const {deck,playback,ui}=stalledDeck();
  deck.currentTime=0;
  vi.stubGlobal('navigator',{userAgent:'iPad',maxTouchPoints:5});
  const src='/local-audio?u=private%3Afixture&apple=1';
  const element=Object.assign(deck,{src,getAttribute:()=>element.src as string});
  const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test-only');
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  const request=vi.fn();
  vi.stubGlobal('fetch',request);
  return {element,playback,ui,create,revoke,request,src};
}

it('changes transport after a stalled iPad probe, reusing the same held file and revoking it on disposal',async()=>{
  const {element,playback,create,revoke,request,src}=appleFile();
  request.mockResolvedValue(new Response('fixture',{headers:{'content-type':'audio/mp4'}}));
  playback.play();
  await vi.advanceTimersByTimeAsync(3600);
  expect(request).toHaveBeenCalledWith(src,expect.objectContaining({mode:'same-origin',credentials:'same-origin',redirect:'error'}));
  expect(create).toHaveBeenCalledOnce();
  expect(element.src).toBe('blob:test-only');
  expect(element.play).toHaveBeenCalledTimes(2);
  element.currentTime=2;
  element.dispatchEvent(new Event('timeupdate'));
  await vi.advanceTimersByTimeAsync(16000);
  expect(request).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled();
  playback.dispose();
  expect(revoke).toHaveBeenCalledWith('blob:test-only');
  expect(liveLog.snapshot().join(' ')).not.toMatch(/fixture|private/);
});

it.each(['partial','large','html'])('rejects %s iPad responses and keeps the original retry budget',async kind=>{
  const {element,playback,create,request,ui}=appleFile();
  request.mockResolvedValue(new Response('fake',{status:kind==='partial'?206:200,headers:{
    'Content-Type':kind==='html'?'text/html':'audio/mp4','Content-Length':kind==='large'?'99999999':'4',
  }}));
  playback.play();
  await vi.advanceTimersByTimeAsync(40000);
  expect(create).not.toHaveBeenCalled();
  expect(element.src).toContain('&jp_retry=');
  expect(request).toHaveBeenCalledOnce();
  expect(ui.stopped).toHaveBeenCalledOnce();
  playback.dispose();
});

it.each(['replaced','recovered','paused'])('never overrides a %s iPad request with a late memory file',async kind=>{
  const {element,playback,create,request,ui}=appleFile();
  let answer!:(r:Response)=>void;
  request.mockImplementation(()=>new Promise<Response>(resolve=>{answer=resolve;}));
  playback.play();
  await vi.advanceTimersByTimeAsync(3600);
  if(kind==='replaced'){
    playback.dispose();
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
  }else if(kind==='paused'){
    element.paused=true;
    playback.pause();
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
  }else element.currentTime=2;
  answer(new Response('fixture',{headers:{'content-type':'audio/mp4'}}));
  await vi.advanceTimersByTimeAsync(20000);
  expect(create).not.toHaveBeenCalled();
  expect(element.play).toHaveBeenCalledOnce();
  expect(ui.progressed).toHaveBeenCalledTimes(kind==='recovered'?1:0);
  if(kind==='recovered'){
    playback.waiting();
    vi.advanceTimersByTime(11000);
    expect(element.play).toHaveBeenCalledTimes(2);
  }
  playback.dispose();
});

it('retries a failed Safari range with a new request URL without changing the library key', () => {
  const {deck,playback} = stalledDeck();
  const src='/local-audio?u=local%3A%23track%26part%3D1&apple=1';
  const element=Object.assign(deck,{src,getAttribute:()=>element.src as string});
  playback.play();
  vi.advanceTimersByTime(11500);
  const retry=element.src;
  expect(retry).toMatch(/&jp_retry=\d+&apple=1$/);
  vi.advanceTimersByTime(13000);
  expect(element.src).not.toEqual(retry);
  expect(element.src.replace(/&jp_retry=\d+/,'')).toBe(src);
  playback.cancel();
});

it('recovers a stalled playhead, keeping its position and stopping retries after progress', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  playback.waiting();
  vi.advanceTimersByTime(11000);
  expect(deck.load).toHaveBeenCalledOnce();
  deck.dispatchEvent(new Event('loadedmetadata'));
  expect(deck.currentTime).toBe(28);
  playback.playing();
  deck.currentTime=29;
  deck.dispatchEvent(new Event('timeupdate'));
  vi.advanceTimersByTime(60000);
  expect(ui.progressed).toHaveBeenCalledOnce();
  expect(deck.play).toHaveBeenCalledTimes(2);
  expect(ui.stopped).not.toHaveBeenCalled();
});

it('bounds false playing events at zero even when WebKit sends no waiting event', () => {
  const {deck,ui,playback} = stalledDeck();
  deck.currentTime=0;
  deck.play.mockImplementation(async () => { playback.playing(); });
  playback.play();
  for (let second=0;second<40;second++) {
    playback.playing();
    deck.dispatchEvent(new Event('timeupdate'));
    vi.advanceTimersByTime(1000);
  }
  expect(deck.play).toHaveBeenCalledTimes(3);
  expect(deck.load).toHaveBeenCalledTimes(2);
  expect(ui.stopped).toHaveBeenCalledOnce();
  expect(liveLog.snapshot().filter(s=>s.includes('playback timeout'))).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a late start that advances before the scheduled retry', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  vi.advanceTimersByTime(10200);
  playback.playing();
  deck.currentTime=28.4;
  vi.advanceTimersByTime(20000);
  expect(ui.progressed).toHaveBeenCalledOnce();
  expect(deck.load).not.toHaveBeenCalled();
  expect(ui.stopped).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not mistake the audio file initial timestamp for a successful start', () => {
  const {deck,ui,playback}=stalledDeck();
  deck.currentTime=0;
  playback.play();
  deck.currentTime=0.046;
  deck.dispatchEvent(new Event('timeupdate'));
  vi.advanceTimersByTime(11000);
  expect(deck.load).toHaveBeenCalledOnce();
  expect(ui.stopped).not.toHaveBeenCalled();
  playback.cancel();
});

it('a restored or manually sought timestamp alone is not proof of progress', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  deck.seeking=true;
  deck.currentTime=75;
  deck.dispatchEvent(new Event('seeking'));
  deck.dispatchEvent(new Event('timeupdate'));
  deck.seeking=false;
  deck.dispatchEvent(new Event('seeked'));
  playback.playing();
  vi.advanceTimersByTime(11000);
  expect(deck.play).toHaveBeenCalledTimes(2);
  deck.dispatchEvent(new Event('loadedmetadata'));
  expect(deck.currentTime).toBe(75);
  playback.playing();
  vi.advanceTimersByTime(30000);
  expect(ui.stopped).toHaveBeenCalledOnce();
});

it('grants a fresh retry budget only after actual progress', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  vi.advanceTimersByTime(23500);
  expect(deck.play).toHaveBeenCalledTimes(3);
  deck.dispatchEvent(new Event('loadedmetadata'));
  playback.playing();
  deck.currentTime=29;
  deck.dispatchEvent(new Event('timeupdate'));
  playback.waiting();
  vi.advanceTimersByTime(11000);
  expect(deck.play).toHaveBeenCalledTimes(4);
  expect(ui.stopped).not.toHaveBeenCalled();
  playback.cancel();
  deck.dispatchEvent(new Event('loadedmetadata'));
  expect(deck.currentTime).toBe(0);
  playback.playing();
  vi.advanceTimersByTime(60000);
  expect(deck.play).toHaveBeenCalledTimes(4);
});

it('settles an interrupted start and discards late aborts after a selection change', async () => {
  const {deck,ui,playback} = stalledDeck();
  deck.paused=true;
  deck.play.mockRejectedValue(new DOMException('Interrupted','AbortError'));
  playback.play();
  await vi.advanceTimersByTimeAsync(20000);
  expect(ui.stopped).toHaveBeenCalledWith(expect.stringContaining('Tap Play'));
  playback.play();
  playback.cancel();
  await vi.advanceTimersByTimeAsync(20000);
  expect(ui.stopped).toHaveBeenCalledOnce();
  expect(deck.play).toHaveBeenCalledTimes(2);
});

it('bounds repeated failures and keeps an explicit retry available', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  vi.advanceTimersByTime(60000);
  expect(deck.play).toHaveBeenCalledTimes(3);
  expect(ui.stopped).toHaveBeenCalledOnce();
  playback.play();
  expect(deck.play).toHaveBeenCalledTimes(4);
  playback.cancel();
  vi.advanceTimersByTime(60000);
  expect(deck.play).toHaveBeenCalledTimes(4);
});

it('waits for a gesture after autoplay denial and respects a subsequent pause', async () => {
  const {deck,ui,playback} = stalledDeck();
  deck.play.mockRejectedValueOnce(new DOMException('Blocked','NotAllowedError'));
  playback.play();
  await vi.advanceTimersByTimeAsync(30000);
  expect(ui.stopped).toHaveBeenCalledWith(expect.stringContaining('Tap Play'));
  expect(deck.play).toHaveBeenCalledOnce();
  playback.play();
  deck.paused=true;
  playback.pause();
  vi.advanceTimersByTime(60000);
  expect(deck.play).toHaveBeenCalledTimes(2);
});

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
  const ui = {loading:vi.fn(), stopped:vi.fn()};
  const playback = rangePlayback(deck as unknown as HTMLAudioElement, ui);
  return {deck, ui, playback};
}
afterEach(() => { liveLog.clear(); vi.useRealTimers(); });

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
  expect(deck.load).not.toHaveBeenCalled();
  expect(ui.stopped).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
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

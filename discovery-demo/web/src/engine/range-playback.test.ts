// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { rangePlayback } from './range-playback';

function stalledDeck() {
  vi.useFakeTimers();
  const deck = Object.assign(new EventTarget(), {
    paused:false, ended:false, currentTime:28, error:null,
    play:vi.fn(async () => {}), pause:vi.fn(), load:vi.fn(() => { deck.currentTime=0; }),
  });
  const ui = {loading:vi.fn(), stopped:vi.fn()};
  const playback = rangePlayback(deck as unknown as HTMLAudioElement, ui);
  return {deck, ui, playback};
}
afterEach(() => vi.useRealTimers());

it('recovers a stalled playhead, keeping its position and stopping retries after progress', () => {
  const {deck,ui,playback} = stalledDeck();
  playback.play();
  playback.waiting();
  vi.advanceTimersByTime(11000);
  expect(deck.load).toHaveBeenCalledOnce();
  deck.dispatchEvent(new Event('loadedmetadata'));
  expect(deck.currentTime).toBe(28);
  playback.playing();
  vi.advanceTimersByTime(60000);
  expect(deck.play).toHaveBeenCalledTimes(2);
  expect(ui.stopped).not.toHaveBeenCalled();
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

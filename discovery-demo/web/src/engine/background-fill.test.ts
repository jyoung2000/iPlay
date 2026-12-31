import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { BackgroundFill } from './background-fill';

const list = [{ key: 'new', title: 'new' }] as Track[];

function scenario() {
  let notify = () => {};
  const queue = {
    backgroundQueue: vi.fn(),
    hasWork: vi.fn(() => false),
    needsMoreCandidates: vi.fn((tracks: readonly Track[]) => !!tracks.length),
    subscribe: (fn: () => void) => { notify = fn; return () => { notify = () => {}; }; },
  };
  const refill = vi.fn(async () => ({}));
  const report = vi.fn();
  const fill = new BackgroundFill(queue, 100, refill, report);
  return { fill, queue, refill, report, emit: () => notify() };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('replenishes Discover on Android Auto with a ten-song preload limit and stops when supplied', async () => {
  let short = true;
  const refill = vi.fn(async () => { short = false; });
  const loader = { backgroundQueue: vi.fn(), hasWork: () => false, subscribe: () => () => {},
    mayFill: (minimum: number) => minimum <= 10, needsMoreCandidates: () => false };
  const fill = new BackgroundFill(loader, 100, refill, vi.fn(), () => new Set(), () => short);
  fill.commit(list);
  await vi.advanceTimersByTimeAsync(5000);
  expect(refill).not.toHaveBeenCalled();
  fill.visibility(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refill).toHaveBeenCalledOnce();
  expect(loader.backgroundQueue).toHaveBeenLastCalledWith(list);
  fill.dispose();
});

it('keeps a partial batch after dismissal, then stops when the target is met', async () => {
  const { fill, queue, report, refill, emit } = scenario();
  fill.discovery(true);
  fill.commit(list);
  fill.visibility(true);
  expect(queue.backgroundQueue).toHaveBeenLastCalledWith(list);
  expect(report).toHaveBeenLastCalledWith(true, false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(refill).not.toHaveBeenCalled();
  fill.discovery(false);
  expect(report).toHaveBeenLastCalledWith(false, true);
  for (let i = 0; i < 10; i++) emit();
  await vi.advanceTimersByTimeAsync(3000);
  expect(refill).toHaveBeenCalledOnce();
  fill.discovery(true);
  queue.needsMoreCandidates.mockReturnValue(false);
  queue.hasWork.mockReturnValue(true);
  fill.discovery(false);
  expect(report).toHaveBeenLastCalledWith(false, true);
  queue.hasWork.mockReturnValue(false);
  emit();
  expect(report).toHaveBeenLastCalledWith(false, false);
  await vi.advanceTimersByTimeAsync(1200_000);
  expect(refill).toHaveBeenCalledOnce();
  fill.dispose();
});

it.each(['clear', 'stop', 'return', 'dispose'])('does not restart a cancelled search after %s', async action => {
  const { fill, refill } = scenario();
  fill.commit(list);
  fill.visibility(true);
  if (action === 'clear') fill.commit([]);
  if (action === 'stop') fill.discovery(false, true);
  if (action === 'return') fill.visibility(false);
  if (action === 'dispose') fill.dispose();
  await vi.advanceTimersByTimeAsync(1200_000);
  expect(refill).not.toHaveBeenCalled();
  fill.dispose();
});

it('retries after four failed fills instead of giving up forever, with a five-minute cap', async () => {
  const { fill, refill } = scenario();
  refill.mockRejectedValue(new Error('offline'));
  fill.commit(list);
  fill.visibility(true);
  await vi.advanceTimersByTimeAsync(108_000); // 3 s + 15 s + 30 s + 60 s
  expect(refill).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(299_999);
  expect(refill).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(refill).toHaveBeenCalledTimes(5);
  fill.dispose();
});

it('new queue candidates reset the backoff and get checked promptly', async () => {
  const { fill, refill } = scenario();
  refill.mockRejectedValue(new Error('offline'));
  fill.commit(list);
  fill.visibility(true);
  await vi.advanceTimersByTimeAsync(108_000);
  expect(refill).toHaveBeenCalledTimes(4);
  fill.commit([...list, { key: 'newer', title: 'newer' } as Track]);
  await vi.advanceTimersByTimeAsync(2999);
  expect(refill).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(refill).toHaveBeenCalledTimes(5);
  fill.dispose();
});

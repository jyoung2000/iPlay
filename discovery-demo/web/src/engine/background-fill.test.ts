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

it('bounds no-growth retries and releases the service after a provider outage', async () => {
  const { fill, refill, report } = scenario();
  refill.mockRejectedValue(new Error('offline'));
  fill.commit(list);
  fill.visibility(true);
  await vi.advanceTimersByTimeAsync(1200_000);
  expect(refill).toHaveBeenCalledTimes(4);
  expect(report).toHaveBeenLastCalledWith(false, false);
  expect(vi.getTimerCount()).toBe(0);
  fill.dispose();
});

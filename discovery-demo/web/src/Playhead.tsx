import { useSyncExternalStore, type ReactNode } from 'react';

// PLAYHEAD-001: one clock per player, shared by the visible progress strip and
// transport callbacks. A playhead tick should never reconcile the queue.
export function makePlayhead() {
  let seconds = 0;
  const watchers = new Set<() => void>();
  return {
    read: () => seconds,
    set(value: number) {
      if (Object.is(seconds, value)) return;
      seconds = value;
      watchers.forEach(fn => fn());
    },
    subscribe(fn: () => void) {
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
  };
}

export function Playhead({ clock, children }: { clock: ReturnType<typeof makePlayhead>; children: (position: number) => ReactNode }) {
  return children(useSyncExternalStore(clock.subscribe, clock.read, clock.read));
}

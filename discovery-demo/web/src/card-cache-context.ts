import { createContext, memo, useCallback, useSyncExternalStore, type ReactNode } from 'react';
import type { CardCache } from './engine/queue-controls';

/** ROW-PLAY-001: the app's download cache, so any song list can show which songs are ready to play. */
export const CardCacheContext = createContext<((key: string) => CardCache | null) | null>(null);

// CARD-STORE-001: ring changes target particular keys. Library changes
// recheck every visible row, but only changed snapshots wake React.
type Lookup = ((key: string) => CardCache | null) | null | undefined;
const listeners = new Map<string, Set<() => void>>();
const lists = new Set<() => void>();
export function publishCards(changed?: (key: string) => boolean) {
  for (const [key, group] of listeners) {
    if (!changed || changed(key)) group.forEach(notify => notify());
  }
  lists.forEach(notify => notify());
}

export function useSongCard(key: string, lookup: Lookup) {
  const subscribe = useCallback((notify: () => void) => {
    const group = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, group);
    group.add(notify);
    return () => { group.delete(notify); if (!group.size) listeners.delete(key); };
  }, [key]);
  // Lookups produce fresh plain objects. Compare their values.
  const snapshot = () => JSON.stringify(lookup?.(key) ?? null);
  const data = useSyncExternalStore(subscribe, snapshot, snapshot);
  return JSON.parse(data) as CardCache | null;
}

export const SongCard = memo(function SongCard({ id, lookup, children }: {
  id: string; lookup: Lookup; children: (card: CardCache | null) => ReactNode;
}) {
  return children(useSongCard(id, lookup));
});

export function useListSnapshot(read: () => string) {
  return useSyncExternalStore(subscribeList, read, read);
}
function subscribeList(notify: () => void) {
  lists.add(notify);
  return () => { lists.delete(notify); };
}

import { useCallback, useLayoutEffect, useRef } from 'react';

// A memoized row keeps its handler, but taps always use the latest committed context.
export function useRowAction<A extends unknown[]>(action: (...args: A) => void): (...args: A) => void;
export function useRowAction<A extends unknown[]>(action: ((...args: A) => void) | undefined): ((...args: A) => void) | undefined;
export function useRowAction<A extends unknown[]>(action: ((...args: A) => void) | undefined) {
  const current = useRef(action);
  useLayoutEffect(() => { current.current = action; }, [action]);
  const run = useCallback((...args: A) => current.current?.(...args), []);
  return action ? run : undefined;
}

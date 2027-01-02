export const UNHEARD_MINIMUM: number;
export const REFILL_AT: number;
export function preloadDiscover<T extends {key: string}>(rows: readonly T[], current: string | null, heard: (track: T) => boolean): T[];
export function discoverOrder<T extends {key: string}>(rows: readonly T[], current: string | null, heard: (track: T) => boolean): {ordered: T[]; eligible: number};
export function recording(t: unknown): string;
export function countUnheard<T>(tracks: Iterable<T>, heard: (track: T) => boolean, eligible: (track: T) => boolean): number;
export function countUnheard<Row, T>(rows: Iterable<Row>, heard: (track: T) => boolean,
  eligible: (track: T, row: Row) => boolean, trackOf: (row: Row) => T): number;

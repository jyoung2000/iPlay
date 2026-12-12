// PERF-001: measure to the first confirmed sound of this selection. Ignore
// stale deck callbacks and repeated playing reports after a seek or stall.
let pending: { key: string; at: number; held: boolean } | undefined;

export function markPlay(key: string, held: boolean) {
  pending = { key, held, at: performance.now() };
}

export function markSound(key: string, stream: boolean) {
  if (!pending || key !== pending.key) return;
  const { at, held } = pending;
  pending = undefined;
  const via = stream ? 'stream' : held ? 'held' : 'download';
  console.info('[perf] tap-to-sound ' + Math.round(performance.now() - at) + ' via=' + via + ' key=' + key);
}

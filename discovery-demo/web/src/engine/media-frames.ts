import type { NativeSong, NativeState } from './media-native';

/** INPUT-FIRST-001: keep the Android navigation snapshot lossless without
 * serializing every song again for a clock, repeat, skip or history change.
 * Only the last acknowledged per-page queue can be referenced. */
type FrameBridge = { mediaFrame(json: string): boolean };
type Snapshot = { state: NativeState; library?: { songs: NativeSong[] } };
const frames = new WeakMap<FrameBridge, { queue: NativeSong[]; revision: number }>();

function sameSong(a: NativeSong, b: NativeSong): boolean {
  return a === b || (a.id === b.id && a.title === b.title && a.artist === b.artist && a.album === b.album &&
    a.artwork === b.artwork && a.durationMs === b.durationMs && a.ready === b.ready && a.source === b.source &&
    a.heard === b.heard && (a.kinds === b.kinds || (a.kinds !== undefined && b.kinds !== undefined &&
      a.kinds.length === b.kinds.length && a.kinds.every((v, i) => v === b.kinds![i]))));
}

/** The browse list can be rotated or filtered. Never guess by key alone. */
function orderOf(queue: NativeSong[], songs: NativeSong[]): number[] | undefined {
  const index = new Map(queue.map((song, i) => [song.id, i]));
  const order: number[] = [];
  for (const song of songs) {
    const i = index.get(song.id);
    if (i === undefined || !sameSong(queue[i]!, song)) return undefined;
    order.push(i);
  }
  return order;
}

export function sendMediaFrame(bridge: FrameBridge, {state, library}: Snapshot): boolean {
  const previous = frames.get(bridge);
  const rev = (previous?.revision ?? 0) + 1;
  const {queue, ...metadata} = state;
  const order = library && orderOf(queue, library.songs);
  const common = { rev, order, library: order ? undefined : library };
  let accepted = false;
  if (previous && previous.queue.length === queue.length) {
    const patch: [number, NativeSong][] = [];
    if (queue !== previous.queue) {
      for (let i = 0; i < queue.length; i++) {
        if (!sameSong(previous.queue[i]!, queue[i]!)) patch.push([i, queue[i]!]);
      }
    }
    if (patch.length <= queue.length / 2) {
      accepted = bridge.mediaFrame(JSON.stringify({ ...common, state: metadata, base: previous.revision,
        patch: patch.length ? patch : undefined }));
    }
  }
  // New page, large reshuffle, or a receiver reset: establish a new base.
  if (!accepted) accepted = bridge.mediaFrame(JSON.stringify({ ...common, state }));
  if (accepted) frames.set(bridge, { queue, revision: rev });
  else frames.delete(bridge);
  return accepted;
}

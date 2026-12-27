import type { SearchResponse, Track } from '../api';
import { matchRecordings } from './identity';

/** Combine snapshots in provider preference order, without changing earlier snapshots or cached rows. */
export function mergeSongs(a: SearchResponse | null, b: SearchResponse): SearchResponse {
  if (!a) return b;
  const results = [...a.results];
  for (const track of b.results) {
    const index = results.findIndex(row => row.key === track.key && (
      (row.provider === track.provider && row.platform_id === track.platform_id) ||
      matchRecordings(row, track).verdict === 'same'
    ));
    const first = results[index];
    if (!first) { results.push(track); continue; }
    const links: NonNullable<Track['also_on']> = [...(first.also_on ?? [])];
    const extra = track.url ? [{ provider: track.provider, id: track.platform_id, url: track.url }] : [];
    for (const link of [...extra, ...(track.also_on ?? [])]) {
      if (link.provider === first.provider && link.id === first.platform_id) continue;
      if (!links.some(x => x.provider === link.provider && x.id === link.id)) links.push(link);
    }
    if (links.length !== (first.also_on?.length ?? 0)) results[index] = { ...first, also_on: links };
  }
  return { ...a, results, sources: { ...a.sources, ...b.sources }, ms: Math.max(a.ms, b.ms), bytes: a.bytes + b.bytes };
}

/** Each bridge reply is final for one source. A slow sibling cannot hold up the first useful rows. */
export async function searchProgress(
  sources: readonly string[], ask: (source: string) => Promise<SearchResponse>,
  publish: (answer: SearchResponse) => void, signal?: AbortSignal,
): Promise<SearchResponse> {
  const order = [...new Set(sources)];
  const answers: SearchResponse[] = [];
  const snapshot = () => answers.reduce<SearchResponse | null>(mergeSongs, null)!;
  let remaining = order.length;
  let answered = false;
  let failure: unknown;
  await Promise.all(order.map(async (name, index) => {
    try {
      answers[index] = await ask(name);
      answered = true;
    } catch (error) {
      failure = error;
      answers[index] = { results: [], sources: { [name]: { state: 'failed' } }, ms: 0, bytes: 0 };
    }
    if (--remaining && !signal?.aborted && answers[index].results.length) publish(snapshot());
  }));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!answered) throw failure;
  return snapshot();
}

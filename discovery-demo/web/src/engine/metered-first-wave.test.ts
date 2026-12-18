import { describe, expect, it } from 'vitest';
import { pmap } from './pipeline';
import { cheapestFirst } from './queue-data-flow';

/** MOBILE-SPEED-001: Find new music must let cheap sources populate the provisional list while larger
 * YouTube Music answers are still slow on cellular. The final merge still uses the original task order. */
describe('metered first-wave order', () => {
  it('delivers four cheap answers before a stalled video source, without skipping that source in the final merge', async () => {
    const original = ['ytmusic-related', 'ytmusic-radio', 'apple-search', 'deezer-radio', 'deezer-top', 'taste-artist']
      .map((source, i) => ({ source, i }));
    let letVideos!: () => void;
    const videos = new Promise<void>(resolve => { letVideos = resolve; });
    const finished: string[] = [];
    const asking = cheapestFirst(original);
    const pending = pmap(asking, 4, async task => {
      if (task.source.startsWith('ytmusic')) await videos;
      finished.push(task.source);
      return task;
    });
    // Four cheap tasks are all in the first window of four. A `ytmusic-*` request that may take 30s does
    // not hold this wave, as it did when a manual Find asked in original order.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(finished).toEqual(['apple-search', 'deezer-radio', 'deezer-top', 'taste-artist']);
    letVideos();
    const answered = await pending;
    expect(original.map(task => answered[asking.indexOf(task)]!.source)).toEqual(original.map(task => task.source));
  });
});

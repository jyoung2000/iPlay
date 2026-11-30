/**
 * A song the listener picks from search that is not on the phone must be asked for, not left to
 * wait forever in the queue. Regression for: "the searched song never loads, even when queued".
 */
import { describe, expect, it } from 'vitest';
import type { Track } from './api';
import { searchPlayNeedsDownload } from './search-download';

const t = (key: string) => ({ key, title: key, artist: 'A' }) as unknown as Track;

describe('a song picked from search', () => {
  it('is asked to download when downloads work here and the song is not on the phone', () => {
    expect(searchPlayNeedsDownload(t('tooly'), { downloadsOn: true, isReady: () => false })).toBe(true);
  });

  it('is not asked again once it is on the phone', () => {
    expect(searchPlayNeedsDownload(t('tooly'), { downloadsOn: true, isReady: () => true })).toBe(false);
  });

  it('is not asked in a plain browser, where nothing can download', () => {
    expect(searchPlayNeedsDownload(t('tooly'), { downloadsOn: false, isReady: () => false })).toBe(false);
  });
});

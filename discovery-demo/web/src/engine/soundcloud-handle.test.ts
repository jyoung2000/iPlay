import { describe, it, expect } from 'vitest';
import { matchRecordings } from './identity';
import { stripHandle } from './soundcloud';

/**
 * SC-HANDLE-001. A SoundCloud display name can carry the uploader's handle, which the identity
 * matcher folds into the artist name and then finds no shared artist. The values here are the ones
 * api-v2 returns for the only playable upload of this recording (publisher_metadata is null, so the
 * display name is all there is), paired with the age-gated YouTube upload of the same song.
 */
describe('SoundCloud display names that carry a handle', () => {
  it('keeps the artist name and drops the handle', () => {
    expect(stripHandle('Tooly?(@walkinghardt)')).toBe('Tooly?');
    expect(stripHandle('Artist (@handle)')).toBe('Artist');
    expect(stripHandle('Artist [@handle]')).toBe('Artist');
    expect(stripHandle('Tooly?')).toBe('Tooly?');
  });

  it('leaves a name that is only a handle alone, rather than emptying it', () => {
    expect(stripHandle('(@walkinghardt)')).toBe('(@walkinghardt)');
  });

  it('does not strip a parenthesis that is not a handle', () => {
    expect(stripHandle('Artist (Live)')).toBe('Artist (Live)');
    expect(stripHandle('Artist (feat. Someone)')).toBe('Artist (feat. Someone)');
  });

  it('is what lets the playable upload match the age-gated one', () => {
    const gated = { title: 'A fuckin joke', artists: ['Tooly?'], duration: 136 };
    const playable = (artist: string) => ({ title: 'a fuckin joke (prod.xashxavier)', artists: [artist], duration: 135 });
    expect(matchRecordings(gated, playable('Tooly?(@walkinghardt)')).verdict).toBe('different');
    expect(matchRecordings(gated, playable(stripHandle('Tooly?(@walkinghardt)'))).verdict).toBe('same');
  });
});

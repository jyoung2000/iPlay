import { describe, expect, it } from 'vitest';
import { censorMatches, matchRecordings } from './identity';

/** PREVIEW-FALLBACK-002: catalogues censor profanity, and the masked title is still the same song. */
describe('censored catalogue titles', () => {
  it('reads a masked title as the same words', () => {
    expect(censorMatches('What A F*****g Joke', 'What A Fucking Joke')).toBe(true);
    expect(censorMatches('What A Fucking Joke', 'What A F*****g Joke')).toBe(false); // plain side has no stars
    expect(censorMatches('S**t', 'Shit')).toBe(true);
    expect(censorMatches('F*****g Joke', 'Fucking Track')).toBe(false);
    expect(censorMatches('What A F*****g Joke', 'What A Fucking Track')).toBe(false);
  });

  it('matches an Apple-censored hit to the real recording', () => {
    const real = { title: 'What A Fucking Joke', artists: ['Iron Veil'], duration: 262 };
    const apple = { title: 'What A F*****g Joke', artists: ['Iron Veil'], duration: 261.4 };
    expect(matchRecordings(real, apple)).toMatchObject({ verdict: 'same' });
    // A masked title is still not a licence to substitute a different recording.
    expect(matchRecordings(real, { title: 'What A F*****g Track', artists: ['Iron Veil'], duration: 261.4 }).verdict)
      .toBe('different');
  });
});

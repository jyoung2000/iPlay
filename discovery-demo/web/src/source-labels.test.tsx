// @vitest-environment happy-dom
/**
 * SOURCE-LABEL-001 (owner, 2026-12-06): "ensure source / platform labels stay in line, add youtube.com as a label so
 * users can know if a song is from youtube music or youtube".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PROVIDER_LABEL, SOURCE_LABELS, isYouTubeLink, ledgerLabel, providerLabel, relabelOpenLink, trackSource, trackSourceLabel } from './engine/source-labels';
import { OpenLinkCycle } from './OpenLinkCycle';
import { playbackFor } from './engine/shape';
import { SOURCE_MARKS } from './SourceMark';
import { SourceFact } from './Results';
import { playbackOfTrack, PROVIDER_LABEL as UI_LABEL } from './util';

afterEach(cleanup);
const here = resolve(__dirname);
const yt = (url: string) => ({ provider: 'ytmusic', url });

describe('a song says whether it came from YouTube or YouTube Music', () => {
  it('reads the place from the song’s own link: youtube.com is YouTube, music.youtube.com is YouTube Music', () => {
    expect(trackSourceLabel(yt('https://www.youtube.com/watch?v=aaaaaaaaaa1'))).toBe('YouTube');
    expect(trackSourceLabel(yt('https://youtu.be/aaaaaaaaaa1'))).toBe('YouTube');
    expect(trackSourceLabel(yt('https://m.youtube.com/watch?v=aaaaaaaaaa1'))).toBe('YouTube');
    expect(trackSourceLabel(yt('https://music.youtube.com/watch?v=aaaaaaaaaa1'))).toBe('YouTube Music');
    // No link, or a broken one: it is the provider's catalogue.
    expect(trackSourceLabel({ provider: 'ytmusic' })).toBe('YouTube Music');
    expect(trackSourceLabel(yt('not a url'))).toBe('YouTube Music');
    // A youtube.com link on another provider's song never turns it into YouTube.
    expect(trackSource({ provider: 'deezer', url: 'https://www.youtube.com/watch?v=x' })).toBe('deezer');
    expect(isYouTubeLink('https://www.youtube.com.evil.example/watch')).toBe(false);
  });

  it('the Discover row draws the platform’s mark and its name', () => {
    const { container } = render(<SourceFact track={yt('https://www.youtube.com/watch?v=aaaaaaaaaa1') as never} />);
    const fact = container.querySelector('.fact--src')!;
    expect(fact.textContent).toBe('YouTube');
    expect(fact.getAttribute('data-source')).toBe('youtube');
    expect(fact.querySelector('svg')!.getAttribute('data-provider')).toBe('youtube');
    cleanup();
    const music = render(<SourceFact track={yt('https://music.youtube.com/watch?v=aaaaaaaaaa1') as never} />).container;
    expect(music.querySelector('.fact--src')!.textContent).toBe('YouTube Music');
    expect(music.querySelector('svg')!.getAttribute('data-provider')).toBe('ytmusic');
  });

  it('YouTube and YouTube Music have marks of their own that do not look alike', () => {
    expect(SOURCE_MARKS['youtube']).toBeTruthy();
    expect(SOURCE_MARKS['youtube']!.glyph).not.toBe(SOURCE_MARKS['ytmusic']!.glyph);
    expect(SOURCE_MARKS['youtube']!.colour.toLowerCase()).not.toBe(SOURCE_MARKS['ytmusic']!.colour.toLowerCase());
  });

  it('“Open in …” says YouTube for a youtube.com upload, in the engine and on the page', () => {
    const upload = { provider: 'ytmusic', platform_id: 'aaaaaaaaaa1', url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1' };
    expect(playbackFor(upload).open).toEqual([{ provider: 'youtube', label: 'Open in YouTube', url: upload.url }]);
    // The embedded player still works off the id, whichever site it was found on.
    expect(playbackFor(upload).embed?.url).toContain('aaaaaaaaaa1');
    expect(playbackOfTrack({ ...upload, key: 'k', title: 't', artists: ['a'] } as never).open[0]).toMatchObject({ provider: 'youtube', label: 'Open in YouTube' });
    const song = { ...upload, url: 'https://music.youtube.com/watch?v=aaaaaaaaaa1' };
    expect(playbackFor(song).open[0]).toMatchObject({ provider: 'ytmusic', label: 'Open in YouTube Music' });
  });

  it('the player renames a link stored by an older build from its own address', () => {
    const stale = { provider: 'ytmusic', label: 'Open in YouTube Music', url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1' };
    const { container } = render(<OpenLinkCycle links={[stale]} />);
    const a = container.querySelector('a.openlink')!;
    expect(a.getAttribute('aria-label')).toBe('Open in YouTube');
    expect(a.querySelector('.openlink__name')!.textContent).toBe('YouTube');
    expect(a.querySelector('svg')!.getAttribute('data-provider')).toBe('youtube');
    // A real YouTube Music link, and other platforms, are left as they are.
    const music = { ...stale, url: 'https://music.youtube.com/watch?v=aaaaaaaaaa1' };
    expect(relabelOpenLink(music)).toBe(music);
    const dz = { provider: 'deezer', label: 'Open in Deezer', url: 'https://www.deezer.com/track/1' };
    expect(relabelOpenLink(dz)).toBe(dz);
  });
});

describe('labels stay in line', () => {
  it('is one table: the page and the engine read the same names', () => {
    expect(UI_LABEL).toBe(PROVIDER_LABEL);
    expect(PROVIDER_LABEL['youtube']).toBe('YouTube');
    expect(PROVIDER_LABEL['ytmusic']).toBe('YouTube Music');
    expect(providerLabel('internet-archive')).toBe('Internet Archive');
  });

  it('every discovery source starts with a platform name from the same table', () => {
    const platforms = new Set([...Object.values(PROVIDER_LABEL), 'MusicBrainz']);
    for (const [id, label] of Object.entries(SOURCE_LABELS)) {
      if (id === 'custom-artist-page') continue;
      expect(platforms.has(label.split(' · ')[0]!), `${id}: ${label}`).toBe(true);
    }
    // Asked of youtube.com, so YouTube; read through YouTube Music's browse, so YouTube Music.
    expect(SOURCE_LABELS['ytmusic-unofficial']).toMatch(/^YouTube · /);
    expect(SOURCE_LABELS['custom-unofficial']).toMatch(/^YouTube · /);
    expect(SOURCE_LABELS['ytmusic-mashup-channel']).toMatch(/^YouTube Music · /);
  });

  it('every ledger id the engine writes has a name (no raw ids on Profile)', () => {
    const src = ['engine/pipeline.ts', 'engine/local-api.ts'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n');
    const ids = new Set<string>();
    for (const m of src.matchAll(/\badd\('([a-z0-9-]+)'/g)) ids.add(m[1]!);
    for (const m of src.matchAll(/call(?:<[^>]*>)?\(job, `([a-z0-9-]+)[:`$]/g)) ids.add(m[1]!);
    for (const m of src.matchAll(/call(?:<[^>]*>)?\(job, '([a-z0-9-]+)'/g)) ids.add(m[1]!);
    ids.delete('custom-'); ids.delete('similar-');
    const unnamed = [...ids].filter((id) => ledgerLabel(id) === id);
    expect(unnamed).toEqual([]);
    expect(ledgerLabel('ytmusic-unofficial:sky')).toBe('YouTube · unreleased, remixes and mashups · sky');
    expect(ledgerLabel('custom-unofficial:Playboi Carti leak')).toBe('YouTube · unreleased, remixes and mashups · Playboi Carti leak');
    expect(ledgerLabel('custom-deezer')).toBe('Deezer · search');
    expect(ledgerLabel('similar-internet-archive')).toBe('Internet Archive · search');
  });

  it('no screen names a platform from its own copy of the table', () => {
    const sources = readdirSync(here).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'));
    const own = sources.filter((f) => /(ytmusic|youtube)\s*:\s*'YouTube( Music)?'/.test(readFileSync(join(here, f), 'utf8')));
    expect(own).toEqual([]);
    const engine = readdirSync(join(here, 'engine')).filter((f) => f.endsWith('.ts') && !f.includes('.test.') && f !== 'source-labels.ts');
    expect(engine.filter((f) => /ytmusic\s*:\s*'YouTube Music'/.test(readFileSync(join(here, 'engine', f), 'utf8')))).toEqual([]);
  });
});

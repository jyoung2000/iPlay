// @vitest-environment happy-dom
// RADIO-FILTERS-001 (owner, 2026-12-08): "Filtering radio is broken after searching / adding and deleting text to the
// search input on radio and adding and removing filters doesn't accurately update the radio stations. Ensure radio
// filtering works and radio search accurately works with filters and the user has currently applied".
//
// Two separate faults are pinned here:
//  1. The stations found by the on-air search (RADIO-PLAYING-NOW-001) were added straight to the top of the list
//     without being checked against the genre, location or language the listener has applied, so a filtered search
//     showed stations the filter excludes.
//  2. The directory rows from the PREVIOUS filter stayed on screen until the new request answered -- and stayed for
//     good when it failed -- so changing or clearing a filter did not update the list.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Broadcast, RadioStation } from './engine/radio';
import type { PlayingStation } from './engine/radio-tunein';
const f = vi.hoisted(() => ({ search: vi.fn(), playing: vi.fn(), probe: vi.fn(), tune: vi.fn(), pause: vi.fn().mockResolvedValue(undefined), setStations: vi.fn(), session: vi.fn(), stars: vi.fn() }));
vi.mock('./engine/radio-client', () => ({
  matchSongBroadcast: async () => null,
  radioDirectory: { page: async (...a: unknown[]) => ({ stations: await f.search(...a), nextOffset: null }), search: (...a: unknown[]) => f.search(...a), countries: async () => [] },
  radioSession: { pause:f.pause, subscribe: () => () => {}, get: () => f.session(), setStations: (a: unknown) => f.setStations(a) },
  favouriteStations: async () => f.stars(), saveFavouriteStations: async (s: unknown) => s, stationMetadata: (s: RadioStation) => f.probe(s), shareRadioPlaces: async () => {},
}));
vi.mock('./engine/radio-playing-client', () => ({ radioPlayingNow: { search: (q: string) => f.playing(q) } }));
const { Radio } = await import('./Radio');

const station = (id: string, name: string, more: Partial<RadioStation> = {}): RadioStation => ({ id, name, url: `https://${id}.example/live`, homepage: '', image: '', country: '', countryCode: 'US', region: 'Chicago, IL', language: 'english', tags: [], codec: 'MP3', bitrate: 128, latitude: null, longitude: null, ...more });
const song = (artist: string, title: string): Broadcast => ({ state: 'current', kind: 'song', artist, title, source: 'TuneIn', checkedAt: Date.now() });

// Two stations are playing Drake: one is a jazz station, one is not tagged jazz at all.
const JAZZY: PlayingStation = { station: station('ti-jazz', 'Jazz Now', { tags: ['jazz'] }), broadcast: song('Drake', 'NOKIA') };
const ROCKY: PlayingStation = { station: station('ti-rock', 'Rock Hard', { tags: ['rock'] }), broadcast: song('Drake', 'Hotline Bling') };
const FRENCH: PlayingStation = { station: station('ti-fr', 'Radio Paris', { tags: ['jazz'], countryCode: 'FR', language: 'french' }), broadcast: song('Drake', 'Girls') };

let root: Root, host: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks(); localStorage.clear();
  f.search.mockImplementation(async () => []);
  f.playing.mockResolvedValue([JAZZY, ROCKY, FRENCH]);
  f.session.mockReturnValue({ station: null }); f.stars.mockResolvedValue([]);
  f.probe.mockImplementation(async () => ({ ...song('', ''), state: 'unavailable', kind: 'programme', artist: null }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 10)); });
const type = (value: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>('.radio-search input[type=search]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 420));
});
const names = () => [...host.querySelectorAll('.radio-station h2')].map(x => x.textContent);
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); await new Promise(r => setTimeout(r, 10)); });
const byLabel = (label: string) => host.querySelector(`[aria-label="${label}"]`);
const option = (text: string) => [...host.querySelectorAll('[role=option]')].find(x => (x.textContent?.trim().toLowerCase() ?? '').startsWith(text.toLowerCase()));
async function mount() { await act(async () => root.render(<Radio onTune={f.tune} />)); await flush(); }
/** Pick a genre from the genre filter menu. */
async function pickGenre(name: string) { await click(byLabel('Genre filter')); await click(option(name)); await flush(); }

describe('the on-air search obeys the filters the listener has applied (RADIO-FILTERS-001)', () => {
  it('keeps call sign and frequency hits in the directory and starred views without ignoring a genre filter',async()=>{
    const row=station('ihr-865','V103',{call:'WVAZ',frequency:'102.7',tags:['rock']});
    f.playing.mockResolvedValue([]);
    f.search.mockResolvedValue([row]);
    await mount();
    await type('WVAZ');await flush();
    expect(names()).toEqual(['V103']);
    f.stars.mockResolvedValue([row]);
    await act(async()=>{window.dispatchEvent(new Event('airwave-radio-favourites'))});
    await click([...host.querySelectorAll('button')].find(b=>b.textContent?.includes('Starred stations')));
    await type('102.7');await flush();
    expect(names()).toEqual(['V103']);
    await pickGenre('jazz');
    expect(names()).toEqual([]);
  });
  it('restores saved browse filters on reopen and updates the open tab after a sync',async()=>{
    await mount();
    await pickGenre('jazz');
    const key='airwave:radio-filters';
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({tag:'jazz'});
    await act(async()=>root.render(null));
    await mount();
    expect(byLabel('Genre filter')?.textContent?.toLowerCase()).toContain('jazz');
    localStorage.setItem(key,JSON.stringify({tag:'rock',language:'english',country:''}));
    await act(async()=>{window.dispatchEvent(new Event('jplay-radio-view'))});
    expect(byLabel('Genre filter')?.textContent?.toLowerCase()).toContain('rock');
    expect(byLabel('Language filter')?.textContent?.toLowerCase()).toContain('english');
  });
  it('a genre filter drops the found stations that are not of that genre', async () => {
    await mount();
    await pickGenre('jazz');
    await type('drake'); await flush();
    // Both jazz stations are playing Drake; the rock one is not jazz, so it must not be listed.
    expect(names()).toContain('Jazz Now');
    expect(names()).not.toContain('Rock Hard');
  });

  it('with no filter applied every station playing the song is still listed', async () => {
    await mount();
    await type('drake'); await flush();
    expect(names()).toEqual(expect.arrayContaining(['Jazz Now', 'Rock Hard', 'Radio Paris']));
  });

  it('a language filter drops found stations in other languages', async () => {
    await mount();
    await click(byLabel('Language filter'));
    const box = host.querySelector<HTMLInputElement>('[aria-label="Language"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'french');
      box.dispatchEvent(new Event('change', { bubbles: true }));
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(byLabel('Apply language')); await flush();
    await type('drake'); await flush();
    expect(names()).toContain('Radio Paris');
    expect(names()).not.toContain('Jazz Now');
  });

  it('clearing the genre filter brings the other found stations back', async () => {
    await mount();
    await pickGenre('jazz');
    await type('drake'); await flush();
    expect(names()).not.toContain('Rock Hard');
    await pickGenre('All genres');
    await flush();
    expect(names()).toContain('Rock Hard');
  });

  // The served-surface check caught this: radio-tunein.ts builds every found station with countryCode: '',
  // language: '' and tags: [], because TuneIn's search does not report them. A strict filter deleted every
  // result of a song search as soon as any filter was on, which killed RADIO-PLAYING-NOW-001 outright.
  it('a found station that reports no genre at all is still listed under a genre filter', async () => {
    const BARE: PlayingStation = { station: station('ti-bare', 'Bare Station', { tags: [], language: '', countryCode: '' }), broadcast: song('Drake', 'NOKIA') };
    f.playing.mockResolvedValue([BARE, ROCKY]);
    await mount();
    await pickGenre('jazz');
    await type('drake'); await flush();
    // Unknown is kept (we cannot say it is not jazz); a station that says it is rock is dropped.
    expect(names()).toContain('Bare Station');
    expect(names()).not.toContain('Rock Hard');
  });

  it('a found station that reports no language is still listed under a language filter', async () => {
    const BARE: PlayingStation = { station: station('ti-bare2', 'Bare Two', { tags: [], language: '', countryCode: '' }), broadcast: song('Drake', 'NOKIA') };
    f.playing.mockResolvedValue([BARE, JAZZY]);
    await mount();
    await click(byLabel('Language filter'));
    const box = host.querySelector<HTMLInputElement>('[aria-label="Language"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'french');
      box.dispatchEvent(new Event('change', { bubbles: true }));
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(byLabel('Apply language')); await flush();
    await type('drake'); await flush();
    expect(names()).toContain('Bare Two');
    expect(names()).not.toContain('Jazz Now');
  });

  it('a genre is matched whatever case the broadcaster spelled it in', async () => {
    const SHOUTY: PlayingStation = { station: station('ti-shout', 'Shouty Jazz', { tags: ['Jazz'] }), broadcast: song('Drake', 'NOKIA') };
    f.playing.mockResolvedValue([SHOUTY, ROCKY]);
    await mount();
    await pickGenre('jazz');
    await type('drake'); await flush();
    expect(names()).toContain('Shouty Jazz');
    expect(names()).not.toContain('Rock Hard');
  });
});

describe('changing a filter updates the station list at once (RADIO-FILTERS-001)', () => {
  const ROCK_ROW = station('rb-rock', 'Directory Rock', { tags: ['rock'] });
  const JAZZ_ROW = station('rb-jazz', 'Directory Jazz', { tags: ['jazz'] });

  it('pauses and resumes the active station from its row without retuning',async()=>{
    f.search.mockResolvedValue([ROCK_ROW,JAZZ_ROW]);
    f.session.mockReturnValue({station:ROCK_ROW,snapshot:{paused:false}});
    await mount();
    const disc=()=>host.querySelector<HTMLButtonElement>('[data-station-id="rb-rock"] .radio-station__play')!;
    expect(disc().getAttribute('aria-label')).toBe('Pause Directory Rock');
    await act(async()=>disc().click());
    f.session.mockReturnValue({station:ROCK_ROW,snapshot:{paused:true}});
    await mount();
    expect(disc().getAttribute('aria-label')).toBe('Play Directory Rock');
    await act(async()=>disc().click());
    expect(f.pause).toHaveBeenCalledTimes(2);
    expect(f.tune).not.toHaveBeenCalled();
  });

  it('the previous filter rows are gone before the new request answers', async () => {
    f.search.mockImplementation(async (o: { tag?: string }) => (o.tag === 'jazz' ? [JAZZ_ROW] : [ROCK_ROW]));
    await mount();
    expect(names()).toContain('Directory Rock');
    // Hold the next request open, so the list can only be right if it filters what it already has.
    let release: (v: RadioStation[]) => void = () => {};
    f.search.mockImplementation(() => new Promise<RadioStation[]>(r => { release = r; }));
    await pickGenre('jazz');
    expect(names()).not.toContain('Directory Rock');
    await act(async () => { release([JAZZ_ROW]); await new Promise(r => setTimeout(r, 10)); });
    expect(names()).toContain('Directory Jazz');
  });

  it('a failed request does not leave the previous filter rows on screen', async () => {
    f.search.mockImplementation(async () => [ROCK_ROW]);
    await mount();
    expect(names()).toContain('Directory Rock');
    f.search.mockRejectedValue(new Error('Station directory unavailable. Try again.'));
    await pickGenre('jazz');
    await flush();
    expect(names()).not.toContain('Directory Rock');
  });

  it('rows that do not carry the chosen genre are never listed under it', async () => {
    // A directory that answers sloppily (ignoring the tag) must not defeat the listener's filter.
    f.search.mockImplementation(async () => [ROCK_ROW, JAZZ_ROW]);
    await mount();
    await pickGenre('jazz');
    await flush();
    expect(names()).toContain('Directory Jazz');
    expect(names()).not.toContain('Directory Rock');
  });
});

// @vitest-environment happy-dom
// SETTINGS-NAV-001 on the real Settings page, and SETTINGS-RHYTHM-001's stylesheet contract.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SettingsView } from './Settings';
import type { Settings } from './api';
import { collectSettings } from './settings-index';

vi.mock('./api', () => ({ api: { health: () => new Promise(() => {}), status: () => new Promise(() => {}), exportData: vi.fn() } }));
vi.mock('./MicSettings', () => ({ MicSettings: () => null }));
afterEach(cleanup);

const here = dirname(fileURLToPath(import.meta.url));
const css = (f: string) => readFileSync(join(here, f), 'utf8').replace(/\r\n/g, '\n');
const settings: Settings = { fresh: false, adventurous: 0.5, audio: true, daily_mb: 100, request_mb: 20, sample_mode: false };
const show = () => render(<SettingsView settings={settings} onSettings={vi.fn()} onReset={vi.fn()} onResetTaste={vi.fn()} />);
const search = (q: string) => {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: q } });
  const list = screen.queryByRole('list', { name: 'Matching settings' });
  return list ? within(list).getAllByRole('button').map((b) => b.querySelector('.snav__rlabel')!.textContent) : [];
};

describe('Settings search and section menu on the real page', () => {
  it('sits at the top of Settings, above the first section', () => {
    const { container } = show();
    expect(screen.queryByLabelText('All settings')).toBeNull();
    expect(screen.getByRole('heading', {name:'10-band equalizer'}).closest('.audio-settings details')).toBeNull();
    expect(screen.getByLabelText('EQ preset')).toBeTruthy();
    expect(css('settings-nav.css')).toMatch(/\.settings \.snav \{\s*position: sticky; top: 0;/);
    const nav = container.querySelector('.snav')!;
    const title = screen.getByRole('heading', { level: 2, name: 'Settings' });
    expect(title.closest('.snav')).toBe(nav);
    expect(title.parentElement).toBe(screen.getByRole('search').parentElement);
    expect(nav.compareDocumentPosition(screen.getByRole('heading', { name: 'Volume' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the icon menu lists the sections drawn, each a button that goes there', () => {
    show();
    const tiles = within(screen.getByRole('navigation', { name: 'Settings sections' })).getAllByRole('button');
    const names = tiles.map((t) => t.textContent);
    expect(names).toEqual(['Playback','Discovery','History','Devices','Sources','Advanced','Live logs']);
    const topic = document.querySelector<HTMLElement>('.settings-topic[data-topic="Discovery"]')!;
    topic.scrollIntoView = vi.fn();
    const tab = screen.getByRole('button', {name:'Go to Discovery'});
    tab.scrollIntoView = vi.fn();
    tab.focus();
    fireEvent.click(tab);
    expect(topic.scrollIntoView).toHaveBeenCalledWith({block:'start'});
    expect(document.querySelector('details.settings-topic')).toBeNull();
    expect(screen.getByLabelText('Live events').closest('.settings-topic')?.getAttribute('data-topic')).toBe('Live logs');
    expect(tab.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(tab);
    expect(tab.getAttribute('aria-current')).toBe('true');
    fireEvent.keyDown(tab, {key:'ArrowRight'});
    expect(document.activeElement).toBe(tiles[2]);
  });

  it('keeps the current tab highlighted until the next section reaches the sticky bar', () => {
    show();
    const topics = document.querySelectorAll<HTMLElement>('.settings-topic');
    const first = topics[0]!, next = topics[1]!;
    const bounds = (bottom:number) => ({bottom} as DOMRect);
    first.getBoundingClientRect = () => bounds(800);
    next.getBoundingClientRect = () => bounds(1400);
    fireEvent.scroll(window);
    expect(screen.getByRole('button',{name:'Go to Playback'}).getAttribute('aria-current')).toBe('true');
    first.getBoundingClientRect = () => bounds(-10);
    fireEvent.scroll(window);
    expect(screen.getByRole('button',{name:'Go to Discovery'}).getAttribute('aria-current')).toBe('true');
  });

  it('finds real settings by name, by section and by what their help says', () => {
    show();
    expect(search('listening mood')[0]).toBe('Follow my listening mood');
    expect(search('new songs')[0]).toBe('New songs per discovery');
    expect(search('crossfade')).toEqual(expect.arrayContaining(['DJ crossfade', 'Intensity']));
    expect(search('equalizer')).toEqual(expect.arrayContaining(['Equalizer on', '10-band equalizer']));
    expect(search('genre run')[0]).toBe('Longest run of one genre');
    expect(search('reset')).toEqual(expect.arrayContaining(['Reset the app to defaults']));
    // (the YouTube card only draws inside the apps; its settings are found the same way there)
    expect(search('qqqq')).toEqual([]);
  });

  it('returns to Playback and clears the query from the Settings title', () => {
    show();
    fireEvent.click(screen.getByRole('button', {name: 'Go to Discovery'}));
    search('crossfade');
    fireEvent.click(screen.getByRole('button', {name: 'Show default settings view'}));
    expect((screen.getByRole('searchbox', {name: 'Search settings'}) as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button',{name:'Go to Playback'}).getAttribute('aria-current')).toBe('true');
  });

  it('choosing a result puts the keyboard on that very control', () => {
    show();
    search('discover while listening');
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search settings' }), { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Discover while listening' }));
  });

  it('every labelled control on the page is in the index with a section, and none is named by its options', () => {
    const { container } = show();
    const all = collectSettings(container.querySelector<HTMLElement>('.settings'));
    expect(all.length).toBeGreaterThan(40);
    expect(all.find(e => e.label === 'Playback')?.kind).toBe('section');
    expect(all.find(e => e.label === 'Blend songs')?.path).toEqual(['Playback', 'Audio', 'DJ crossfade']);
    const settingsOnly = all.filter((e) => e.kind === 'setting');
    expect(settingsOnly.filter((e) => e.path.length === 0).map((e) => e.label)).toEqual([]);
    expect(all.some((e) => /Off358|Off 3 5 8/.test(e.label))).toBe(false);
    expect(all.every((e) => e.label.length <= 70)).toBe(true);
  });
});

describe('SETTINGS-RHYTHM-001: one rhythm for spacing, buttons, fields and checkboxes', () => {
  const rhythm = css('settings-rhythm.css');
  const block = (re: RegExp) => re.exec(rhythm)?.[0] ?? '';

  it('is loaded by Settings, and the bare select carries the field class', () => {
    const tsx = css('Settings.tsx');
    expect(tsx).toMatch(/import '\.\/settings-rhythm\.css';/);
    expect(/<select\s+className="field"\s+value=\{settings\?\.genre_run_limit/.test(tsx)).toBe(true);
    expect(tsx).not.toMatch(/<select\s+value=/); // no unstyled select left on the page
  });

  it('buttons are 36px with a mouse wherever a card had made them 44px', () => {
    const fine = block(/@media \(pointer: fine\) \{[\s\S]*?\n\}/);
    expect(fine).toMatch(/\.settings \.algo \.algo__buttons \.push,\s*\.settings \.card\.ytsign \.ytsign__btn \{ min-height: 36px; \}/);
    expect(fine).toMatch(/\.settings \.seg__btn \{ min-height: 32px; \}/);
    expect(css('settings-buttons.css')).toMatch(/@media \(pointer: coarse\) \{\s*\.settings \.push,\s*\.settings \.push--big \{ min-height: 44px; \}/);
  });

  it('fields are as tall as the buttons: 36px, and 44px under a finger with 16px text', () => {
    expect(rhythm).toMatch(/\.settings select\.field,\s*\.settings \.field--num,[\s\S]*?\{\s*box-sizing: border-box;\s*min-height: 36px;/);
    const coarse = block(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/);
    expect(coarse).toMatch(/min-height: 44px;/);
    expect(coarse).toMatch(/\.settings select\.field \{ font-size: 16px; \}/);
  });

  it('cards keep their 12px gap: no outer margins on their own rows, and even algorithm sub-headings', () => {
    expect(rhythm).toMatch(/\.settings > \.card > :is\(p, \.note, \.empty, \.localfolder, \.dlf__actions, \.panefoot\) \{ margin-top: 0; margin-bottom: 0; \}/);
    expect(rhythm).toMatch(/\.settings \.algo__subhead \{ margin: 10px 0 0; \}/);
  });

  it('a one-line checkbox row centres its box on the words', () => {
    expect(rhythm).toMatch(/\.settings :is\(\.discovery-settings__toggle, \.audio-settings__toggle, \.ytsign__explicit\) > \.box \{ margin-top: 0; \}/);
  });

  it('never takes a finger target below 44px: the mouse-only sizes are inside pointer: fine', () => {
    const outside = rhythm.replace(/@media \(pointer: fine\) \{[\s\S]*?\n\}/g, '');
    expect(outside).not.toMatch(/min-height: (2\d|3[0-5])px/);
    expect(rhythm).toMatch(/@media \(pointer: fine\) \{\s*\.settings \.pref > \.chk \{ min-height: 24px; \}/);
  });

  it('the menu and results are 44px targets on a phone and never wider than the card', () => {
    const nav = css('settings-nav.css');
    expect(nav).toMatch(/\.snav__input \{[\s\S]*?height: 44px;[\s\S]*?font-size: 16px;/);
    expect(nav).toMatch(/\.snav__result \{[\s\S]*?min-height: 44px;/);
    expect(nav).toMatch(/\.snav__clear \{[\s\S]*?width: 44px;\s*height: 44px;/);
    expect(nav).toMatch(/\.settings \.snav__menu ul \{[^}]*flex-flow: row nowrap;[^}]*overflow-x: auto;/);
    expect(nav).toMatch(/button\.snav__tile \{[^}]*min-height: 46px;/);
    expect(nav).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.snav-found \{ animation: none; \}/);
  });
});

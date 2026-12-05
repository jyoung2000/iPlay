// @vitest-environment happy-dom
// SETTINGS-NAV-001: the search field and icon menu at the top of Settings.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SettingsNav } from './SettingsNav';
import { collectSettings, navSections, searchSettings } from './settings-index';

afterEach(() => { cleanup(); vi.useRealTimers(); });

/** A cut-down Settings page with every shape the real one uses. */
function Page({ car = false }: { car?: boolean }) {
  return (
    <div className="settings">
      <section className="card" aria-labelledby="set-h">
        <h2 id="set-h">Settings</h2>
        <SettingsNav />
        <section className="discovery-settings" aria-labelledby="volume-h">
          <h3 id="volume-h">Volume</h3>
          <div className="discovery-settings__heading"><label htmlFor="vol">App volume</label><output htmlFor="vol">80%</output></div>
          <input id="vol" type="range" aria-describedby="vol-help" />
          <p className="note" id="vol-help">How loud jPlay plays, for songs and radio.</p>
        </section>
        <section className="discovery-settings" aria-labelledby="discovery-h">
          <h3 id="discovery-h">Discovery</h3>
          <label className="chk"><input type="checkbox" aria-describedby="mood-help" /><span className="box" aria-hidden="true" /><span>Follow my listening mood</span></label>
          <p className="note" id="mood-help">Re-arrange the songs still to come as your listening changes.</p>
          <label className="discovery-settings__field"><span>Longest run of one genre</span><select><option>Off</option><option>3</option></select></label>
        </section>
        <section className="audio-settings" aria-labelledby="audio-h">
          <h3 id="audio-h">Audio</h3>
          <section aria-labelledby="eq-h">
            <h4 id="eq-h">10-band equalizer</h4>
            <label className="chk"><input type="checkbox" /><span className="box" aria-hidden="true" /><span>Equalizer on</span></label>
            <input type="range" aria-label="Preamp" />
          </section>
        </section>
        <div className="pref">
          <span className="k">Ranking engine</span>
          <label className="chk"><input type="checkbox" /><span className="box" aria-hidden="true" />Improved ranking (v2): corroboration across services, bounded repeat feedback and fairer evidence.</label>
          <span className="k">Mobile data allowance</span>
          <div><label className="numrow"><input type="number" defaultValue={100} /> MB a day on mobile data</label></div>
          <span className="k">Microphone</span>
          <div><select aria-label="Microphone for the search bar"><option>System default</option></select></div>
        </div>
        <button type="button">Reset the app to defaults</button>
      </section>
      <section className="card" aria-labelledby="yt-h">
        <h2 id="yt-h">YouTube sign-in</h2>
        <button type="button">Sign in to YouTube</button>
        <label className="chk"><input type="checkbox" /><span className="box" aria-hidden="true" /><span>Prefer explicit versions of songs</span></label>
        <details><summary>Advanced: paste exported cookies instead</summary><textarea aria-label="Cookies" /></details>
      </section>
      {car && <section className="card" aria-labelledby="car-h"><h2 id="car-h">Android Auto</h2></section>}
      <section className="card" aria-labelledby="st-h"><h2 id="st-h">Storage and downloads</h2></section>
    </div>
  );
}
const root = () => document.querySelector<HTMLElement>('.settings')!;
const box = () => screen.getByRole('searchbox', { name: 'Search settings' }) as HTMLInputElement;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const found = () => within(screen.getByRole('list', { name: 'Matching settings' })).getAllByRole('button').map((b) => b.textContent);

describe('the index, read from the page', () => {
  it('lists headings, labelled controls, bare controls and buttons, each under its headings', () => {
    render(<Page />);
    const all = collectSettings(root());
    const by = (label: string) => all.find((e) => e.label === label)!;
    expect(by('App volume')).toMatchObject({ path: ['Volume'], kind: 'setting', icon: 'volume' });
    expect(by('App volume').help).toMatch(/How loud/);
    expect(by('App volume').focus?.id).toBe('vol');
    expect(by('Equalizer on').path).toEqual(['Audio', '10-band equalizer']);
    expect(by('Preamp')).toMatchObject({ path: ['Audio', '10-band equalizer'], icon: 'audio' });
    expect(by('Longest run of one genre').focus?.tagName).toBe('SELECT'); // not "…genreOff3"
    expect(by('Improved ranking (v2)').path).toEqual(['Ranking engine']); // a sentence is shown by its opening
    expect(by('Advanced: paste exported cookies instead').focus?.tagName).toBe('SUMMARY'); // a short name is kept whole
    expect(by('MB a day on mobile data').path).toEqual(['Mobile data allowance']);
    expect(by('Microphone for the search bar').path).toEqual(['Microphone']);
    expect(by('Reset the app to defaults').kind).toBe('action');
    expect(by('Cookies').path).toEqual(['YouTube sign-in', 'Advanced: paste exported cookies instead']);
    expect(by('10-band equalizer')).toMatchObject({ kind: 'section', path: ['Audio'], icon: 'audio' });
    expect(all.some((e) => e.label === 'Settings' || e.label === 'Search settings' || e.label.startsWith('Go to'))).toBe(false);
  });

  it('the menu is the sections this device shows, in page order', () => {
    render(<Page />);
    expect(navSections(root()).map((s) => s.short)).toEqual(['Volume', 'Discovery', 'Audio', 'Equalizer', 'Data allowance', 'Microphone', 'YouTube', 'Storage']);
    cleanup();
    render(<Page car />);
    expect(navSections(root()).map((s) => s.short)).toContain('Android Auto');
  });

  it('search wants every word; a name that starts with it comes before a mention in the help', () => {
    render(<Page />);
    const all = collectSettings(root());
    const names = (q: string) => searchSettings(all, q).map((e) => e.label);
    expect(names('mood')[0]).toBe('Follow my listening mood');
    expect(names('eq')[0]).toBe('Equalizer on');
    expect(names('equalizer')).toEqual(expect.arrayContaining(['10-band equalizer', 'Equalizer on', 'Preamp']));
    expect(names('loud')).toEqual(['App volume']); // from its help line
    expect(names('youtube explicit')).toEqual(['Prefer explicit versions of songs']);
    expect(names('cookies')[0]).toBe('Cookies');
    expect(names('RÉSET')).toEqual(['Reset the app to defaults']);
    expect(names('zzz')).toEqual([]);
    expect(names('   ')).toEqual([]);
    expect(searchSettings(all, 'e', 3).length).toBe(3);
  });
});

describe('the icon menu', () => {
  it('shows each section as an icon and a name, and goes there', () => {
    render(<Page />);
    const menu = screen.getByRole('navigation', { name: 'Settings sections' });
    const tiles = within(menu).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual(['Volume', 'Discovery', 'Audio', 'Equalizer', 'Data allowance', 'Microphone', 'YouTube', 'Storage']);
    expect(tiles.every((t) => t.querySelector('svg'))).toBe(true);
    const h = document.getElementById('st-h')!;
    const scroll = vi.fn();
    h.scrollIntoView = scroll;
    fireEvent.click(within(menu).getByRole('button', { name: 'Go to Storage and downloads' }));
    expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' }); // at once: the page is too long to glide
    expect(document.activeElement).toBe(h);
    expect(h.classList.contains('snav-found')).toBe(true);
  });

  it('picks up a section that appears later', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<Page />);
    expect(screen.queryByRole('button', { name: 'Go to Android Auto' })).toBeNull();
    rerender(<Page car />);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByRole('button', { name: 'Go to Android Auto' })).toBeTruthy();
  });
});

describe('live search', () => {
  it('lists matches as you type, with where each one is, in place of the menu', () => {
    render(<Page />);
    type('mood');
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
    expect(found()[0]).toBe('Follow my listening moodDiscovery');
    type('');
    expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeTruthy();
  });

  it('choosing a match goes to the control, focuses it and opens what hid it', () => {
    render(<Page />);
    type('cookies');
    const area = screen.getByLabelText('Cookies') as HTMLTextAreaElement;
    const scroll = vi.fn();
    area.scrollIntoView = scroll;
    fireEvent.click(within(screen.getByRole('list', { name: 'Matching settings' })).getAllByRole('button')[0]!);
    expect((area.closest('details') as HTMLDetailsElement).open).toBe(true);
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }));
    expect(document.activeElement).toBe(area);
  });

  it('Enter goes to the first match; Escape and the clear button empty the field', () => {
    render(<Page />);
    type('explicit');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect((document.activeElement as HTMLInputElement).type).toBe('checkbox');
    expect(document.activeElement?.closest('label')?.classList.contains('snav-found')).toBe(true);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(box().value).toBe('');
    type('vol');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(box().value).toBe('');
    expect(document.activeElement).toBe(box());
  });

  it('arrow keys walk the matches and back to the field', () => {
    render(<Page />);
    type('e');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    const items = within(screen.getByRole('list', { name: 'Matching settings' })).getAllByRole('button');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'ArrowUp' });
    fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(box());
  });

  it('says so when nothing matches, and tells a screen reader how many did', () => {
    render(<Page />);
    type('zzzz');
    expect(screen.getByText(/No settings match/)).toBeTruthy();
    expect(screen.getByText('No settings found')).toBeTruthy();
    type('explicit');
    expect(screen.getByText('1 setting found')).toBeTruthy();
  });
});

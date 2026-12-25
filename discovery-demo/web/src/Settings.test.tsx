// @vitest-environment happy-dom
import profileSource from './Profile.tsx?raw';
import settingsSource from './Settings.tsx?raw';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SettingsView } from './Settings';
import { api, type Settings } from './api';

vi.mock('./api', () => ({
  api: {
    health: () => new Promise(() => {}),
    status: () => new Promise(() => {}),
    exportData: vi.fn(),
  },
}));
vi.mock('./MicSettings', () => ({ MicSettings: () => null }));
afterEach(cleanup);
const saved: Settings = {
  fresh: false,
  adventurous: 0.5,
  audio: true,
  daily_mb: 100,
  request_mb: 20,
  sample_mode: false,
};
const props = (settings: Settings | null = saved, onSettings = vi.fn()) => ({
  settings,
  onSettings,
  onReset: vi.fn(),
  onResetTaste: vi.fn(),
});
const slider = () =>
  screen.getByRole('slider', { name: 'New songs per discovery' }) as HTMLInputElement;
const listening = () =>
  screen.getByRole('checkbox', { name: 'Discover while listening' }) as HTMLInputElement;

describe('Settings discovery controls', () => {
  it('puts Discovery before ranking and provides accessible bounds, output and description', () => {
    const { container } = render(<SettingsView {...props()} />);
    const section = screen.getByRole('region', { name: 'Discovery' });
    expect(within(section).getByRole('slider', { name: 'New songs per discovery' })).toBe(slider());
    expect(container.textContent!.indexOf('Discovery')).toBeLessThan(
      container.textContent!.indexOf('Ranking engine'),
    );
    // DISCOVERY-MAX-001: the ceiling is the queue the app fills on its own (START_QUEUE_TARGET = 100 songs), so a
    // listener can ask one discovery for the whole queue.
    expect([slider().min, slider().max, slider().step, slider().value]).toEqual([
      '5',
      '100',
      '1',
      '30',
    ]);
    const output = within(section).getByText('Up to 30 new songs per discovery');
    expect(output.tagName).toBe('OUTPUT');
    expect(output.getAttribute('for')).toBe(slider().id);
    expect(slider().getAttribute('aria-describedby')!.split(' ')).toContain(output.id);
    const help = document.getElementById('discovery-size-help')!;
    expect(slider().getAttribute('aria-describedby')!.split(' ')).toContain(help.id);
    expect(help.textContent).toMatch(/discovery may add/);
    expect(help.textContent).toMatch(/searched|listened/);
    expect(help.textContent).toMatch(/never removed/);
    expect(help.textContent).toMatch(/fewer/);
  });

  it('sets a bounded private audio cache independently of the number of queued songs', () => {
    const onSettings = vi.fn();
    const { rerender } = render(<SettingsView {...props(saved, onSettings)} />);
    const cache = screen.getByRole('slider', { name: 'Queue audio storage limit' }) as HTMLInputElement;
    expect([cache.min, cache.max, cache.step, cache.value]).toEqual(['0.25', '20', '0.25', '1']);
    fireEvent.change(cache, { target: { value: '2.5' } });
    expect(onSettings).toHaveBeenCalledExactlyOnceWith({ cache_gb: 2.5 });
    rerender(<SettingsView {...props({ ...saved, cache_gb: 2.5 }, onSettings)} />);
    expect(screen.getByText('2.5 GB')).toBeTruthy();
    expect(screen.getByText(/never deleted by this setting/i)).toBeTruthy();
  });

  it('draws every checkbox: the Aqua gel box is a sibling span, not the hidden input', () => {
    // `.chk input` is opacity:0 by design (airwave-window.css:284); the visible control is the
    // sibling `.box` span. Without it the row renders as bare text and cannot be seen or aimed at.
    render(<SettingsView {...props()} />);
    const boxes = document.querySelectorAll('.chk input[type=checkbox]');
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    for (const input of boxes) {
      expect(input.nextElementSibling?.classList.contains('box')).toBe(true);
    }
  });

  it('uses 30 and enabled for missing settings without saving over an existing value on mount', () => {
    const onSettings = vi.fn();
    const { rerender } = render(<SettingsView {...props(null, onSettings)} />);
    expect(slider().value).toBe('30');
    expect(listening().checked).toBe(true);
    rerender(
      <SettingsView
        {...props({ ...saved, queue_size: 47, discover_while_listening: false }, onSettings)}
      />,
    );
    expect(slider().value).toBe('47');
    expect(listening().checked).toBe(false);
    expect(onSettings).not.toHaveBeenCalled();
  });

  it.each([5, 31, 60, 100])('saves %i immediately on change, without pointer-up or blur', (value) => {
    const onSettings = vi.fn();
    const { rerender } = render(<SettingsView {...props(saved, onSettings)} />);
    fireEvent.change(slider(), { target: { value: String(value) } });
    expect(onSettings).toHaveBeenCalledExactlyOnceWith({ queue_size: value });
    rerender(<SettingsView {...props({ ...saved, queue_size: value }, onSettings)} />);
    expect(screen.getByText(`Up to ${value} new songs per discovery`)).toBeTruthy();
  });

  it('keeps the queue by default and lets listeners enable and disable automatic clearing', () => {
    const onSettings = vi.fn();
    const { rerender } = render(<SettingsView {...props(saved, onSettings)} />);
    const toggle = () => screen.getByRole('checkbox', { name: /Auto-clear the queue after 60 minutes/ });
    expect((toggle() as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle());
    expect(onSettings).toHaveBeenLastCalledWith({ queue_auto_clear: true });
    rerender(<SettingsView {...props({ ...saved, queue_auto_clear: true }, onSettings)} />);
    fireEvent.click(toggle());
    expect(onSettings).toHaveBeenLastCalledWith({ queue_auto_clear: false });
  });

  it('saves explicit opt-out and opt-in and explains the listening trigger', () => {
    const onSettings = vi.fn();
    const { rerender } = render(<SettingsView {...props(saved, onSettings)} />);
    fireEvent.click(listening());
    expect(onSettings).toHaveBeenLastCalledWith({ discover_while_listening: false });
    rerender(
      <SettingsView {...props({ ...saved, discover_while_listening: false }, onSettings)} />,
    );
    fireEvent.click(listening());
    expect(onSettings).toHaveBeenLastCalledWith({ discover_while_listening: true });
    const help = document.getElementById(listening().getAttribute('aria-describedby')!)!;
    expect(help.textContent).toMatch(/finish one from your now playing queue/);
    expect(help.textContent).toMatch(/skip or finish/);
    expect(help.textContent).toMatch(/5 or fewer\s+unplayed/);
    expect(help.textContent).toMatch(/open Discover and every five minutes/);
    expect(help.textContent).toMatch(/Stop to pause automatic searches/);
  });

  it('calls the allowance a discovery batch and keeps Profile terminology aligned', () => {
    render(<SettingsView {...props()} />);
    expect(screen.getByText(/MB for each discovery batch/)).toBeTruthy();
    expect(screen.queryByText('Per request')).toBeNull();
    expect(profileSource).toContain('<dt>New songs per discovery</dt>');
  });

  it('reuses Aqua dial thumbs with scoped 44px targets, wrapping and visible keyboard focus', () => {
    render(<SettingsView {...props()} />);
    expect(slider().closest('.dial')).not.toBeNull();
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'discovery-settings.css'),
      'utf8',
    );
    expect(css).toMatch(/\.discovery-settings__range input\s*\{[^}]*height: 44px;/);
    expect(css).toMatch(/\.discovery-settings__range input\s*\{[^}]*background-clip: content-box;/);
    expect(css).toMatch(/\.discovery-settings__toggle\s*\{[^}]*min-height: 44px;/);
    expect(css).toMatch(/\.discovery-settings__heading\s*\{[^}]*flex-wrap: wrap;/);
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:/);
    const source = settingsSource;
    expect(source).toContain("import './discovery-settings.css'");
    expect(source).not.toMatch(/onPointerUp|onMouseUp|onTouchEnd/);
  });
});


it('waits for settings pending in the App before exporting the database', async () => {
 const save=vi.spyOn(await import('./engine/save-json'),'saveJsonFile').mockResolvedValue(true);
 const exportApi=vi.spyOn(api,'exportData').mockResolvedValue({format:'airwave-discovery-export/1'});
 let release!:()=>void;
 const beforeExport=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));
 render(<SettingsView settings={saved} onSettings={vi.fn()} onReset={vi.fn()} onResetTaste={vi.fn()} beforeExport={beforeExport}/>);
 fireEvent.click(screen.getByRole('button',{name:'Export my data'}));
 expect(exportApi).not.toHaveBeenCalled();
 release();
 await screen.findByText('Exported jPlay data.');
 expect(exportApi).toHaveBeenCalledTimes(1);
 expect(save).toHaveBeenCalledWith('jplay-data.json',JSON.stringify({format:'airwave-discovery-export/1'},null,2));
 save.mockRestore();exportApi.mockRestore();
});

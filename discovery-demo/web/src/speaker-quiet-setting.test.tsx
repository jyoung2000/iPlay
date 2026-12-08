// @vitest-environment happy-dom
// SPEAKER-QUIET-002 (owner, 2026-12-08): "Add a toggle button for the 95% volume reduction when playing from speakers".
// SPEAKER-QUIET-001 plays the phone's own speaker 95% quieter; this is the switch for it, in the Volume card at the
// top of Settings. Only the Android app's native engine applies the rule, so the switch is drawn only there.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VolumeSetting } from './VolumeSetting';
import { volumeStore } from './volume-store';
import { speakerQuietStore } from './speaker-quiet-store';

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(join(here, f), 'utf8').replace(/\r\n/g, '\n');
const NAME = /quieter on the phone.s own speaker/i;

function asAndroidApp(): ReturnType<typeof vi.fn> {
  const engine = vi.fn();
  (window as unknown as { AirwaveNative?: unknown }).AirwaveNative = { engine };
  return engine;
}

beforeEach(() => {
  window.localStorage.clear();
  speakerQuietStore.reset();
  volumeStore.setLimits(2, '');
  volumeStore.set(0.8);
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});

describe('the phone speaker switch (SPEAKER-QUIET-002)', () => {
  it('is on until the listener turns it off, as SPEAKER-QUIET-001 asked', () => {
    expect(speakerQuietStore.on()).toBe(true);
  });

  it('is a switch in the Volume card of the Android app, on by default', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    const box = screen.getByRole('checkbox', { name: NAME }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.closest('.volset')).toBeTruthy();
    // Its help says what it does, and is wired to it so Settings search finds it by those words.
    const help = document.getElementById(box.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toMatch(/95%/);
    expect(help?.textContent).toMatch(/headphones/i);
    expect(help?.textContent).toMatch(/Bluetooth/);
    expect(help?.textContent).toMatch(/Android Auto/);
  });

  it('turns off and on, and is remembered on the device', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    const box = screen.getByRole('checkbox', { name: NAME }) as HTMLInputElement;
    fireEvent.click(box);
    expect(speakerQuietStore.on()).toBe(false);
    expect((screen.getByRole('checkbox', { name: NAME }) as HTMLInputElement).checked).toBe(false);
    expect(window.localStorage.getItem('airwave.speakerQuiet')).toBe('false');
    fireEvent.click(screen.getByRole('checkbox', { name: NAME }));
    expect(speakerQuietStore.on()).toBe(true);
    expect(window.localStorage.getItem('airwave.speakerQuiet')).toBe('true');
  });

  it('reads a saved choice back, and treats anything unreadable as on', () => {
    window.localStorage.setItem('airwave.speakerQuiet', 'false');
    speakerQuietStore.reload();
    expect(speakerQuietStore.on()).toBe(false);
    window.localStorage.setItem('airwave.speakerQuiet', 'garbage');
    speakerQuietStore.reload();
    expect(speakerQuietStore.on()).toBe(true);
  });

  it('leaves the volume slider alone either way', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    fireEvent.click(screen.getByRole('checkbox', { name: NAME }));
    expect(volumeStore.level()).toBe(0.8);
    expect((screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement).value).toBe('80');
  });

  it('is not drawn on Windows or in a browser, where nothing applies it', () => {
    render(<VolumeSetting />);
    expect(screen.queryByRole('checkbox', { name: NAME })).toBeNull();
  });

  it('goes back to on when Settings are reset', () => {
    speakerQuietStore.set(false);
    expect(src('App.tsx')).toMatch(/volumeStore\.reset\(\);\s*\n\s*speakerQuietStore\.reset\(\);/);
    speakerQuietStore.reset();
    expect(speakerQuietStore.on()).toBe(true);
    expect(window.localStorage.getItem('airwave.speakerQuiet')).toBeNull();
  });

  it('is sent to the Android engine, which applies it at the one master gain', () => {
    const player = src('Player.tsx');
    expect(player).toMatch(/useSyncExternalStore\(speakerQuietStore\.subscribe, speakerQuietStore\.on\)/);
    // SPEAKER-SILENT-001 sends its switch on the same settings message.
    expect(player).toMatch(/if \(native\) engineSend\(\{ op: 'settings', speakerQuiet: speakerQuiet, speakerSilent: speakerSilent \}\);/);
    expect(src('engine/native-engine.ts')).toMatch(/speakerQuiet\?: boolean/);
  });
});

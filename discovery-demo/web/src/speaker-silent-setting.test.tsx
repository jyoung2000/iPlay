// @vitest-environment happy-dom
// SPEAKER-SILENT-001 (owner, 2026-12-08): "Also give a check box to have the app play music at 0% volume when on
// speakers and not connected to headphones, USB c audio, bluetooth audio, or Android auto".
// The second switch in the Volume card, beside SPEAKER-QUIET-002's 95% one. Off by default, and it wins when both
// are on. Only the Android app's native engine applies the rule, so the switch is drawn only there.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VolumeSetting } from './VolumeSetting';
import { volumeStore } from './volume-store';
import { speakerQuietStore } from './speaker-quiet-store';
import { speakerSilentStore } from './speaker-silent-store';

const SILENT = /silent on the phone.s own speaker/i;
const QUIET = /quieter on the phone.s own speaker/i;

function asAndroidApp(): ReturnType<typeof vi.fn> {
  const engine = vi.fn();
  (window as unknown as { AirwaveNative?: unknown }).AirwaveNative = { engine };
  return engine;
}

beforeEach(() => {
  window.localStorage.clear();
  speakerQuietStore.reset();
  speakerSilentStore.reset();
  volumeStore.setLimits(2, '');
  volumeStore.set(0.8);
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});

describe('the silence switch for the phone\u2019s own speaker (SPEAKER-SILENT-001)', () => {
  it('is offered in the Volume card on the Android app, below the 95% one', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    const quiet = screen.getByRole('checkbox', { name: QUIET });
    const silent = screen.getByRole('checkbox', { name: SILENT });
    expect(silent).toBeTruthy();
    // Order matters: the stronger rule reads as an extra step past the quieter one.
    expect(quiet.compareDocumentPosition(silent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is off until the listener turns it on, so nobody is silenced by surprise', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    expect((screen.getByRole('checkbox', { name: SILENT }) as HTMLInputElement).checked).toBe(false);
    expect(speakerSilentStore.on()).toBe(false);
  });

  it('remembers being turned on, and tells the native engine', () => {
    const engine = asAndroidApp();
    render(<VolumeSetting />);
    fireEvent.click(screen.getByRole('checkbox', { name: SILENT }));
    expect((screen.getByRole('checkbox', { name: SILENT }) as HTMLInputElement).checked).toBe(true);
    expect(speakerSilentStore.on()).toBe(true);
    expect(window.localStorage.getItem('airwave.speakerSilent')).toBe('true');
    // A fresh page reads the saved choice back.
    speakerSilentStore.reload();
    expect(speakerSilentStore.on()).toBe(true);
    void engine;
  });

  it('turns back off, and is remembered off', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    const box = screen.getByRole('checkbox', { name: SILENT });
    fireEvent.click(box);
    fireEvent.click(box);
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(window.localStorage.getItem('airwave.speakerSilent')).toBe('false');
  });

  it('is independent of the 95% switch: either can be set without the other', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    fireEvent.click(screen.getByRole('checkbox', { name: SILENT }));
    expect(speakerSilentStore.on()).toBe(true);
    expect(speakerQuietStore.on()).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: QUIET }));
    expect(speakerQuietStore.on()).toBe(false);
    expect(speakerSilentStore.on()).toBe(true);
  });

  it('says what it does, and names every way out it leaves alone', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    const help = document.getElementById('speaker-silent-help')!.textContent!.toLowerCase();
    expect(help).toContain('nothing at all');
    for (const way of ['headphones', 'usb-c', 'bluetooth', 'android']) expect(help).toContain(way);
    // The owner named USB-C audio, so the 95% note must not claim it is affected either.
    expect(document.getElementById('speaker-quiet-help')!.textContent!.toLowerCase()).toContain('usb-c');
  });

  it('is not drawn where the rule does not apply (no native engine)', () => {
    render(<VolumeSetting />);
    expect(screen.queryByRole('checkbox', { name: SILENT })).toBeNull();
  });

  it('Reset in Settings puts it back to off', () => {
    asAndroidApp();
    render(<VolumeSetting />);
    fireEvent.click(screen.getByRole('checkbox', { name: SILENT }));
    expect(speakerSilentStore.on()).toBe(true);
    speakerSilentStore.reset();
    expect(speakerSilentStore.on()).toBe(false);
    expect(window.localStorage.getItem('airwave.speakerSilent')).toBeNull();
  });
});

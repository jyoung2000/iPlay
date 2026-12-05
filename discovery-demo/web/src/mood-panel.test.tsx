// @vitest-environment happy-dom
// MOOD-SET-001: the Discover page's "Listening mood" panel — see it, set it by genre and subgenre, lock or unlock it,
// leave it blank, or hand it back to listening.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MoodPanel, moodNote } from './MoodPanel';
import type { MoodManualState } from './api';

afterEach(cleanup);
const auto: MoodManualState = { mode: 'auto', locked: false, blank: false, genres: [], leading: ['Hip-hop', 'Jazz-hop'], confidence: 0.8, following: true };
const none: MoodManualState = { ...auto, leading: [], confidence: 0 };
const set: MoodManualState = { ...auto, mode: 'set', genres: [{ key: 'family:rock', label: 'Rock', color: '#c00' }], leading: ['Rock'] };
const locked: MoodManualState = { ...set, mode: 'locked', locked: true, confidence: 1 };
const lockedBlank: MoodManualState = { mode: 'locked', locked: true, blank: true, genres: [], leading: [], confidence: 0, following: true };
const btn = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const show = (state: MoodManualState | null, onPatch = vi.fn(async () => undefined)) => { render(<MoodPanel state={state} onPatch={onPatch} />); return onPatch; };

describe('seeing the mood', () => {
  it('following listening: the genres it leans on, and that it follows listening', () => {
    show(auto);
    expect(screen.getByRole('heading', { name: 'Listening mood' })).toBeTruthy();
    const chips = within(screen.getByRole('list', { name: 'Current mood' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(chips).toEqual(['Hip-hop', 'Jazz-hop']);
    expect(screen.getByText('Follows your listening')).toBeTruthy();
    expect(btn('Lock mood')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow my listening' })).toBeNull();
  });

  it('no mood yet says so and can still be set or locked', () => {
    show(none);
    expect(screen.queryByRole('list', { name: 'Current mood' })).toBeNull();
    expect(screen.getByText(moodNote(none))).toBeTruthy();
    expect(moodNote(none)).toMatch(/builds as you listen/);
    expect(btn('Choose genres').disabled).toBe(false);
  });

  it('set by hand, locked, and locked blank each say what they are', () => {
    show(set);
    expect(screen.getByText('Set by you')).toBeTruthy();
    expect(moodNote(set)).toMatch(/Listening can still move it/);
    cleanup();
    show(locked);
    expect(screen.getByText('Locked')).toBeTruthy();
    expect(btn('Unlock mood')).toBeTruthy();
    expect(moodNote(locked)).toMatch(/won.t change it/);
    cleanup();
    show(lockedBlank);
    expect(screen.getByText('Blank')).toBeTruthy();
    expect(moodNote(lockedBlank)).toMatch(/No mood/);
  });

  it('with mood following off in Settings it says so and offers to turn it on', () => {
    const on = vi.fn();
    render(<MoodPanel state={{ ...auto, following: false }} onPatch={vi.fn(async () => undefined)} onTurnOn={on} />);
    expect(screen.getByText(/switched off in Settings/)).toBeTruthy();
    fireEvent.click(btn('Turn on'));
    expect(on).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Lock mood' })).toBeNull();
  });

  it('waits quietly until the engine has answered', () => {
    show(null);
    expect(btn('Choose genres').disabled).toBe(true);
    expect(btn('Lock mood').disabled).toBe(true);
  });
});

describe('locking and unlocking', () => {
  it('Lock mood locks, Unlock mood unlocks, Follow my listening hands it back', () => {
    const p = show(auto);
    fireEvent.click(btn('Lock mood'));
    expect(p).toHaveBeenLastCalledWith({ locked: true });
    cleanup();
    const q = show(locked);
    fireEvent.click(btn('Unlock mood'));
    expect(q).toHaveBeenLastCalledWith({ locked: false });
    cleanup();
    const r = show(set);
    fireEvent.click(btn('Follow my listening'));
    expect(r).toHaveBeenLastCalledWith({ auto: true });
  });

  it('one request at a time: the buttons wait for the answer', async () => {
    let done = () => {};
    const p = show(auto, vi.fn(() => new Promise<undefined>((res) => { done = () => res(undefined); })));
    fireEvent.click(btn('Lock mood'));
    expect(btn('Lock mood').disabled).toBe(true);
    fireEvent.click(btn('Lock mood'));
    expect(p).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    expect(btn('Lock mood').disabled).toBe(false);
  });
});

describe('choosing genres', () => {
  const open = (s: MoodManualState) => { const p = show(s); fireEvent.click(btn('Choose genres')); return p; };

  it('opens a dialog with every family; a family opens to its subgenres', () => {
    open(auto);
    const dlg = screen.getByRole('dialog', { name: 'Set listening mood' });
    expect(within(dlg).getByRole('checkbox', { name: 'Rock' })).toBeTruthy();
    expect(within(dlg).getByRole('checkbox', { name: 'Hip-hop' })).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Rock subgenres' }));
    expect(within(dlg).getAllByRole('checkbox').length).toBeGreaterThan(9);
  });

  it('saves the families and subgenres picked, with the lock when asked for', () => {
    const p = open(auto);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Rock' }));
    fireEvent.change(within(dlg).getByRole('searchbox', { name: 'Search genres or subgenres' }), { target: { value: 'neo-soul' } });
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Neo-soul' }));
    fireEvent.click(within(dlg).getByRole('checkbox', { name: /Lock this mood/ }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save mood' }));
    expect(p).toHaveBeenLastCalledWith({ genres: ['family:rock', 'sub:neo-soul'], locked: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('starts from what is set, and saving with nothing chosen saves a blank mood', () => {
    const p = open(locked);
    const dlg = screen.getByRole('dialog');
    expect((within(dlg).getByRole('checkbox', { name: 'Rock' }) as HTMLInputElement).checked).toBe(true);
    expect((within(dlg).getByRole('checkbox', { name: /Lock this mood/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Clear all' }));
    expect(within(dlg).getByText(/Nothing chosen: a blank mood/)).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save blank mood' }));
    expect(p).toHaveBeenLastCalledWith({ genres: [], blank: true, locked: true });
  });

  it('a whole family ticks and holds its subgenres; search finds a subgenre by name', () => {
    open(auto);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Rock' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Rock subgenres' }));
    const subs = within(dlg).getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).disabled);
    expect(subs.length).toBeGreaterThan(3);
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: 'zzzz' } });
    expect(within(dlg).getByText('No matching genres.')).toBeTruthy();
  });

  it('a chosen genre is a button that takes it off again', () => {
    const p = open(locked);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Pop' }));
    const chosen = within(dlg).getByRole('list', { name: 'Chosen genres' });
    expect(within(chosen).getAllByRole('button').map((b) => b.textContent)).toEqual(['Rock', 'Pop']);
    fireEvent.click(within(chosen).getByRole('button', { name: 'Remove Rock' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save mood' }));
    expect(p).toHaveBeenLastCalledWith({ genres: ['family:pop'], locked: true });
  });

  it('Cancel and Escape change nothing', () => {
    const p = open(auto);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Rock' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(btn('Choose genres'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(p).not.toHaveBeenCalled();
  });

  it('no more than twelve can be chosen', () => {
    open(auto);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Rock subgenres' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Pop subgenres' }));
    const boxes = () => within(dlg).getAllByRole('checkbox').filter((c) => c.closest('.cdisc__check--sub')) as HTMLInputElement[];
    for (let i = 0; i < 12; i++) fireEvent.click(boxes()[i]!);
    expect(boxes().filter((c) => c.checked).length).toBe(12);
    expect(boxes().filter((c) => !c.checked).every((c) => c.disabled)).toBe(true);
    expect(within(dlg).getByText(/12 of 12/)).toBeTruthy();
  });
});

// @vitest-environment happy-dom
// MOOD-SET-001: the Discover page's "Listening mood" panel — see it, set it by genre and subgenre, lock or unlock it,
// leave it blank, or hand it back to listening.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MoodPanel, moodNote, moodTags } from './MoodPanel';
import { moodKeyLabel } from './engine/mood-manual';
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
    expect(btn('Edit listening mood').disabled).toBe(false);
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
    expect(btn('Edit listening mood').disabled).toBe(true);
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
  // MOOD-EDIT-001: the genre list opens from the + after the last tag, in edit mode, while the mood is unlocked.
  const open = (s: MoodManualState) => { const p = show(s); fireEvent.click(btn('Edit listening mood')); fireEvent.click(btn('Add genre or subgenre')); return p; };

  it('opens a dialog with every family; a family opens to its subgenres', () => {
    open(auto);
    const dlg = screen.getByRole('dialog', { name: 'Set listening mood' });
    expect(within(dlg).getByRole('checkbox', { name: 'Rock' })).toBeTruthy();
    expect(within(dlg).getByRole('checkbox', { name: 'Hip-hop' })).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Rock subgenres' }));
    expect(within(dlg).getAllByRole('checkbox').length).toBeGreaterThan(9);
  });

  it('saves the families and subgenres picked, with the lock when asked for', () => {
    const p = open(none);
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
    const p = open(set);
    const dlg = screen.getByRole('dialog');
    expect((within(dlg).getByRole('checkbox', { name: 'Rock' }) as HTMLInputElement).checked).toBe(true);
    expect((within(dlg).getByRole('checkbox', { name: /Lock this mood/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Clear all' }));
    expect(within(dlg).getByText(/Nothing chosen: a blank mood/)).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save blank mood' }));
    expect(p).toHaveBeenLastCalledWith({ genres: [], blank: true, locked: false });
  });

  it('can emphasize a style within a family and search subgenres by name', () => {
    const save = open(none);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Hip-hop' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show Hip-hop subgenres' }));
    const trap = within(dlg).getByRole('checkbox', { name: 'Trap' }) as HTMLInputElement;
    expect(trap.disabled).toBe(false);
    fireEvent.click(trap);
    expect(trap.checked).toBe(true);
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: 'zzzz' } });
    expect(within(dlg).getByText('No matching genres.')).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save mood' }));
    expect(save).toHaveBeenCalledWith({ genres: ['family:hip-hop', 'sub:trap'], locked: false });
  });

  it('a chosen genre is a button that takes it off again', () => {
    const p = open(set);
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Pop' }));
    const chosen = within(dlg).getByRole('list', { name: 'Chosen genres' });
    expect(within(chosen).getAllByRole('button').map((b) => b.textContent)).toEqual(['Rock', 'Pop']);
    fireEvent.click(within(chosen).getByRole('button', { name: 'Remove Rock' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save mood' }));
    expect(p).toHaveBeenLastCalledWith({ genres: ['family:pop'], locked: false });
  });

  it('Cancel and Escape change nothing', () => {
    const p = open(auto);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Rock' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(btn('Add genre or subgenre'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(p).not.toHaveBeenCalled();
  });

  it('no more than twelve can be chosen', () => {
    open(none);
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

// MOOD-ICONS-001 / MOOD-EDIT-001 (owner, 2026-12-06): "the lock button should just be an icon with a lock and edit listening
// mood should just be pencil ensure these are both inline. also in edit mode for listening mood the user should be able to
// invidiualy remove listening genres / subgenre tags and when listening mood unlocked and edit mode add a plus to the last tag".
describe('lock and edit are icons on the heading line', () => {
  it('both are icon buttons with no printed words, side by side in the heading row', () => {
    const { container } = render(<MoodPanel state={auto} onPatch={vi.fn(async () => undefined)} />);
    const tools = container.querySelector('.moodset__head > .moodset__tools')!;
    const buttons = [...tools.querySelectorAll('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Lock mood', 'Edit listening mood']);
    for (const b of buttons) {
      expect(b.textContent?.trim()).toBe('');
      expect(b.querySelector('svg')).toBeTruthy();
      expect(b.className).toMatch(/\biconbtn\b/);
    }
    expect(screen.queryByRole('button', { name: 'Choose genres' })).toBeNull();
  });

  it('the pencil switches edit mode on and off', () => {
    show(set);
    expect(btn('Edit listening mood').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Remove Rock' })).toBeNull();
    fireEvent.click(btn('Edit listening mood'));
    expect(btn('Edit listening mood').getAttribute('aria-pressed')).toBe('true');
    expect(btn('Remove Rock')).toBeTruthy();
    fireEvent.click(btn('Edit listening mood'));
    expect(screen.queryByRole('button', { name: 'Remove Rock' })).toBeNull();
  });
});

describe('edit mode', () => {
  const two: MoodManualState = { ...set, genres: [{ key: 'family:rock', label: 'Rock', color: '#c00' }, { key: 'sub:neo-soul', label: 'Neo-soul', color: '#0a0' }], leading: ['Rock'] };
  const edit = (s: MoodManualState) => { const p = show(s); fireEvent.click(btn('Edit listening mood')); return p; };

  it('takes one genre or subgenre off at a time and keeps the rest (and the lock)', () => {
    const p = edit(two);
    fireEvent.click(btn('Remove Neo-soul'));
    expect(p).toHaveBeenLastCalledWith({ genres: ['family:rock'] });
    cleanup();
    const q = edit({ ...two, mode: 'locked', locked: true });
    fireEvent.click(btn('Remove Rock'));
    expect(q).toHaveBeenLastCalledWith({ genres: ['sub:neo-soul'] });
  });

  it('taking the last tag off leaves a blank mood', () => {
    const p = edit(set);
    fireEvent.click(btn('Remove Rock'));
    expect(p).toHaveBeenLastCalledWith({ genres: [], blank: true });
  });

  it('a tag from the mood listening built can be taken off too: the others become the mood', () => {
    const p = edit(auto);
    expect(moodTags(auto).every((t) => t.key)).toBe(true);
    fireEvent.click(btn('Remove Hip-hop'));
    const body = (p.mock.lastCall as unknown[])[0] as { genres: string[] };
    expect(body.genres.map(moodKeyLabel)).toEqual(['Jazz-hop']);
  });

  it('a + after the last tag only while unlocked and editing', () => {
    edit(two);
    const items = within(screen.getByRole('list', { name: 'Current mood' })).getAllByRole('listitem');
    expect(within(items.at(-1)!).getByRole('button', { name: 'Add genre or subgenre' })).toBeTruthy();
    cleanup();
    edit({ ...two, mode: 'locked', locked: true });
    expect(screen.queryByRole('button', { name: 'Add genre or subgenre' })).toBeNull();
    expect(btn('Remove Rock')).toBeTruthy();
    cleanup();
    show(two);
    expect(screen.queryByRole('button', { name: 'Add genre or subgenre' })).toBeNull();
  });

  it('the + adds to the tags shown, including the ones listening built', () => {
    const p = edit(auto);
    fireEvent.click(btn('Add genre or subgenre'));
    const dlg = screen.getByRole('dialog');
    const chosen = within(dlg).getByRole('list', { name: 'Chosen genres' });
    expect(within(chosen).getAllByRole('button').map((b) => b.textContent)).toEqual(['Hip-hop', 'Jazz-hop']);
    fireEvent.click(within(dlg).getByRole('checkbox', { name: 'Rock' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save mood' }));
    const body = (p.mock.lastCall as unknown[])[0] as { genres: string[] };
    expect(body.genres.map(moodKeyLabel)).toEqual(['Hip-hop', 'Jazz-hop', 'Rock']);
  });

  it('with no mood yet, editing shows just the +', () => {
    edit(none);
    const items = within(screen.getByRole('list', { name: 'Current mood' })).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]!).getByRole('button', { name: 'Add genre or subgenre' })).toBeTruthy();
  });
});

it('explains how a new mood can be steered and when it is guiding Discover', () => {
  expect(moodNote({ ...auto, confidence: 0.2 })).toContain('Find similar');
  expect(moodNote(auto)).toContain('guiding Discover');
});

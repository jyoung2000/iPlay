// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SavedView } from './SavedView';
import { GLYPH_PATHS } from '@now-playing/aqua-ui/icons';
import { api, type PlaylistSummary } from './api';

const list = (id: string, name: string, genre: string): PlaylistSummary => ({
  id, name, created: 1, count: 1, unplayed: 1, discovery_ready: false,
  items: [{ key: id, added: 1, played: false, track: null, characteristics: { genres: [genre], bpm: null, duration: null,
    popularity: null, taste_fit: null, explicit: null, release_year: null } }],
});
const lists = [list('a', 'Café Nights', 'deep-house'), list('b', 'Gym', 'hip-hop')];
const mount = (data = lists) => render(<SavedView saved={[]} lists={data} onLists={vi.fn()} onPreview={vi.fn()} onRemoveSaved={vi.fn()} />);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('filters by name, subgenre and genre alias, and clears the filter', () => {
  mount();
  const search = screen.getByRole('searchbox');
  for (const value of ['cafe', 'deep house']) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByText('Café Nights')).toBeTruthy();
    expect(screen.queryByText('Gym')).toBeNull();
  }
  fireEvent.change(search, { target: { value: 'rap' } });
  expect(screen.getByText('Gym')).toBeTruthy();
  expect(screen.queryByText('Café Nights')).toBeNull();
  fireEvent.change(search, { target: { value: 'zzz' } });
  expect(screen.getByText('No matching playlists.')).toBeTruthy();
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByText('Gym')).toBeTruthy();
});

it('cancels holds on swipes, then renames the held list and requires confirmation before deletion', async () => {
  const edit = vi.spyOn(api, 'playlistEdit').mockResolvedValue({ lists });
  mount();
  const chip = screen.getByText('Gym');
  vi.useFakeTimers();
  fireEvent.pointerDown(chip, { button: 0, clientX: 1 });
  fireEvent.pointerMove(chip, { clientX: 30 });
  act(() => { vi.advanceTimersByTime(550); });
  expect(screen.queryByRole('group', { name: 'Playlist options' })).toBeNull();
  fireEvent.pointerDown(chip, { button: 0 });
  act(() => { vi.advanceTimersByTime(550); });
  vi.useRealTimers();
  expect(screen.getByRole('group', { name: 'Playlist options' })).toBeTruthy();
  click('Rename');
  fireEvent.change(screen.getByLabelText('Rename Gym'), { target: { value: ' Road ' } });
  click('Save name');
  await waitFor(() => expect(screen.queryByText('Save name')).toBeNull());
  expect(edit).toHaveBeenCalledWith('rename', { id: 'b', name: 'Road' });
  fireEvent.contextMenu(chip);
  click('Delete playlist');
  expect(edit).toHaveBeenCalledTimes(1);
  click('Confirm delete');
  await waitFor(() => expect(edit).toHaveBeenCalledWith('delete', { id: 'b' }));
});

it('retains the custom collection name across visits and can restore it without deleting likes', () => {
  const edit = vi.spyOn(api, 'playlistEdit');
  mount([]);
  const collection = () => screen.getByRole('button', {name: /^All saved\b/});
  const heart = collection().querySelector('svg path');
  expect(heart?.getAttribute('d')).toBe(GLYPH_PATHS['heart-filled']);
  fireEvent.contextMenu(collection());
  click('Rename');
  fireEvent.change(screen.getByLabelText('Rename All saved'), { target: { value: 'My picks' } });
  click('Save name');
  cleanup();
  mount([]);
  fireEvent.contextMenu(screen.getByRole('button', {name: /^My picks\b/}));
  click('Delete playlist');
  click('Confirm delete');
  click('New list');
  expect(screen.getByLabelText('New list name')).toBeTruthy();
  click('Cancel');
  click('Restore All saved');
  expect(collection()).toBeTruthy();
  expect(edit).not.toHaveBeenCalled();
});

// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { listeningHistory, recordPlayback } from './engine/listening-history';
import { ListeningHistory } from './ListeningHistory';

afterEach(() => { cleanup(); localStorage.clear(); });
it('lists repeated plays chronologically and clears history only after confirmation', async () => {
  for (const title of ['First', 'Second', 'First', 'Third']) recordPlayback(title, 'Artist');
  localStorage.setItem('queue', 'unchanged');
  render(<ListeningHistory />);
  const list = await screen.findByRole('list', { name: 'Songs played' });
  const titles = () => within(list).getAllByRole('listitem').map(li => li.querySelector('strong')?.textContent);
  expect(titles()).toEqual(['Third', 'First', 'Second', 'First']);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'old' } });
  expect(titles()).toEqual(['First', 'Second', 'First', 'Third']);
  fireEvent.click(screen.getByText('Clear history'));
  expect((await listeningHistory()).length).toBe(4);
  fireEvent.click(screen.getByText('Confirm clear'));
  await waitFor(() => expect(screen.queryByRole('list')).toBeNull());
  expect(await listeningHistory()).toEqual([]);
  expect(localStorage.getItem('queue')).toBe('unchanged');
});

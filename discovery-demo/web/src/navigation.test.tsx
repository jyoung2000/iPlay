// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useAppBack, usePageBack } from './navigation';

afterEach(cleanup);

it('unwinds a dialog, then artist or album, then tab actions, then tab history', () => {
  const previous = vi.fn(() => false);
  const close = vi.fn();
  const action = vi.fn(() => true);
  const escape = vi.fn();
  function Screen({ detail, dialog }: { detail: boolean; dialog: boolean }) {
    useAppBack(detail ? close : null, previous);
    usePageBack(action);
    return dialog ? <div role="dialog" onKeyDown={e => escape(e.key)} /> : null;
  }
  const view = render(<Screen detail dialog />);
  expect(window.__jplayBack?.()).toBe(true);
  expect(escape).toHaveBeenCalledWith('Escape');
  expect(close).not.toHaveBeenCalled();
  view.rerender(<Screen detail dialog={false} />);
  expect(window.__jplayBack?.()).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
  view.rerender(<Screen detail={false} dialog={false} />);
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
  expect(action).toHaveBeenCalledOnce();
  expect(previous).not.toHaveBeenCalled();
  action.mockReturnValue(false);
  expect(window.__jplayBack?.()).toBe(false);
  expect(previous).toHaveBeenCalledOnce();
  view.unmount();
  expect(window.__jplayBack).toBeUndefined();
});

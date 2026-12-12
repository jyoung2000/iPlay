// @vitest-environment happy-dom
import { it, expect } from 'vitest';
import { act, render } from '@testing-library/react';
import { makePlayhead, Playhead } from './Playhead';

it('twenty time updates redraw only the strip, leaving the parent mounted and idle', () => {
  const clock = makePlayhead();
  let renders = 0;
  function Parent() {
    renders++;
    return <Playhead clock={clock}>{s => <output>{s}</output>}</Playhead>;
  }
  const view = render(<Parent />);
  const before = renders;
  for (let i = 1; i <= 20; i++) act(() => clock.set(i / 4));
  expect(view.container.textContent).toBe('5');
  expect(renders).toBe(before);
  view.unmount();
});

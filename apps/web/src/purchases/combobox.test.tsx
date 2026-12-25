import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Combobox } from './combobox';

test('the list follows the highlight past what fits in it', async () => {
  // jsdom has no layout: rows of 40 px in a list that shows three.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function top(
    this: HTMLElement,
  ) {
    return 40 * [...(this.parentElement?.children ?? [])].indexOf(this);
  });
  const user = userEvent.setup();
  render(
    <Combobox
      aria-label="Supplier"
      text=""
      onText={vi.fn()}
      options={Array.from({ length: 10 }, (_, index) => ({
        key: String(index),
        content: `Shop ${String(index)}`,
      }))}
      listLabel="Suppliers found"
      onPick={vi.fn()}
      onEnter={vi.fn()}
    />,
  );
  await user.click(screen.getByRole('combobox'));
  const list = screen.getByRole('listbox');
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(list.scrollTop).toBe(0);
  await user.keyboard('{ArrowDown}');
  expect(list.scrollTop).toBe(40);
  await user.keyboard('{ArrowDown>6/}');
  expect(list.scrollTop).toBe(280);
  await user.keyboard('{ArrowDown}');
  expect(list.scrollTop).toBe(0);
  vi.restoreAllMocks();
});

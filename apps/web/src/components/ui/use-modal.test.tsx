import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';
import { Dialog } from './dialog';

// jsdom has no text caret, so the lost typing itself only shows in a real browser. These tests
// check what cures it there: the field that has the focus after a dialog closes is left and
// entered once more, by which Chrome puts the caret in it.

function Screen({ kind }: { kind: 'form' | 'confirm' }) {
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    document.querySelector<HTMLInputElement>('#search')?.focus();
  };
  return (
    <>
      <input id="search" aria-label="search" />
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        open
      </button>
      {kind === 'form' ? (
        <Dialog open={open} title="Form" onClose={close}>
          <input aria-label="amount" />
          <button type="button" onClick={close}>
            done
          </button>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={open}
          title="Sure?"
          body="Body"
          confirm="done"
          onConfirm={() => undefined}
          onClose={close}
        />
      )}
    </>
  );
}

function openAndWatch(kind: 'form' | 'confirm') {
  render(<Screen kind={kind} />);
  const search = screen.getByLabelText<HTMLInputElement>('search');
  search.value = '12345';
  search.focus();
  search.setSelectionRange(2, 2);
  fireEvent.click(screen.getByText('open'));
  screen.getByText('done').focus();
  const events: string[] = [];
  search.addEventListener('focus', () => events.push('focus'));
  search.addEventListener('blur', () => events.push('blur'));
  return { search, events };
}

test.each(['form', 'confirm'] as const)(
  'after the %s dialog closes, the search box is left and entered again',
  (kind) => {
    const { search, events } = openAndWatch(kind);
    fireEvent.click(screen.getByText('done'));
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(events.slice(-2)).toEqual(['blur', 'focus']);
    expect(search).toHaveFocus();
    expect(search.selectionStart).toBe(2);
  },
);

test('after Esc too', () => {
  const { search, events } = openAndWatch('form');
  fireEvent.keyDown(screen.getByText('done'), { key: 'Escape' });
  expect(document.querySelector('dialog[open]')).toBeNull();
  expect(events.slice(-2)).toEqual(['blur', 'focus']);
  expect(search).toHaveFocus();
});

test('a form inside starts empty every time', () => {
  openAndWatch('form');
  fireEvent.change(screen.getByLabelText('amount'), { target: { value: '9' } });
  fireEvent.click(screen.getByText('done'));
  fireEvent.click(screen.getByText('open'));
  expect(screen.getByLabelText('amount')).toHaveValue('');
});

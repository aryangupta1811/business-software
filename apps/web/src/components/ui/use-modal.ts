import { useEffect, useRef, type RefObject } from 'react';

/**
 * Shows a native `<dialog>` as a modal while `open` (ADR 0026), and hands typing back when it
 * closes. `firstField` is a selector for what takes the focus on opening, when that isn't the
 * dialog's first control.
 */
export function useModal(open: boolean, firstField?: string): RefObject<HTMLDialogElement | null> {
  const dialog = useRef<HTMLDialogElement>(null);

  // Before the effect below, so that it hears a close from there too.
  useEffect(() => {
    const element = dialog.current;
    element?.addEventListener('close', returnTyping);
    return () => {
      element?.removeEventListener('close', returnTyping);
    };
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      if (firstField !== undefined) element.querySelector<HTMLElement>(firstField)?.focus();
    }
    if (!open && element.open) element.close();
  }, [open, firstField]);

  return dialog;
}

/**
 * Chrome and Edge give the focus back when a dialog closes, but leave the text caret in the
 * dialog's own field. That field then goes away, and the page's field shows its focus ring while
 * every key (or scan) is lost. `focus()` on a field that already has the focus does nothing, so
 * leave it and enter it again: that puts the caret back where it was.
 */
function returnTyping() {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  field.blur();
  field.focus({ preventScroll: true });
}

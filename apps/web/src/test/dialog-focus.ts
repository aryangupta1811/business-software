import { vi } from 'vitest';

/**
 * For tests about where the focus goes: jsdom's stand-in for <dialog> (test/setup.ts) leaves it
 * alone. A browser focuses the box's first field, and gives the focus back when it closes. Call
 * it in `beforeEach`; the spies are undone after every test.
 */
export function focusLikeABrowser(): void {
  let opener: Element | null = null;
  type Method = (this: HTMLDialogElement) => void;
  const showModal: Method = Reflect.get(HTMLDialogElement.prototype, 'showModal');
  const close: Method = Reflect.get(HTMLDialogElement.prototype, 'close');
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function show(
    this: HTMLDialogElement,
  ) {
    opener = document.activeElement;
    showModal.call(this);
    this.querySelector<HTMLElement>('input, button')?.focus();
  });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function shut(
    this: HTMLDialogElement,
  ) {
    const wasOpen = this.open;
    close.call(this);
    // Nothing in a closed box can keep the focus.
    if (!wasOpen) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (opener instanceof HTMLElement) opener.focus();
  });
}

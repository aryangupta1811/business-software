import { useCallback, useEffect, useRef } from 'react';
import { isTextEntry, SCAN_GAP_MS, ScanBuffer } from '../items/scan';
import { isModalOpen } from '../shortcuts/keys';

/** On a box that reads a scan itself (the item search), or may hold one (the bill number). */
export const OWN_SCAN = { 'data-scan': 'own' } as const;

/**
 * A scan anywhere on the purchase entry adds the item. Unlike the counter, the cursor here is
 * usually in a quantity or a cost when the next item is scanned, and the scanner types its code
 * right into it: `onStart` is called before the first key of every burst, so the page can
 * remember the entry, and `onScan` gets the code, so it can put that entry back first. The
 * scan's Enter never reaches a button, so a scan can't save anything.
 */
export function useEntryScan({
  onStart,
  onScan,
}: {
  onStart: () => void;
  onScan: (code: string) => void;
}): void {
  const handlers = useRef({ onStart, onScan });
  useEffect(() => {
    handlers.current = { onStart, onScan };
  });
  useEffect(() => {
    const buffer = new ScanBuffer();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || isModalOpen()) return;
      const { target } = event;
      if (target instanceof Element && target.closest('[data-scan="own"]') !== null) return;
      if (!buffer.inBurst(event.timeStamp)) handlers.current.onStart();
      // Outside a text box a `/` or `?` inside a code must not reach the page's shortcuts.
      else if (!isTextEntry(target)) event.stopPropagation();
      const code = buffer.key(event.key, event.timeStamp);
      if (code === null) return;
      event.preventDefault();
      event.stopPropagation();
      handlers.current.onScan(code);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
}

/**
 * Resolves once no scan is being typed, in any box. An item found while the next one is being
 * scanned waits for that: moving the cursor would split the code, and taking the code back out
 * of the box (`onScan` above) would take the item off again.
 */
export function useScanDone(): () => Promise<void> {
  const lastKey = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      lastKey.current = event.key === 'Enter' ? Number.NEGATIVE_INFINITY : performance.now();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
  return useCallback(async () => {
    for (;;) {
      const left = lastKey.current + SCAN_GAP_MS - performance.now();
      if (left <= 0) return;
      await new Promise((resolve) => setTimeout(resolve, left));
    }
  }, []);
}

import { useRef } from 'react';

/**
 * One key per request (ADR 0007 rule 7): sending the same details again, after a lost answer or
 * a second Enter, keeps the key, so the server saves it once; other details get a new one.
 * `forget` after a save, so the same amount can be given again on purpose.
 */
export function useRequestKey() {
  const last = useRef<{ details: string; key: string } | null>(null);
  return {
    keyFor: (details: object): string => {
      const text = JSON.stringify(details);
      if (last.current?.details !== text) {
        last.current = { details: text, key: crypto.randomUUID() };
      }
      return last.current.key;
    },
    forget: () => {
      last.current = null;
    },
  };
}

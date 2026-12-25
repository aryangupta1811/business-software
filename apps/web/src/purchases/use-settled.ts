import { useEffect, useState } from 'react';

const SEARCH_DELAY_MS = 200;

/** The text once typing pauses, so the server is asked once and not on every key. */
export function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(text.trim());
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text]);
  return settled;
}

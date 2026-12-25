import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Input } from '../components/ui/input';
import { cn } from '../lib/cn';

export interface ComboboxOption {
  key: string;
  content: ReactNode;
}

/**
 * A search box with its results under it (the ARIA combobox pattern): the focus stays in the
 * box, the arrows move through the results and Enter takes one. The list opens with typing, a
 * click or an arrow, and Esc closes it.
 */
export function Combobox({
  text,
  onText,
  options,
  listLabel,
  onPick,
  onEnter,
  className,
  children,
  ...input
}: {
  text: string;
  onText: (text: string) => void;
  options: readonly ComboboxOption[];
  listLabel: string;
  /** A click on a result. */
  onPick: (index: number) => void;
  /** Enter, with the highlighted result, or null when the list isn't showing one. */
  onEnter: (text: string, highlighted: number | null) => void;
  /** What sits over the box: an icon, a key. */
  children?: ReactNode;
} & Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'children'>) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const showing = open && options.length > 0;
  const at = Math.min(highlight, Math.max(options.length - 1, 0));
  const list = useRef<HTMLUListElement>(null);

  // The arrows can go past what fits in the list.
  useEffect(() => {
    const box = list.current;
    const option = box?.children[at];
    if (!showing || box === null || !(option instanceof HTMLElement)) return;
    const { offsetTop, offsetHeight } = option;
    if (offsetTop < box.scrollTop) box.scrollTop = offsetTop;
    else if (offsetTop + offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = offsetTop + offsetHeight - box.clientHeight;
    }
  }, [at, showing]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!showing) {
        setOpen(true);
        setHighlight(0);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight((at + step + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const typed = event.currentTarget.value;
      // Pressed before the results came, it stays open for them.
      if (showing) setOpen(false);
      onEnter(typed, showing ? at : null);
    } else if (event.key === 'Escape' && showing) {
      event.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="relative">
      <Input
        {...input}
        role="combobox"
        aria-expanded={showing}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showing ? `${listId}-${String(at)}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          onText(event.target.value);
          setHighlight(0);
          setOpen(true);
        }}
        onClick={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
        className={className}
      />
      {children}
      <ul
        ref={list}
        id={listId}
        role="listbox"
        aria-label={listLabel}
        hidden={!showing}
        className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 min-w-72 overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-card"
      >
        {showing &&
          options.map((option, index) => (
            <li
              key={option.key}
              id={`${listId}-${String(index)}`}
              role="option"
              aria-selected={index === at}
              onMouseDown={(event) => {
                // Before the box loses the focus, which would close the list.
                event.preventDefault();
                setOpen(false);
                onPick(index);
              }}
              className={cn(
                'flex min-h-10 cursor-pointer items-center justify-between gap-4 px-3 py-2',
                'hover:bg-surface-muted aria-selected:bg-surface-muted',
              )}
            >
              {option.content}
            </li>
          ))}
      </ul>
    </div>
  );
}

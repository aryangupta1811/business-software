import {
  formatPaise,
  type CreditNoteSummary,
  type PrintSize,
  type ReceiptSize,
} from '@business-software/shared';
import { Printer } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { useDateWords } from '../lib/dates';

interface Printing {
  receiptSize: ReceiptSize;
  busy: boolean;
  onPrint: (note: { id: string }, size: PrintSize) => void;
}

/** Print on the counter's receipt paper, or on A4. */
export function CreditNotePrints({
  note,
  receiptSize,
  busy,
  onPrint,
}: Printing & { note: { id: string; number: string } }) {
  const { t } = useTranslation();
  const sizes = [
    { size: receiptSize === 80 ? '80' : '58', words: 'printReceipt' },
    { size: 'a4', words: 'printA4' },
  ] as const;
  return (
    <div className="flex flex-wrap gap-2">
      {sizes.map(({ size, words }) => (
        <Button
          key={size}
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => {
            onPrint(note, size);
          }}
        >
          <Printer aria-hidden="true" />
          {t(`bills.return.notes.${words}`, { size: receiptSize })}
          <span className="sr-only">, {t('bills.return.notes.of', { number: note.number })}</span>
        </Button>
      ))}
    </div>
  );
}

/** The credit notes of the picked bill, oldest first, each with its Print buttons. */
export function CreditNoteList({ notes, ...printing }: Printing & { notes: CreditNoteSummary[] }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-lg border border-border bg-surface px-4 py-3"
    >
      <h2 id={titleId} className="text-label font-medium text-muted">
        {t('bills.return.notes.title')}
      </h2>
      <ul className="divide-y divide-border tabular-nums">
        {notes.map((note) => (
          <li key={note.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2">
            <span className="font-medium">{note.number}</span>
            <span className="text-muted">{dates.day(note.businessDate)}</span>
            <span className="mr-auto font-medium">{formatPaise(note.refundPaise)}</span>
            <CreditNotePrints note={note} {...printing} />
          </li>
        ))}
      </ul>
    </section>
  );
}

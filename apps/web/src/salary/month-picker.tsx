import { addMonth } from '@business-software/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { useDateWords } from '../lib/dates';

/** The month's name between "previous" and "next"; `first` and `last` stop it at the ends. */
export function MonthPicker({
  month,
  first,
  last,
  onPick,
}: {
  month: string;
  first?: string;
  last: string;
  onPick: (month: string) => void;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  return (
    <div className="flex items-center gap-3">
      <Button
        variant="secondary"
        aria-label={t('salary.previous')}
        disabled={first !== undefined && month <= first}
        onClick={() => {
          onPick(addMonth(month, -1));
        }}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <h2 className="min-w-36 text-center text-section font-semibold" aria-live="polite">
        {words.month(month)}
      </h2>
      <Button
        variant="secondary"
        aria-label={t('salary.next')}
        disabled={month >= last}
        onClick={() => {
          onPick(addMonth(month, 1));
        }}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

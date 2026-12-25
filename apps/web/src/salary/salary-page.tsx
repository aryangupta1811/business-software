import { addMonth, businessDate, formatPaise, type SalaryRow } from '@business-software/shared';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useBranchScope } from '../branches/branch-scope-context';
import { Badge } from '../components/ui/badge';
import { Card } from '../components/ui/card';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import { LoadGate } from '../staff/load-gate';
import { rupeesText } from '../staff/record-form';
import { salaryLine } from '../staff/summary';
import { useSalaryMonth } from './api';
import { statusOf } from './labels';
import { MonthPicker } from './month-picker';

/**
 * A month's salaries (P2.4 design section 8): what is still to pay, what is out in advances, and
 * one row per person. Whoever left with a balance stays in the list (`05` #4). It opens on last
 * month, the one that is ready to finalize.
 */
export function SalaryPage({
  month: asked,
  onMonth,
}: {
  month: string | undefined;
  onMonth: (month: string) => void;
}) {
  const { t } = useTranslation();
  const scope = useBranchScope();
  const thisMonth = businessDate(new Date()).slice(0, 7);
  const month = asked ?? addMonth(thisMonth, -1);
  const view = useSalaryMonth(month, scope.param);
  const people = view.data?.people ?? [];
  const sum = (of: (row: SalaryRow) => number) => people.reduce((all, row) => all + of(row), 0);
  const open = people.filter((row) => row.slip.id === null && row.slip.daysOnRegister > 0).length;

  return (
    <div className="flex max-w-6xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-md text-muted">{t('salary.lead')}</p>
        <MonthPicker month={month} last={thisMonth} onPick={onMonth} />
      </div>
      <LoadGate queries={[view]}>
        {() => (
          <>
            <dl aria-label={t('salary.totals.label')} className="grid grid-cols-3 gap-4">
              <Total label={t('salary.totals.due')} value={rupeesText(sum((r) => r.duePaise))} />
              <Total
                label={t('salary.totals.advance')}
                value={rupeesText(sum((r) => r.advancePaise))}
              />
              <Total label={t('salary.totals.open')} value={String(open)} />
            </dl>
            <Card className="overflow-x-auto">
              <table className="w-full text-left">
                <caption className="sr-only">{t('nav.salary')}</caption>
                <thead className="border-b border-border text-label text-muted">
                  <tr>
                    <Heading>{t('salary.columns.name')}</Heading>
                    <Heading right>{t('salary.columns.days')}</Heading>
                    <Heading right>{t('salary.columns.payable')}</Heading>
                    <Heading right>{t('salary.columns.advance')}</Heading>
                    <Heading right>{t('salary.columns.due')}</Heading>
                    <Heading>{t('salary.columns.status')}</Heading>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {people.map((row) => (
                    <PersonRow key={row.userId} row={row} month={month} />
                  ))}
                </tbody>
              </table>
              {people.length === 0 && (
                <p className="px-4 py-10 text-center text-muted">{t('salary.empty')}</p>
              )}
            </Card>
          </>
        )}
      </LoadGate>
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <Card className="flex flex-col gap-1 px-5 py-4">
      <dt className="text-label text-muted">{label}</dt>
      <dd className="text-figure font-semibold tabular-nums">{value}</dd>
    </Card>
  );
}

function Heading({ right = false, children }: { right?: boolean; children: string }) {
  return (
    <th scope="col" className={cn('px-3 py-3 font-medium xl:px-4', right && 'text-right')}>
      {children}
    </th>
  );
}

function PersonRow({ row, month }: { row: SalaryRow; month: string }) {
  const { t } = useTranslation();
  const words = useDateWords();
  const status = statusOf(row);
  const { slip } = row;
  return (
    <tr className="hover:bg-surface-muted">
      <td className="px-3 py-2.5 xl:px-4">
        <div className="flex flex-col">
          <Link
            to="/salary/$id"
            params={{ id: row.userId }}
            search={{ month }}
            className="font-medium hover:underline"
          >
            {row.name}
          </Link>
          <span className="text-label text-muted">
            {row.leftOn !== null
              ? t('salary.left', { date: words.day(row.leftOn) })
              : slip.rate !== null && salaryLine(t, slip.rate)}
          </span>
        </div>
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums xl:px-4">{slip.daysOnRegister}</td>
      <td className="px-3 py-2.5 text-right font-medium tabular-nums xl:px-4">
        {slip.rate === null ? '–' : formatPaise(slip.payablePaise)}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums xl:px-4">
        {row.advancePaise === 0 ? '–' : formatPaise(row.advancePaise)}
      </td>
      <td
        className={cn(
          'px-3 py-2.5 text-right tabular-nums xl:px-4',
          row.duePaise > 0 && 'font-semibold text-warning',
        )}
      >
        {row.duePaise === 0 ? '–' : formatPaise(row.duePaise)}
      </td>
      <td className="px-3 py-2.5 xl:px-4">
        <Badge tone={status.tone}>{t(`salary.status.${status.key}`)}</Badge>
      </td>
    </tr>
  );
}

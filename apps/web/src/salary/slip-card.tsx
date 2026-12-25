import {
  type SalaryAdjustmentView,
  type SalaryRow,
  type SalarySlip,
} from '@business-software/shared';
import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { hoursOf } from '../attendance/labels';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import { rupeesText } from '../staff/record-form';
import { salaryLine } from '../staff/summary';
import { signedPaise } from './labels';

/**
 * One month's pay as a column that adds up (`05` #10–#19), with the days it came from beside it.
 * The same card shows a draft and a finalized month; a finalized one has nothing left to press.
 */
export function SlipCard({
  slip,
  name,
  block,
  daysLink,
  onRemove,
  actions,
}: {
  slip: SalarySlip;
  name: string;
  block: SalaryRow['block'];
  /** Whose days "See the days" opens; null when this login can't see them. */
  daysLink: string | null;
  /** Takes an adjustment off; null when it can't be. */
  onRemove: ((adjustment: SalaryAdjustmentView) => void) | null;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const month = words.month(slip.month);
  const finalized = slip.id !== null;
  const additions = slip.adjustments.filter((one) => one.kind === 'addition');
  const cuts = slip.adjustments.filter((one) => one.kind !== 'addition');
  const daily = slip.rate?.kind === 'daily' ? slip.rate.amountPaise : null;
  // A daily wage is paid by the day, to the half; a monthly salary by the days on the register.
  const days = (count: number) => t('salary.days', { count });

  return (
    <Card role="region" aria-label={t('salary.slip.title', { month })}>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <CardTitle>{t('salary.slip.title', { month })}</CardTitle>
          <p className="text-muted">
            {slip.rate === null ? t('salary.slip.noRate') : salaryLine(t, slip.rate)}
          </p>
        </div>
        <div className="flex gap-2">
          {slip.settlement && <Badge tone="info">{t('salary.slip.settlement')}</Badge>}
          <Badge tone={finalized ? 'success' : 'neutral'}>
            {t(finalized ? 'salary.status.finalized' : 'salary.slip.draft')}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="grid gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,1fr)_13rem]">
        <div className="flex flex-col gap-4">
          <table className="w-full self-start text-left">
            <caption className="sr-only">{t('salary.slip.title', { month })}</caption>
            <tbody>
              <Line
                label={t('salary.slip.basic')}
                hint={
                  daily !== null
                    ? days(Math.round((2 * slip.basicPaise) / daily) / 2)
                    : t('salary.slip.ofDays', {
                        days: slip.daysOnRegister,
                        total: slip.daysInMonth,
                      })
                }
                paise={slip.basicPaise}
              />
              {daily === null && slip.absentHalfDays > 0 && (
                <Line
                  label={t('salary.slip.absent')}
                  hint={[
                    days(slip.absentHalfDays / 2),
                    ...(slip.leaveBeyondQuota > 0
                      ? [
                          t('salary.slip.leaveBeyond', {
                            count: slip.leaveBeyondQuota,
                            quota: slip.paidLeavesPerMonth,
                          }),
                        ]
                      : []),
                  ].join(', ')}
                  paise={-slip.absentPaise}
                />
              )}
              {slip.extraHalfDays > 0 && (
                <Line
                  label={t('salary.slip.offDayWork')}
                  hint={days(slip.extraHalfDays / 2)}
                  paise={slip.offDayWorkPaise}
                />
              )}
              {slip.overtimeMinutes > 0 && (
                <Line
                  label={t('salary.slip.overtime')}
                  hint={
                    slip.overtimeRatePaise === null
                      ? t('attendance.hours', { count: hoursOf(slip.overtimeMinutes) })
                      : t('salary.slip.overtimeAt', {
                          time: t('attendance.hours', { count: hoursOf(slip.overtimeMinutes) }),
                          amount: rupeesText(slip.overtimeRatePaise),
                        })
                  }
                  paise={slip.overtimePaise}
                />
              )}
              {[...additions, ...cuts].map((one) => (
                <Line
                  key={one.id}
                  label={t(`salary.adjust.kinds.${one.kind}`)}
                  hint={one.reason}
                  paise={one.kind === 'addition' ? one.amountPaise : -one.amountPaise}
                  action={
                    onRemove !== null && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('salary.adjust.removeNamed', { reason: one.reason })}
                        onClick={() => {
                          onRemove(one);
                        }}
                      >
                        {t('salary.adjust.remove')}
                      </Button>
                    )
                  }
                />
              ))}
              {slip.recoveryPaise > 0 && (
                <Line
                  label={t('salary.slip.recovery')}
                  hint={t('salary.slip.advanceAfter', {
                    amount: rupeesText(slip.advanceAfterPaise),
                  })}
                  paise={-slip.recoveryPaise}
                />
              )}
              {slip.roundOffPaise !== 0 && (
                <Line label={t('salary.slip.roundOff')} paise={slip.roundOffPaise} />
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-border">
                <th scope="row" className="pt-3 text-section font-semibold">
                  {t('salary.slip.payable')}
                </th>
                <td
                  data-testid="payable"
                  className="pt-3 text-right text-figure font-semibold tabular-nums"
                >
                  {signedPaise(slip.payablePaise)}
                </td>
              </tr>
            </tfoot>
          </table>

          {finalized && slip.payablePaise > 0 && (
            <p className={slip.unpaidPaise > 0 ? 'text-warning' : 'text-success'}>
              {slip.unpaidPaise > 0
                ? t('salary.slip.unpaid', { amount: rupeesText(slip.unpaidPaise) })
                : t('salary.slip.paid')}
            </p>
          )}
          {!finalized && slip.settlement && (
            <p className="text-muted">{t('salary.slip.settlementNote', { name })}</p>
          )}
          {slip.warnings.map((warning) => (
            <p
              key={warning}
              className="flex items-start gap-2.5 rounded-lg bg-warning-soft px-4 py-3 text-warning"
            >
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {t(`salary.warnings.${warning}`)}
            </p>
          ))}
          {block !== null && block !== 'already_finalized' && (
            <p className="text-muted">
              {t(`salary.blocks.${block}`, { amount: rupeesText(slip.overDeductedPaise) })}
            </p>
          )}
          {actions}
        </div>
        <DayCountsList slip={slip} daysLink={daysLink} />
      </CardContent>
    </Card>
  );
}

function Line({
  label,
  hint,
  paise,
  action,
}: {
  label: string;
  hint?: string;
  paise: number;
  action?: ReactNode;
}) {
  return (
    <tr>
      <th scope="row" className="py-1.5 pr-4 font-normal">
        <span className="flex flex-wrap items-center gap-x-2">
          {label}
          {action}
        </span>
        {hint !== undefined && <span className="block text-label text-muted">{hint}</span>}
      </th>
      <td
        className={cn(
          'py-1.5 text-right align-top whitespace-nowrap tabular-nums',
          paise < 0 && 'text-danger',
        )}
      >
        {signedPaise(paise)}
      </td>
    </tr>
  );
}

/** The month's days in short (late days show here and take nothing off, `05` #14). */
function DayCountsList({ slip, daysLink }: { slip: SalarySlip; daysLink: string | null }) {
  const { t } = useTranslation();
  const { counts } = slip;
  const rows: [string, number][] = [
    [t('attendance.month.present'), counts.present],
    [t('attendance.month.halfDay'), counts.halfDay],
    [t('attendance.month.absent'), counts.absent],
    [t('attendance.month.paidLeave'), counts.paidLeave],
    [t('attendance.month.weeklyOff'), counts.weeklyOff],
    [t('attendance.month.holiday'), counts.holiday],
    [t('attendance.month.lateCount'), counts.late],
  ];
  return (
    <div className="flex flex-col gap-3 self-start rounded-lg bg-surface-muted/50 px-4 py-3">
      <dl className="flex flex-col gap-1.5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-muted">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {daysLink !== null && (
        <Link
          to="/attendance/month"
          search={{ userId: daysLink, month: slip.month }}
          className="text-accent underline-offset-4 hover:underline"
        >
          {t('salary.slip.days')}
        </Link>
      )}
    </div>
  );
}

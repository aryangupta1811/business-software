// A staff login's own cards (08 #10): what they sold today, what is held at the branch and their
// month. Each shows what the page it opens shows.
import { type HeldBillView, type MonthView, type MySalesWidget } from '@business-software/shared';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { STATUS_TONE } from '../attendance/labels';
import { cn } from '../lib/cn';
import { rupees } from './format';
import { PAGE_LINK } from './page-links';
import { Empty, Figure, Row } from './parts';

/** How many held bills the card lists; the counter's list has them all. */
const HELD_ROWS = 5;

/** The shop's clock, whatever the computer's is set to. */
function useTimes() {
  const { i18n } = useTranslation();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';
  const format = (options: Intl.DateTimeFormatOptions) => (iso: string) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'Asia/Kolkata' }).format(new Date(iso));
  return {
    time: format({ timeStyle: 'short' }),
    dayAndTime: format({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
  };
}

export function MySalesBody({ data }: { data: MySalesWidget }) {
  const { t } = useTranslation();
  const { time } = useTimes();
  // A return of an older bill can come before today's first one: that must show.
  if (data.bills === 0 && data.returnedPaise === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Empty>{t('dashboard.mine.empty')}</Empty>
        <Link className={PAGE_LINK} to="/bill">
          {t('dashboard.sales.startBilling')}
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Figure value={rupees(data.netPaise)} caption={t('dashboard.sales.incl')} />
      <p className="text-muted">
        {t('dashboard.sales.bills', { count: data.bills })}
        {data.returnedPaise > 0 &&
          ` · ${t('dashboard.mine.lessReturns', {
            billed: rupees(data.billedPaise),
            returned: rupees(data.returnedPaise),
          })}`}
      </p>
      {data.recent.length > 0 && (
        <section aria-label={t('dashboard.mine.recent')} className="flex flex-col gap-1">
          <h3 className="text-label font-medium text-muted">{t('dashboard.mine.recent')}</h3>
          <ol className="divide-y divide-border">
            {data.recent.map((bill) => (
              <li key={bill.id} className="flex items-baseline gap-3 py-1.5 tabular-nums">
                <span className="font-medium">{bill.number}</span>
                <span className="flex-1 text-label text-muted">{time(bill.createdAt)}</span>
                <span className="font-medium">{rupees(bill.totalPaise)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <Link
        className={PAGE_LINK}
        to="/bills"
        search={{ from: data.date, to: data.date, mine: true }}
      >
        {t('dashboard.mine.see')}
      </Link>
    </div>
  );
}

export function HeldBody({ data }: { data: HeldBillView[] }) {
  const { t } = useTranslation();
  const { dayAndTime } = useTimes();
  if (data.length === 0) return <Empty>{t('billing.held.none')}</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <Figure
        value={String(data.length)}
        caption={t('dashboard.held.waiting', { count: data.length })}
      />
      <ul className="divide-y divide-border">
        {data.slice(0, HELD_ROWS).map((bill) => (
          <li key={bill.id} className="flex items-start justify-between gap-3 py-2">
            <span className="flex min-w-0 flex-col">
              <span title={bill.label ?? undefined} className="truncate font-medium">
                {bill.label ?? t('billing.held.noLabel')}
              </span>
              <span className="text-label text-muted">
                {t('billing.held.meta', {
                  count: bill.lineCount,
                  name: bill.heldBy.name,
                  time: dayAndTime(bill.heldAt),
                })}
              </span>
            </span>
            <span className="font-medium tabular-nums">{rupees(bill.totalPaise)}</span>
          </li>
        ))}
      </ul>
      <Link className={PAGE_LINK} to="/bill" search={{ held: true }}>
        {t('dashboard.held.open')}
      </Link>
    </div>
  );
}

export function MyMonthBody({ data, today }: { data: MonthView; today: string }) {
  const { t } = useTranslation();
  const now = data.days.find((day) => day.date === today)?.state ?? null;
  const { counts } = data;
  const leave =
    data.paidLeavesPerMonth > 0
      ? `${String(counts.paidLeave)} / ${String(data.paidLeavesPerMonth)}`
      : String(counts.paidLeave);
  const cells: [string, string][] = [
    [t('attendance.month.present'), String(counts.present)],
    [t('attendance.month.halfDay'), String(counts.halfDay)],
    [t('attendance.month.absent'), String(counts.absent)],
    [t('attendance.month.paidLeave'), leave],
  ];
  return (
    <div className="flex flex-col gap-3">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted">{t('dashboard.range.today')}</span>
        <span
          className={cn(
            'rounded-md px-2 py-0.5 text-label font-medium',
            now === null ? 'text-muted' : STATUS_TONE[now.status],
          )}
        >
          {now === null ? t('attendance.month.offRegister') : t(`attendance.status.${now.status}`)}
        </span>
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cells.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse rounded-lg bg-surface-muted px-3 py-2">
            <dt className="text-label text-muted">{label}</dt>
            <dd className="text-figure font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <dl className="grid gap-x-8 sm:grid-cols-3">
        <Row label={t('attendance.month.weeklyOff')} value={counts.weeklyOff} />
        <Row label={t('attendance.month.holiday')} value={counts.holiday} />
        <Row label={t('attendance.month.lateCount')} value={counts.late} />
      </dl>
      <Link className={PAGE_LINK} to="/attendance/month" search={{ userId: data.userId }}>
        {t('dashboard.myMonth.see')}
      </Link>
    </div>
  );
}

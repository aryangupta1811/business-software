import {
  addMonth,
  businessDate,
  formatPaise,
  REVERSIBLE_SALARY_KINDS,
  type Permission,
  type SalaryPersonView,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Banknote, FileDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ATTENDANCE_KEY } from '../api/attendance';
import { useSession } from '../api/session';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Kbd, KbdGroup } from '../components/ui/kbd';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import { PdfStatus } from '../printing/pdf-status';
import { usePdf } from '../printing/use-pdf';
import { keyLabels } from '../shortcuts/keys';
import { useShortcut } from '../shortcuts/use-shortcut';
import { LoadGate } from '../staff/load-gate';
import { rupeesText } from '../staff/record-form';
import { SalaryCard } from '../staff/salary-card';
import {
  removeAdjustment,
  SALARY_KEY,
  useSalaryMonth,
  useSalaryPerson,
  type MoneyKind,
} from './api';
import {
  AdjustmentDialog,
  FinalizeDialog,
  MoneyDialog,
  RecoveryDialog,
  ReverseDialog,
  WriteOffDialog,
} from './dialogs';
import { entryTitle, failureText, planText, signedPaise } from './labels';
import { MonthPicker } from './month-picker';
import { SlipCard } from './slip-card';

const PAY_KEYS = 'Alt+P';
const ADVANCE_KEYS = 'Alt+A';
const PDF_KEYS = 'Alt+D';

interface PageProps {
  id: string;
  /** From the address; undefined picks the month that most likely needs work. */
  month: string | undefined;
  onMonth: (month: string) => void;
}

/**
 * One person's salary (P2.4 design section 8): the two balances, a month's slip, the finalized
 * months and the ledger. Without "See salaries" it is "My salary": the same page, finalized months
 * only, with nothing to press (`05` #26).
 */
export function SalaryPersonPage(props: PageProps) {
  const person = useSalaryPerson(props.id);
  return (
    <LoadGate queries={[person]}>
      {() => person.data && <Loaded {...props} person={person.data} />}
    </LoadGate>
  );
}

/** The month they left; else last month, or their first if they only just joined. */
function usualMonth(person: SalaryPersonView, thisMonth: string): string {
  if (person.leftOn !== null) return person.leftOn.slice(0, 7);
  const [joined, last] = [person.joiningDate.slice(0, 7), addMonth(thisMonth, -1)];
  return joined > last ? joined : last;
}

type Asking =
  | { what: MoneyKind | 'adjust' | 'finalize' | 'plan' | 'writeOff' }
  | { what: 'reverse'; entry: { id: string; title: string } };

function Loaded({ id, month: asked, onMonth, person }: PageProps & { person: SalaryPersonView }) {
  const { t } = useTranslation();
  const words = useDateWords();
  const queryClient = useQueryClient();
  const session = useSession().data;
  const active = session?.state === 'active' ? session : null;
  const may = (permission: Permission) => active?.permissions.includes(permission) === true;
  // `staff.manage` is a switch no staff login can hold: it is the owner's.
  const isOwner = may('staff.manage');
  const own = active?.user.id === id;
  const canView = may('salary.view');
  // Nobody but the owner acts on their own salary (`05` #25).
  const acts = (permission: Permission) => may(permission) && !own;

  const thisMonth = businessDate(new Date()).slice(0, 7);
  const month = canView
    ? (asked ?? usualMonth(person, thisMonth))
    : (asked ?? person.slips[0]?.month ?? thisMonth);
  const monthView = useSalaryMonth(month, isOwner ? 'all' : undefined, canView);
  const row = monthView.data?.people.find((candidate) => candidate.userId === id);
  const slip = row?.slip ?? person.slips.find((one) => one.month === month);

  const [asking, setAsking] = useState<Asking | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: SALARY_KEY });
    // A finalized month locks its days on the register.
    void queryClient.invalidateQueries({ queryKey: ATTENDANCE_KEY });
  };
  const ask = (next: Asking) => {
    setNotice(null);
    setFailure(null);
    setAsking(next);
  };
  const saved = (message: string) => {
    setAsking(null);
    setNotice(message);
    refresh();
  };
  // Closing also reads again: a refusal means the page behind the dialog is out of date.
  const close = () => {
    setAsking(null);
    refresh();
  };
  const remove = async (adjustmentId: string) => {
    setNotice(null);
    setFailure(null);
    try {
      await removeAdjustment(adjustmentId);
      setNotice(t('salary.adjust.removed'));
    } catch (error) {
      setFailure(failureText(t, error));
    }
    refresh();
  };

  const canPay = acts('salary.pay') && person.duePaise > 0;
  const canGive = acts('salary.advance') && person.leftOn === null;
  useShortcut({
    keys: PAY_KEYS,
    description: 'salary.shortcuts.pay',
    group: 'general',
    action: () => {
      if (canPay) ask({ what: 'payments' });
    },
  });
  useShortcut({
    keys: ADVANCE_KEYS,
    description: 'salary.shortcuts.advance',
    group: 'general',
    action: () => {
      if (canGive) ask({ what: 'advances' });
    },
  });

  const monthName = words.month(month);
  const draft = slip === undefined || slip.id === null;
  const canAdjust = acts('salary.set') && draft && month >= person.joiningDate.slice(0, 7);
  const money = asking !== null && isMoney(asking.what) ? asking.what : null;

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      {canView && (
        <Link
          to="/salary"
          search={{ month }}
          className="inline-flex items-center gap-1.5 self-start text-accent underline-offset-4 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('salary.back')}
        </Link>
      )}
      {notice !== null && (
        <p role="status" className="rounded-lg bg-success-soft px-4 py-3 text-success">
          {notice}
        </p>
      )}
      {failure !== null && (
        <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
          {failure}
        </p>
      )}

      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5 px-6 py-5">
          <div className="flex min-w-0 flex-col gap-4">
            <div>
              <h2 className="truncate text-title font-semibold">{person.name}</h2>
              <p className="text-muted">
                {person.leftOn === null
                  ? t('salary.person.joined', { date: words.day(person.joiningDate) })
                  : t('salary.left', { date: words.day(person.leftOn) })}
              </p>
            </div>
            <dl className="flex flex-wrap gap-x-10 gap-y-3">
              <Balance
                label={t(own ? 'salary.person.ownDue' : 'salary.person.due')}
                paise={person.duePaise}
              />
              <Balance label={t('salary.person.advance')} paise={person.advancePaise} />
            </dl>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {acts('salary.advance') && person.advancePaise > 0 && (
              <Button
                variant="secondary"
                onClick={() => {
                  ask({ what: 'repayments' });
                }}
              >
                {t('salary.money.repayments.button')}
              </Button>
            )}
            {canGive && (
              <Button
                variant="secondary"
                aria-keyshortcuts={ADVANCE_KEYS}
                onClick={() => {
                  ask({ what: 'advances' });
                }}
              >
                {t('salary.money.advances.button')}
                <Keys keys={ADVANCE_KEYS} />
              </Button>
            )}
            {canPay && (
              <Button
                aria-keyshortcuts={PAY_KEYS}
                onClick={() => {
                  ask({ what: 'payments' });
                }}
              >
                <Banknote aria-hidden="true" />
                {t('salary.money.payments.button')}
                <Keys keys={PAY_KEYS} />
              </Button>
            )}
          </div>
        </CardContent>
        {(person.advancePaise > 0 || isOwner) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-6 py-3">
            <p className="mr-auto">
              <span className="text-muted">{t('salary.plan.label')}: </span>
              {planText(t, person.plan)}
            </p>
            {isOwner && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  ask({ what: 'plan' });
                }}
              >
                {t('salary.plan.change')}
              </Button>
            )}
            {isOwner && person.advancePaise > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  ask({ what: 'writeOff' });
                }}
              >
                {t('salary.writeOff.button')}
              </Button>
            )}
          </div>
        )}
      </Card>

      {canView && (
        <MonthPicker
          month={month}
          first={person.joiningDate.slice(0, 7)}
          // Someone who left can still get a correction in the month after this one.
          last={person.leftOn === null ? thisMonth : addMonth(thisMonth, 1)}
          onPick={onMonth}
        />
      )}
      <LoadGate queries={canView ? [monthView] : []}>
        {() => {
          const actions = (
            <div className="flex flex-wrap gap-3">
              {canAdjust && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    ask({ what: 'adjust' });
                  }}
                >
                  {t('salary.adjust.button')}
                </Button>
              )}
              {acts('salary.pay') && row?.block === null && (
                <Button
                  onClick={() => {
                    ask({ what: 'finalize' });
                  }}
                >
                  {t('salary.slip.finalize', { month: monthName })}
                </Button>
              )}
            </div>
          );
          if (
            slip === undefined ||
            (draft && slip.daysOnRegister === 0 && slip.adjustments.length === 0)
          ) {
            return (
              <Card>
                <CardContent className="flex flex-col gap-4">
                  <p className="text-muted">
                    {canView
                      ? t('salary.person.notInMonth', { name: person.name })
                      : t('salary.person.ownNone')}
                  </p>
                  {actions}
                </CardContent>
              </Card>
            );
          }
          return (
            <SlipCard
              slip={slip}
              name={person.name}
              block={row?.block ?? null}
              daysLink={own || may('attendance.view_all') ? id : null}
              onRemove={canAdjust ? (one) => void remove(one.id) : null}
              actions={slip.id === null ? actions : <SlipPdf id={slip.id} />}
            />
          );
        }}
      </LoadGate>

      {canView && (
        <SalaryCard
          person={{ id, name: person.name, joiningDate: person.joiningDate }}
          startMonth={row?.block === 'salary_not_set' ? month : undefined}
          canChange={acts('salary.set')}
        />
      )}
      <FinalizedMonths person={person} current={month} onMonth={onMonth} />
      <Ledger
        person={person}
        onReverse={
          isOwner
            ? (entry) => {
                ask({ what: 'reverse', entry });
              }
            : null
        }
      />

      <MoneyDialog kind={money} person={person} onSaved={saved} onClose={close} />
      <AdjustmentDialog
        open={asking?.what === 'adjust'}
        userId={id}
        month={month}
        monthName={monthName}
        onSaved={saved}
        onClose={close}
      />
      {slip !== undefined && (
        <FinalizeDialog
          open={asking?.what === 'finalize'}
          person={person}
          slip={slip}
          monthName={monthName}
          onSaved={saved}
          onClose={close}
        />
      )}
      <RecoveryDialog
        open={asking?.what === 'plan'}
        userId={id}
        plan={person.plan}
        onSaved={saved}
        onClose={close}
      />
      <WriteOffDialog
        open={asking?.what === 'writeOff'}
        person={person}
        onSaved={saved}
        onClose={close}
      />
      <ReverseDialog
        entry={asking?.what === 'reverse' ? asking.entry : null}
        onSaved={saved}
        onClose={close}
      />
    </div>
  );
}

const isMoney = (what: string): what is MoneyKind =>
  what === 'payments' || what === 'advances' || what === 'repayments';

function Keys({ keys }: { keys: string }) {
  return (
    <KbdGroup aria-hidden="true" className="opacity-80">
      {keyLabels(keys).map((label) => (
        <Kbd key={label}>{label}</Kbd>
      ))}
    </KbdGroup>
  );
}

function Balance({ label, paise }: { label: string; paise: number }) {
  return (
    <div>
      <dt className="text-label text-muted">{label}</dt>
      <dd className={cn('text-figure font-semibold tabular-nums', paise > 0 && 'text-warning')}>
        {formatPaise(paise)}
      </dd>
    </div>
  );
}

/** A finalized month's slip as an A4 PDF, for the owner or the person themselves (`05` #24, #25). */
function SlipPdf({ id }: { id: string }) {
  const { t } = useTranslation();
  const pdf = usePdf();
  const path = `/api/salary/slips/${id}/pdf`;
  useShortcut({
    keys: PDF_KEYS,
    description: 'salary.shortcuts.pdf',
    group: 'general',
    action: () => void pdf.download(path),
  });
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="secondary"
        aria-busy={pdf.phase(path) === 'making'}
        aria-keyshortcuts={PDF_KEYS}
        onClick={() => void pdf.download(path)}
      >
        <FileDown aria-hidden="true" />
        {t('printing.pdf.button')}
        <Kbd aria-hidden="true">{PDF_KEYS}</Kbd>
      </Button>
      <PdfStatus phase={pdf.phase(path)} />
    </div>
  );
}

/** Every finalized month, newest first; picking one shows its slip (`05` #23). */
function FinalizedMonths({
  person,
  current,
  onMonth,
}: {
  person: SalaryPersonView;
  current: string;
  onMonth: (month: string) => void;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('salary.months.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {person.slips.length === 0 ? (
          <p className="text-muted">{t('salary.months.none')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {person.slips.map((slip) => (
              <li key={slip.month} className="flex flex-wrap items-center gap-3 py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={slip.month === current}
                  className={cn('mr-auto', slip.month === current && 'bg-surface-muted')}
                  onClick={() => {
                    onMonth(slip.month);
                  }}
                >
                  {words.month(slip.month)}
                </Button>
                {slip.unpaidPaise > 0 ? (
                  <Badge tone="warning">
                    {t('salary.months.unpaid', { amount: rupeesText(slip.unpaidPaise) })}
                  </Badge>
                ) : (
                  <Badge tone="success">{t('salary.months.paid')}</Badge>
                )}
                <span className="min-w-28 text-right font-medium tabular-nums">
                  {formatPaise(slip.payablePaise)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function Ledger({
  person,
  onReverse,
}: {
  person: SalaryPersonView;
  onReverse: ((entry: { id: string; title: string }) => void) | null;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const reversed = new Set(person.entries.flatMap((entry) => entry.reversesEntryId ?? []));
  const cell = 'px-3 py-2.5 xl:px-4';
  return (
    <Card className="overflow-x-auto">
      <CardHeader className="pb-3">
        <CardTitle>{t('salary.ledger.title')}</CardTitle>
      </CardHeader>
      <table className="w-full text-left">
        <caption className="sr-only">{t('salary.ledger.title')}</caption>
        <thead className="border-y border-border text-label text-muted">
          <tr>
            <th scope="col" className={cn(cell, 'font-medium')}>
              {t('salary.ledger.date')}
            </th>
            <th scope="col" className={cn(cell, 'font-medium')}>
              {t('salary.ledger.what')}
            </th>
            <th scope="col" className={cn(cell, 'text-right font-medium')}>
              {t('salary.ledger.amount')}
            </th>
            <th scope="col" className={cn(cell, 'text-right font-medium')}>
              {t('salary.ledger.advanceAfter')}
            </th>
            <th scope="col" className={cn(cell, 'text-right font-medium')}>
              {t('salary.ledger.dueAfter')}
            </th>
            {onReverse !== null && (
              <th scope="col" className={cell}>
                <span className="sr-only">{t('salary.ledger.actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-border tabular-nums">
          {person.entries.map((entry) => {
            const title = entryTitle(t, words, entry);
            const date = words.day(entry.businessDate);
            const wasReversed = reversed.has(entry.id);
            // An advance that has partly come back can't be taken back any more (design section 6).
            const canReverse =
              REVERSIBLE_SALARY_KINDS.includes(entry.kind) &&
              !wasReversed &&
              person.advancePaise >= entry.advancePaise;
            return (
              <tr
                key={entry.id}
                className={cn('hover:bg-surface-muted', wasReversed && 'text-muted')}
              >
                <td className={cn(cell, 'whitespace-nowrap')}>{date}</td>
                <td className={cell}>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={cn(wasReversed && 'line-through')}>{title}</span>
                    {wasReversed && <Badge tone="warning">{t('salary.ledger.reversed')}</Badge>}
                  </span>
                  {entry.reason !== null && (
                    <span className="block text-label text-muted">{entry.reason}</span>
                  )}
                </td>
                <td className={cn(cell, 'text-right font-medium whitespace-nowrap')}>
                  {signedPaise(entry.advancePaise + entry.duePaise)}
                </td>
                <td className={cn(cell, 'text-right whitespace-nowrap')}>
                  {formatPaise(entry.advanceAfterPaise)}
                </td>
                <td className={cn(cell, 'text-right whitespace-nowrap')}>
                  {formatPaise(entry.dueAfterPaise)}
                </td>
                {onReverse !== null && (
                  <td className={cn(cell, 'text-right')}>
                    {canReverse && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('salary.reverse.buttonNamed', { what: title, date })}
                        onClick={() => {
                          onReverse({ id: entry.id, title: `${title}, ${date}` });
                        }}
                      >
                        {t('salary.reverse.button')}
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {person.entries.length === 0 && (
        <p className="px-4 py-8 text-center text-muted">{t('salary.ledger.empty')}</p>
      )}
    </Card>
  );
}

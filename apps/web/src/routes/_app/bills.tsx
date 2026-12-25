import {
  businessDate,
  creditNoteBlock,
  formatPaise,
  isCalendarDate,
  type BillCancellationView,
  type BillDetailView,
  type BillListItem,
  type CreditNoteView,
  type PrintSize,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { FileDown, FileText, MessageCircle, Printer, Search } from 'lucide-react';
import { useDeferredValue, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../api/session';
import { BillActions } from '../../bills/bill-actions';
import { CancelBillDialog, type BillToCancel } from '../../bills/cancel-dialog';
import { refreshAfterCorrection } from '../../bills/cancellation';
import { CreditNoteList, CreditNotePrints } from '../../bills/credit-notes';
import { CancelledNotice, ReturnedNotice } from '../../bills/outcome-notice';
import { ReturnDialog, type BillToReturn } from '../../bills/return-dialog';
import { billKeys, useBill, useBills } from '../../bills/use-bills';
import { useBranchScope } from '../../branches/branch-scope-context';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card } from '../../components/ui/card';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { Kbd } from '../../components/ui/kbd';
import { cn } from '../../lib/cn';
import { printSavedBill, printSavedCreditNote, sendOnWhatsApp } from '../../printing/actions';
import { PdfStatus } from '../../printing/pdf-status';
import { usePdf } from '../../printing/use-pdf';
import { useShortcut } from '../../shortcuts/use-shortcut';
import { LoadGate } from '../../staff/load-gate';

/**
 * The Bills page (P1.15 design section 4; `02` #32): the branch's bills, newest first, today's by
 * default, with the same printing and sharing keys as the counter's "Bill saved" panel. Staff
 * see their own branch's bills; the owner picks a branch or sees them all. The owner, and staff
 * with the switches, can cancel a bill on its own day or take its goods back (P1.16; `02` #13,
 * #15, #35, #37).
 */
export const Route = createFileRoute('/_app/bills')({
  component: Bills,
  staticData: { titleKey: 'nav.bills', permission: 'billing.sell', branchPicker: true },
  // The home page opens the bills behind a number: their days, and whose they are.
  validateSearch: (search: Record<string, unknown>): BillsSearch => ({
    // Named even when wrong: the router keeps the address's own value for a key left out here.
    from: isDate(search.from) ? search.from : undefined,
    to: isDate(search.to) ? search.to : undefined,
    mine: search.mine === true ? true : undefined,
  }),
});

interface BillsSearch {
  from?: string | undefined;
  to?: string | undefined;
  mine?: true | undefined;
}

const isDate = (value: unknown): value is string =>
  typeof value === 'string' && isCalendarDate(value);

/** The last thing done here, in words above the list. */
type Done =
  | { kind: 'cancelled'; number: string; view: BillCancellationView }
  | { kind: 'returned'; note: CreditNoteView };

type Action = 'idle' | 'busy' | 'printFailed' | 'noPhone' | 'whatsAppFailed';

function Bills() {
  const { t, i18n } = useTranslation();
  const session = useSession().data;
  const receiptSize = session?.state === 'active' ? session.printing.receiptSize : 80;
  const may = (permission: 'billing.cancel' | 'billing.return') =>
    session?.state === 'active' && session.permissions.includes(permission);
  const mayCancel = may('billing.cancel');
  const mayReturn = may('billing.return');
  const queryClient = useQueryClient();
  const scope = useBranchScope();
  const today = businessDate(new Date());
  const [search, setSearch] = useState('');
  const opened = Route.useSearch();
  const [from, setFrom] = useState(opened.from ?? today);
  const [to, setTo] = useState(opened.to ?? today);
  const [mine, setMine] = useState(opened.mine === true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [action, setAction] = useState<Action>('idle');
  const pdf = usePdf();
  const [asked, setAsked] = useState<BillToCancel | null>(null);
  const [returning, setReturning] = useState<BillToReturn | null>(null);
  const [savingReturn, setSavingReturn] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const searchId = useId();
  const bills = useBills({
    q: useDeferredValue(search),
    from,
    to,
    branch: scope.param,
    mine,
  });
  const rows = bills.data?.pages.flatMap((page) => page.bills) ?? [];
  const selected = rows.find((row) => row.id === chosen) ?? rows[0];
  const detail = useBill(
    selected?.id,
    mayCancel || (selected !== undefined && (selected.cancelled || selected.returned !== 'none')),
  );
  const notes = detail.data?.creditNotes ?? [];
  const isCancelled = selected?.cancelled === true || (detail.data?.cancellation ?? null) !== null;
  const returnBlock =
    selected === undefined || session?.state !== 'active'
      ? null
      : creditNoteBlock({
          cancelled: isCancelled,
          sameBranch: selected.branchId === session.branch.id,
          allReturned: selected.returned === 'all',
          document: selected.document,
          billDate: selected.businessDate,
          today,
        });
  const pdfPath = `/api/bills/${selected?.id ?? ''}/pdf`;
  const showBranch = rows.some((row) => row.branchId !== rows[0]?.branchId);

  const when = new Intl.DateTimeFormat(i18n.language === 'hi' ? 'hi-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });

  /** Every print from this page is a reprint: a copy of a bill that was saved before. */
  async function print(size: PrintSize) {
    if (selected === undefined || action === 'busy') return;
    setAction('busy');
    try {
      await printSavedBill({ id: selected.id, size, receiptSize, reprint: true });
      setAction('idle');
    } catch {
      setAction('printFailed');
    }
  }

  /** The credit notes made here that weren't printed yet: their first print is no reprint. */
  const unprinted = useRef(new Set<string>());

  async function printNote({ id }: { id: string }, size: PrintSize | 'auto') {
    setAction('busy');
    try {
      await printSavedCreditNote({ id, size, receiptSize, reprint: !unprinted.current.has(id) });
      unprinted.current.delete(id);
      setAction('idle');
    } catch {
      setAction('printFailed');
    }
  }

  async function share() {
    if (selected === undefined || isCancelled || action === 'busy') return;
    setAction('busy');
    try {
      setAction((await sendOnWhatsApp(selected.id)) ? 'idle' : 'noPhone');
    } catch {
      setAction('whatsAppFailed');
    }
  }

  function ask(bill: BillDetailView) {
    if (selected === undefined) return;
    // The row stays picked even if newer bills arrive above it.
    setChosen(selected.id);
    setDone(null);
    setAsked({ bill, customerName: selected.customerName });
  }

  function askReturn() {
    if (selected === undefined) return;
    setChosen(selected.id);
    setDone(null);
    const { id, number, businessDate, customerName } = selected;
    setReturning({ id, number, businessDate, customerName });
  }

  // No answer came, so the bill may be cancelled or its goods returned: the page reads again
  // once the box is closed.
  const unsure = useRef(false);

  function closeBox() {
    setAsked(null);
    setReturning(null);
    if (unsure.current) {
      unsure.current = false;
      refreshAfterCorrection(queryClient);
    }
  }

  function failed(outcome: 'refused' | 'unknown') {
    // With the box still open the next try may tell; if Esc closed it, there is none.
    if (outcome === 'unknown' && boxWasOpen.current) unsure.current = true;
    else refreshAfterCorrection(queryClient);
  }

  function cancelled(what: BillToCancel, view: BillCancellationView) {
    unsure.current = false;
    // Esc may have closed this box, and another may be open by now: that one stays.
    setAsked((now) => (now === what ? null : now));
    setDone({ kind: 'cancelled', number: what.bill.number, view });
    queryClient.setQueryData<BillDetailView>(billKeys.one(what.bill.id), {
      ...what.bill,
      cancellation: view,
      cancelBlock: 'already_cancelled',
    });
    refreshAfterCorrection(queryClient);
  }

  function returned(what: BillToReturn, note: CreditNoteView) {
    unsure.current = false;
    setReturning((now) => (now === what ? null : now));
    setDone({ kind: 'returned', note });
    refreshAfterCorrection(queryClient);
    unprinted.current.add(note.id);
    if (session?.state === 'active' && session.printing.autoPrint) void printNote(note, 'auto');
  }

  // When a box closes the browser gives the focus back to the button that opened it, which may
  // be off by now. This runs after that (a parent's effects run last).
  const boxWasOpen = useRef(false);
  const notice = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked !== null || returning !== null) {
      boxWasOpen.current = true;
      return;
    }
    if (!boxWasOpen.current) return;
    boxWasOpen.current = false;
    if (notice.current !== null) notice.current.focus();
    else if (document.activeElement === document.body) toolbar.current?.focus();
  }, [asked, returning]);

  useShortcut({
    keys: 'Alt+P',
    description: 'shortcuts.billPrintReceipt',
    group: 'general',
    action: () => void print(receiptSize === 80 ? '80' : '58'),
  });
  useShortcut({
    keys: 'Alt+A',
    description: 'shortcuts.billPrintA4',
    group: 'general',
    action: () => void print('a4'),
  });
  useShortcut({
    keys: 'Alt+W',
    description: 'shortcuts.billWhatsApp',
    group: 'general',
    action: () => void share(),
  });

  useShortcut({
    keys: 'Alt+D',
    description: 'shortcuts.billPdf',
    group: 'general',
    action: () => {
      if (selected !== undefined) void pdf.download(pdfPath);
    },
  });

  const clearDates = from !== '' || to !== '';

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <p className="text-muted">{t('bills.lead')}</p>
      <div className="flex flex-wrap items-end gap-4">
        <div className="relative min-w-64 flex-1">
          <label htmlFor={searchId} className="mb-1 block text-label font-medium">
            {t('bills.search')}
          </label>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute bottom-3 left-3 size-4 text-muted"
          />
          <Input
            id={searchId}
            type="search"
            className="pl-9"
            placeholder={t('bills.searchHint')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>
        <Field label={t('bills.from')}>
          {(props) => (
            <Input
              {...props}
              type="date"
              max={to === '' ? undefined : to}
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
              }}
              className="w-44"
            />
          )}
        </Field>
        <Field label={t('bills.to')}>
          {(props) => (
            <Input
              {...props}
              type="date"
              min={from === '' ? undefined : from}
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
              }}
              className="w-44"
            />
          )}
        </Field>
        {session?.state === 'active' && session.user.role === 'staff' && (
          <label className="flex h-10 items-center gap-2 text-muted">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={mine}
              onChange={(event) => {
                setMine(event.target.checked);
              }}
            />
            {t('bills.mine')}
          </label>
        )}
        {clearDates && (
          <Button
            variant="ghost"
            onClick={() => {
              setFrom('');
              setTo('');
            }}
          >
            {t('bills.allDates')}
          </Button>
        )}
      </div>

      {done?.kind === 'cancelled' && (
        <CancelledNotice ref={notice} number={done.number} cancellation={done.view} />
      )}
      {done?.kind === 'returned' && (
        <ReturnedNotice ref={notice} note={done.note}>
          <CreditNotePrints
            note={done.note}
            receiptSize={receiptSize}
            busy={action === 'busy'}
            onPrint={(note, size) => void printNote(note, size)}
            pdf={pdf}
          />
        </ReturnedNotice>
      )}

      <LoadGate queries={[bills]}>
        {() => (
          <>
            {selected !== undefined && (
              <div
                ref={toolbar}
                role="toolbar"
                tabIndex={-1}
                aria-label={t('bills.actionsFor', { number: selected.number })}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-4 py-3"
              >
                <p className="mr-auto flex items-center gap-2 font-medium">
                  {t('bills.selected', { number: selected.number })}
                  <BillBadge cancelled={isCancelled} returned={selected.returned} />
                </p>
                <Button
                  variant="secondary"
                  disabled={action === 'busy'}
                  aria-keyshortcuts="Alt+P"
                  onClick={() => void print(receiptSize === 80 ? '80' : '58')}
                >
                  <Printer aria-hidden="true" />
                  {t('billing.save.printReceipt', { size: receiptSize })}
                  <Kbd aria-hidden="true">Alt+P</Kbd>
                </Button>
                <Button
                  variant="secondary"
                  disabled={action === 'busy'}
                  aria-keyshortcuts="Alt+A"
                  onClick={() => void print('a4')}
                >
                  <FileText aria-hidden="true" />
                  {t('billing.save.printA4')}
                  <Kbd aria-hidden="true">Alt+A</Kbd>
                </Button>
                <Button
                  variant="secondary"
                  aria-busy={pdf.phase(pdfPath) === 'making'}
                  aria-keyshortcuts="Alt+D"
                  onClick={() => void pdf.download(pdfPath)}
                >
                  <FileDown aria-hidden="true" />
                  {t('printing.pdf.button')}
                  <Kbd aria-hidden="true">Alt+D</Kbd>
                </Button>
                <Button
                  variant="secondary"
                  disabled={action === 'busy' || isCancelled}
                  aria-keyshortcuts="Alt+W"
                  onClick={() => void share()}
                >
                  <MessageCircle aria-hidden="true" />
                  {t('billing.save.whatsApp')}
                  <Kbd aria-hidden="true">Alt+W</Kbd>
                </Button>
                <PdfStatus phase={pdf.phase(pdfPath)} className="basis-full" />
                {action !== 'idle' && action !== 'busy' && (
                  <p role="alert" className="basis-full text-label text-danger">
                    {t(`billing.save.${action}`)}
                  </p>
                )}
                <BillActions
                  row={selected}
                  detail={detail}
                  returnBlock={returnBlock}
                  mayReturn={mayReturn}
                  mayCancel={mayCancel}
                  busy={action === 'busy'}
                  saving={savingReturn}
                  onReturn={askReturn}
                  onCancel={ask}
                />
              </div>
            )}
            {notes.length > 0 && (
              <CreditNoteList
                notes={notes}
                receiptSize={receiptSize}
                busy={action === 'busy'}
                onPrint={(note, size) => void printNote(note, size)}
                pdf={pdf}
              />
            )}
            {selected !== undefined && selected.returned !== 'none' && detail.isLoadingError && (
              <div role="alert" className="flex items-center gap-3 text-muted">
                <p>{t('bills.return.notes.loadFailed')}</p>
                <Button variant="secondary" size="sm" onClick={() => void detail.refetch()}>
                  {t('staff.retry')}
                </Button>
              </div>
            )}
            {rows.length === 0 ? (
              <Card className="px-5 py-10 text-center text-muted">{t('bills.empty')}</Card>
            ) : (
              <Card className="overflow-hidden">
                <table className="w-full text-left">
                  <caption className="sr-only">{t('nav.bills')}</caption>
                  <thead className="border-b border-border text-label text-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('bills.columns.bill')}
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('bills.columns.when')}
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('bills.columns.customer')}
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('bills.columns.paidBy')}
                      </th>
                      <th scope="col" className="px-4 py-3 text-right font-medium">
                        {t('bills.columns.total')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {rows.map((row) => (
                      <BillRow
                        key={row.id}
                        row={row}
                        selected={row.id === selected?.id}
                        showBranch={showBranch}
                        when={when.format(new Date(row.createdAt))}
                        onSelect={() => {
                          setChosen(row.id);
                          setAction('idle');
                          setDone(null);
                        }}
                      />
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
            {bills.hasNextPage && (
              <div>
                <Button
                  variant="secondary"
                  disabled={bills.isFetchingNextPage}
                  onClick={() => void bills.fetchNextPage()}
                >
                  {t('bills.more')}
                </Button>
              </div>
            )}
          </>
        )}
      </LoadGate>

      <CancelBillDialog
        asked={asked}
        onDone={(view) => {
          if (asked !== null) cancelled(asked, view);
        }}
        onFailed={failed}
        onClose={closeBox}
      />
      <ReturnDialog
        asked={returning}
        onDone={(note) => {
          if (returning !== null) returned(returning, note);
        }}
        onFailed={failed}
        onSending={setSavingReturn}
        onClose={closeBox}
      />
    </div>
  );
}

/** Cancelled, or how much of its goods came back. Words carry it, never the colour alone. */
function BillBadge({ cancelled, returned }: Pick<BillListItem, 'cancelled' | 'returned'>) {
  const { t } = useTranslation();
  if (cancelled) return <Badge tone="danger">{t('bills.cancel.badge')}</Badge>;
  if (returned === 'none') return null;
  return <Badge tone="warning">{t(`bills.return.badge.${returned}`)}</Badge>;
}

function BillRow({
  row,
  selected,
  showBranch,
  when,
  onSelect,
}: {
  row: BillListItem;
  selected: boolean;
  showBranch: boolean;
  when: string;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <tr className={cn('hover:bg-surface-muted', selected && 'bg-surface-muted')}>
      <td className="px-4 py-2.5">
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className="font-medium text-foreground hover:underline"
        >
          {row.number}
        </button>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted">
          {t(`bills.documents.${row.document}`)}
          {showBranch && <Badge tone="info">{row.branchCode}</Badge>}
          <BillBadge cancelled={row.cancelled} returned={row.returned} />
        </div>
      </td>
      <td className="px-4 py-2.5 text-muted">{when}</td>
      <td className="px-4 py-2.5">
        {row.customerName ?? <span className="text-muted">{t('bills.walkIn')}</span>}
        {row.customerPhone !== null && (
          <div className="text-label text-muted">{row.customerPhone}</div>
        )}
      </td>
      <td className="px-4 py-2.5 text-muted">
        {row.paymentModes.map((mode) => t(`billing.payment.modes.${mode}`)).join(', ')}
      </td>
      <td className="px-4 py-2.5 text-right font-medium">
        <span className={cn(row.cancelled && 'text-muted line-through')}>
          {formatPaise(row.grandTotalPaise)}
        </span>
      </td>
    </tr>
  );
}

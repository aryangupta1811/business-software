import {
  businessDate,
  EARLIEST_BILL_DATE,
  formatPaise,
  PURCHASE_PAYMENT_MODES,
  type ActiveSession,
  type ItemsContext,
  type PurchaseView,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, CircleCheck } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Input } from '../components/ui/input';
import { Kbd } from '../components/ui/kbd';
import { Label } from '../components/ui/label';
import { Select } from '../components/ui/select';
import { itemKeys } from '../items/api';
import { useStateName } from './state-name';
import { useShortcut } from '../shortcuts/use-shortcut';
import { purchaseKeys, readItem } from './api';
import {
  addItem,
  checkEntry,
  costAboveSelling,
  entrySupplier,
  errorsAfter,
  isUntouched,
  loadEntry,
  newPayment,
  nextField,
  priceEntry,
  pricesNow,
  refreshItem,
  saveEntry,
  startEntry,
  withoutGst,
  type EntryErrors,
  type EntryPricing,
  type PurchaseEntry,
} from './entry';
import { EntryLineRow, LineHeadings } from './entry-line';
import { EntryPayments, EntryTotals } from './entry-totals';
import { errorId, useEntryErrorText, type Bind } from './fields';
import { ItemDialog, type NotFound } from './item-dialog';
import { ItemSearch } from './item-search';
import { refusalOf, savePurchase, type Refusal } from './save-entry';
import { SupplierDialog } from './supplier-dialog';
import { SupplierPicker } from './supplier-picker';
import { OWN_SCAN, useEntryScan } from './use-entry-scan';
import { useItemFinder } from './use-item-finder';

/** The first box something is wrong with. */
const FIRST_WRONG = '[data-invalid="true"]';
const SUPPLIER_ID = 'purchase-supplier';
const BILL_NUMBER_ID = 'purchase-bill-number';
const BILL_DATE_ID = 'purchase-bill-date';
const PRICES_ID = 'purchase-prices';

type Problem = { kind: 'check'; count: number } | Refusal;

/** Where the cursor starts: a new entry at the supplier, one that came back at its next step. */
function firstField(entry: PurchaseEntry): string {
  if (entry.supplier === null) return 'supplier';
  return entry.billNumber.trim() === '' ? 'billNumber' : 'search';
}

/**
 * A supplier's bill, typed in when the goods arrive (P2.1 design §8). It works from the keys
 * alone: Enter walks from box to box and back to the search, F2 goes to the search, F10 saves.
 * A scan adds its item wherever the cursor is. A half-typed entry survives a reload and the
 * lock screen, and nothing that was typed is ever lost to a refusal.
 */
export function EntryForm({ session, context }: { session: ActiveSession; context: ItemsContext }) {
  const { t } = useTranslation();
  const errorText = useEntryErrorText();
  const stateName = useStateName();
  const queryClient = useQueryClient();
  const userId = session.user.id;
  const today = businessDate(new Date());
  const root = useRef<HTMLDivElement>(null);
  const [entry, setEntry] = useState(() => loadEntry(userId) ?? startEntry(today));
  /** The newest entry, for a scan or an answer that arrives between two renders. */
  const latest = useRef(entry);
  /** The entry as it was before the keys that may turn out to be a scan. */
  const beforeScan = useRef(entry);
  const [errors, setErrors] = useState<EntryErrors>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState<PurchaseView | null>(null);
  const [saving, setSaving] = useState(false);
  /** Synchronous twin of `saving`: two presses in one tick must not send twice. */
  const sending = useRef(false);
  /** A new object each time, so the same box can be asked for twice. */
  const [focus, setFocus] = useState<{ on: string }>(() => ({ on: firstField(entry) }));
  const [addingSupplier, setAddingSupplier] = useState<string | null>(null);
  const [addingItem, setAddingItem] = useState<NotFound | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // After a lost answer the entry may be saved already: only the very same one can be sent.
  const locked = saving || problem?.kind === 'network';
  /** For an answer that arrives later: an item looked up just before the save. */
  const lockedNow = useRef(false);
  const canManageItems = context.canManage;
  const { needsGst, branchStateCode } = context;
  const pricing = useMemo<EntryPricing>(
    () => ({ needsGst, branchStateCode }),
    [needsGst, branchStateCode],
  );
  const priced = useMemo(() => priceEntry(entry, pricing), [entry, pricing]);
  const noGst = withoutGst(entry);

  useEffect(() => {
    lockedNow.current = locked;
  }, [locked]);

  useEffect(() => {
    latest.current = entry;
    saveEntry(userId, entry);
  }, [userId, entry]);

  useEffect(() => {
    const selector = focus.on === FIRST_WRONG ? FIRST_WRONG : `[data-field="${focus.on}"]`;
    const element = root.current?.querySelector<HTMLElement>(selector);
    element?.focus();
    // What is there is replaced by typing, as in a spreadsheet.
    if (element instanceof HTMLInputElement && element.type !== 'date') element.select();
  }, [focus]);

  const goTo = (field: string) => {
    setFocus({ on: field });
  };
  const put = (next: PurchaseEntry) => {
    latest.current = next;
    setEntry(next);
  };
  /** One box changed: its error, and what the last save said, are over. */
  const change = (field: string, patch: Partial<PurchaseEntry>) => {
    put({ ...latest.current, ...patch });
    setErrors((current) => errorsAfter(current, field));
    setProblem(null);
  };
  const changeLine = (field: string, patch: Partial<PurchaseEntry['lines'][number]>) => {
    const [key] = field.split('.');
    change(field, {
      lines: latest.current.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    });
  };

  const finder = useItemFinder(({ item, packId, quantityThousandths, scanned }) => {
    if (sending.current || lockedNow.current) return;
    const added = addItem(latest.current, item, packId, quantityThousandths);
    put(added.entry);
    setErrors((current) => errorsAfter(current, 'search'));
    setProblem(null);
    setSaved(null);
    // A code says which pack came in; after a name the person says it, when there is a choice.
    const asksPack = !scanned && item.packs.some((pack) => pack.boughtAsPack);
    goTo(`${added.line}.${asksPack ? 'pack' : 'quantity'}`);
  });

  useEntryScan({
    onStart: () => {
      beforeScan.current = latest.current;
    },
    onScan: (code) => {
      if (locked) return;
      // The scanner typed the code into whatever box had the cursor: that is taken back.
      put(beforeScan.current);
      finder.find(code);
    },
  });

  function removeLine(key: string) {
    if (locked) return;
    const { lines } = latest.current;
    put({ ...latest.current, lines: lines.filter((line) => line.key !== key) });
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(errorsAfter(current, 'search')).filter(([field]) => !field.startsWith(key)),
      ),
    );
    setProblem(null);
    goTo('search');
  }

  function addPayment() {
    const { payments } = latest.current;
    const mode = PURCHASE_PAYMENT_MODES.find((one) => !payments.some((row) => row.mode === one));
    if (mode === undefined || locked) return;
    const row = newPayment(mode);
    change('payments', { payments: [...payments, row] });
    goTo(`${row.key}.amount`);
  }

  function clear() {
    const next = startEntry(today);
    // Here too: after a save this page may be gone, and the saved entry must not come back on it.
    saveEntry(userId, next);
    put(next);
    setErrors({});
    setProblem(null);
    finder.clearNotice();
    goTo('supplier');
  }

  async function save() {
    if (sending.current) return;
    const checked = checkEntry(latest.current, pricing);
    if ('errors' in checked) {
      setErrors(checked.errors);
      setProblem(
        checked.errors.save === undefined
          ? { kind: 'check', count: Object.keys(checked.errors).length }
          : { kind: 'failed', errors: {} },
      );
      goTo(FIRST_WRONG);
      return;
    }
    sending.current = true;
    setSaving(true);
    setErrors({});
    setProblem(null);
    try {
      const view = await savePurchase(checked.body);
      queryClient.setQueryData(purchaseKeys.one(view.id), view);
      void queryClient.invalidateQueries({ queryKey: purchaseKeys.all });
      // Its stock, average cost and perhaps prices changed.
      void queryClient.invalidateQueries({ queryKey: itemKeys.all });
      clear();
      setSaved(view);
    } catch (error) {
      const refusal = refusalOf(error, latest.current);
      if (refusal.kind === 'item_changed') {
        const fresh = await readItem(refusal.itemId).catch(() => null);
        if (fresh !== null) put(refreshItem(latest.current, fresh));
      }
      setErrors(refusal.errors);
      setProblem(refusal);
      goTo(Object.keys(refusal.errors).length > 0 ? FIRST_WRONG : 'save');
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  const untouched = isUntouched(entry);

  useShortcut({
    keys: 'F2',
    description: 'purchases.shortcuts.itemSearch',
    group: 'general',
    action: () => {
      goTo('search');
    },
  });
  useShortcut({
    keys: 'F10',
    description: 'purchases.shortcuts.save',
    group: 'general',
    action: () => void save(),
  });
  useShortcut({
    keys: 'Alt+N',
    description: 'purchases.shortcuts.clear',
    group: 'general',
    action: () => {
      if (saving) return;
      if (untouched) clear();
      else setConfirmClear(true);
    },
  });
  useShortcut({
    keys: 'Ctrl+Delete',
    description: 'purchases.shortcuts.removeLine',
    group: 'general',
    action: () => {
      const field = document.activeElement?.closest('[data-field]')?.getAttribute('data-field');
      const key = field?.split('.')[0];
      if (key !== undefined && latest.current.lines.some((line) => line.key === key)) {
        removeLine(key);
      }
    },
  });

  function onFieldKey(field: string, event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      goTo(nextField(entry, field, noGst));
      return;
    }
    // Up and down stay in the column, as in a spreadsheet; in a list they still change it.
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const [key, part] = field.split('.');
    const { lines } = entry;
    const at = lines.findIndex((line) => line.key === key);
    if (at === -1 || part === undefined) return;
    event.preventDefault();
    const other = lines[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (other !== undefined) goTo(`${other.key}.${part}`);
  }

  const bind: Bind = (field) => ({
    'data-field': field,
    ...(errors[field] !== undefined && {
      'data-invalid': true,
      'aria-invalid': true,
      'aria-describedby': errorId(field),
    }),
    onKeyDown: (event) => {
      onFieldKey(field, event);
    },
  });
  const comboField = (field: string) => ({
    'data-field': field,
    ...(errors[field] !== undefined && {
      'data-invalid': true,
      'aria-invalid': true as const,
      'aria-describedby': errorId(field),
    }),
  });
  const headError = (field: string) => {
    const text = errorText(field, errors[field]);
    return (
      text !== undefined && (
        <p id={errorId(field)} className="text-label text-danger">
          {text}
        </p>
      )
    );
  };

  return (
    <div ref={root} className="flex max-w-5xl flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <Link
          to="/purchases"
          className="inline-flex items-center gap-1.5 text-accent underline-offset-4 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('purchases.back')}
        </Link>
        {!untouched && (
          <Button
            variant="ghost"
            size="sm"
            aria-keyshortcuts="Alt+N"
            disabled={saving}
            onClick={() => {
              setConfirmClear(true);
            }}
          >
            {t('purchases.entry.clear.button')}
            <Kbd aria-hidden="true">Alt+N</Kbd>
          </Button>
        )}
      </div>

      <div role="status">
        {saved !== null && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-success bg-success-soft px-4 py-3">
            <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />
            <p className="font-medium">
              {t('purchases.entry.saved', {
                supplier: saved.supplierName,
                number: saved.billNumber,
                amount: formatPaise(saved.billTotalPaise),
              })}
            </p>
            <Link
              to="/purchases/$id"
              params={{ id: saved.id }}
              className="text-accent underline-offset-4 hover:underline"
            >
              {t('purchases.entry.seeSaved')}
            </Link>
          </div>
        )}
      </div>

      <fieldset disabled={locked} className="contents">
        <Card className="grid grid-cols-[minmax(0,2fr)_minmax(0,1.1fr)_9.5rem_9rem] items-start gap-4 px-4 py-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={SUPPLIER_ID}>{t('purchases.fields.supplier')}</Label>
            <SupplierPicker
              {...comboField('supplier')}
              id={SUPPLIER_ID}
              placeholder={t('purchases.entry.supplierHint')}
              picked={entry.supplier !== null}
              text={entry.supplierText}
              onText={(text) => {
                change('supplier', { supplier: null, supplierText: text });
              }}
              onPick={(supplier) => {
                change('supplier', {
                  supplier: entrySupplier(supplier),
                  supplierText: supplier.name,
                });
                goTo('billNumber');
              }}
              onAdd={setAddingSupplier}
              onDone={() => {
                goTo('billNumber');
              }}
            />
            {headError('supplier')}
            {entry.supplier !== null && (
              <p className="text-label text-muted">
                {entry.supplier.gstin === null ? (
                  t('purchases.entry.supplierNoGst', { state: stateName(entry.supplier.stateCode) })
                ) : (
                  <>
                    <span className="tabular-nums">{entry.supplier.gstin}</span>
                    {` · ${stateName(entry.supplier.stateCode)}`}
                    {` · ${priced.tax === 'igst' ? 'IGST' : 'CGST + SGST'}`}
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={BILL_NUMBER_ID}>{t('purchases.fields.billNumber')}</Label>
            <Input
              {...bind('billNumber')}
              {...OWN_SCAN}
              id={BILL_NUMBER_ID}
              autoComplete="off"
              spellCheck={false}
              maxLength={30}
              value={entry.billNumber}
              onChange={(event) => {
                change('billNumber', { billNumber: event.target.value });
              }}
            />
            {headError('billNumber')}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={BILL_DATE_ID}>{t('purchases.fields.billDate')}</Label>
            <Input
              {...bind('billDate')}
              id={BILL_DATE_ID}
              type="date"
              min={EARLIEST_BILL_DATE}
              max={today}
              className="px-2"
              value={entry.billDate}
              onChange={(event) => {
                change('billDate', { billDate: event.target.value });
              }}
            />
            {headError('billDate')}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={PRICES_ID}>{t('purchases.fields.prices')}</Label>
            <Select
              {...bind('pricesIncludeTax')}
              id={PRICES_ID}
              className="px-2"
              // Without a GSTIN there is no GST to be before or with.
              disabled={noGst}
              value={entry.pricesIncludeTax ? 'with' : 'before'}
              onChange={(event) => {
                change('pricesIncludeTax', { pricesIncludeTax: event.target.value === 'with' });
              }}
            >
              <option value="before">{t('purchases.prices.before')}</option>
              <option value="with">{t('purchases.prices.with')}</option>
            </Select>
          </div>
        </Card>

        {/* The results of the search hang below this card, so it must not clip them. */}
        <Card role="region" aria-label={t('purchases.entry.lines')}>
          {entry.lines.length === 0 ? (
            <p className="px-6 pt-8 pb-4 text-center text-muted">{t('purchases.entry.noLines')}</p>
          ) : (
            <>
              <LineHeadings />
              <ol>
                {entry.lines.map((line, index) => {
                  const amounts = priced.lines[index] ?? null;
                  return (
                    <EntryLineRow
                      key={line.key}
                      line={line}
                      index={index}
                      priced={amounts}
                      stock={priced.stock[index] ?? null}
                      sellsFor={
                        amounts === null
                          ? null
                          : costAboveSelling(line, amounts.costPerStockUnitPaise, needsGst)
                      }
                      beforeGst={needsGst}
                      noGst={noGst}
                      canChangePrices={
                        canManageItems &&
                        !entry.lines.some(
                          (other) =>
                            other !== line &&
                            other.item.id === line.item.id &&
                            other.prices !== null,
                        )
                      }
                      errors={errors}
                      bind={bind}
                      onChange={changeLine}
                      onOpenPrices={() => {
                        changeLine(`${line.key}.sellingPrice`, { prices: pricesNow(line.item) });
                        goTo(`${line.key}.mrp`);
                      }}
                      onKeepPrices={() => {
                        changeLine(`${line.key}.sellingPrice`, { prices: null });
                        goTo('search');
                      }}
                      onRemove={() => {
                        removeLine(line.key);
                      }}
                    />
                  );
                })}
              </ol>
            </>
          )}
          <div className="border-t border-border px-4 pt-3 pb-1">
            <ItemSearch
              {...comboField('search')}
              finder={finder}
              canAddItem={canManageItems}
              onAddItem={setAddingItem}
              onEmptyEnter={() => {
                goTo(nextField(latest.current, 'search', noGst));
              }}
              error={errorText('search', errors.search)}
            />
          </div>
        </Card>

        <Card role="region" aria-label={t('purchases.entry.totals')}>
          <EntryTotals
            entry={entry}
            priced={priced}
            errors={errors}
            bind={bind}
            onChange={change}
          />
          <EntryPayments
            entry={entry}
            errors={errors}
            bind={bind}
            onChange={change}
            onAdd={addPayment}
            onRemove={(key) => {
              const { payments } = latest.current;
              const rest = payments.filter((row) => row.key !== key);
              change('payments', { payments: rest });
              goTo(`${rest.at(-1)?.key ?? ''}.amount`);
            }}
          />
        </Card>
      </fieldset>

      <div className="flex flex-wrap items-center justify-end gap-4">
        <div role="alert" className="min-w-0 flex-1">
          {problem !== null && (
            <p className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
              <ProblemText problem={problem} />
            </p>
          )}
        </div>
        <Button
          data-field="save"
          aria-keyshortcuts="F10"
          aria-disabled={saving}
          onClick={() => void save()}
          className="h-12 px-6"
        >
          {t(
            saving
              ? 'purchases.entry.saving'
              : problem?.kind === 'network'
                ? 'purchases.entry.saveAgain'
                : 'purchases.entry.save',
          )}
          <Kbd aria-hidden="true">F10</Kbd>
        </Button>
      </div>

      <SupplierDialog
        open={addingSupplier !== null}
        supplier={null}
        name={addingSupplier ?? ''}
        stateCode={branchStateCode}
        onSaved={(supplier) => {
          setAddingSupplier(null);
          void queryClient.invalidateQueries({ queryKey: purchaseKeys.suppliers });
          change('supplier', { supplier: entrySupplier(supplier), supplierText: supplier.name });
          goTo('billNumber');
        }}
        onClose={() => {
          // Closing after a save fires this too; the cursor has already moved on then.
          if (addingSupplier === null) return;
          setAddingSupplier(null);
          goTo('supplier');
        }}
      />
      <ItemDialog
        adding={addingItem}
        onCreated={(item) => {
          setAddingItem(null);
          // First, so that a found item's own box wins; a service only gets a notice.
          goTo('search');
          finder.take({ item, packId: null, quantityThousandths: null, scanned: false });
        }}
        onClose={() => {
          if (addingItem === null) return;
          setAddingItem(null);
          goTo('search');
        }}
      />
      <ConfirmDialog
        open={confirmClear}
        title={t('purchases.entry.clear.title')}
        body={t(
          problem?.kind === 'network'
            ? 'purchases.entry.clear.bodyUnsure'
            : 'purchases.entry.clear.body',
        )}
        confirm={t('purchases.entry.clear.confirm')}
        onConfirm={clear}
        onClose={() => {
          setConfirmClear(false);
        }}
      />
    </div>
  );
}

function ProblemText({ problem }: { problem: Problem }) {
  const { t } = useTranslation();
  if (problem.kind === 'check') return t('purchases.problems.check', { count: problem.count });
  if (problem.kind === 'total_mismatch' && problem.calculatedPaise !== null) {
    return t('purchases.problems.total_mismatch_amount', {
      amount: formatPaise(problem.calculatedPaise),
    });
  }
  return t(`purchases.problems.${problem.kind}`);
}

import {
  creditNoteDeadline,
  formatPaise,
  REST_MODES,
  RETURN_REASONS,
  type CreditNoteBlock,
  type CreditNoteDraft,
  type CreditNoteView,
  type FieldErrors,
  type RestMode,
  type ReturnableLine,
  type ReturnOptionsView,
  type ReturnReason,
} from '@business-software/shared';
import { useQuery } from '@tanstack/react-query';
import { Minus, Plus, TriangleAlert, Undo2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Button } from '../components/ui/button';
import { ChoiceCards } from '../components/ui/choice-cards';
import { Dialog } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Kbd } from '../components/ui/kbd';
import { Select } from '../components/ui/select';
import { formatQuantity } from '../items/item-form';
import { ScanBuffer } from '../items/scan';
import { useDateWords } from '../lib/dates';
import { useFieldError } from '../lib/field-error';
import { useShortcut } from '../shortcuts/use-shortcut';
import {
  changedLines,
  everythingLeft,
  getReturnOptions,
  keepWithinLeft,
  leftOf,
  moneyBack,
  readQuantity,
  returnDraft,
  saveReturn,
  stepQuantity,
  type MoneyBack,
  type Quantities,
} from './returns';

/** The bill the box was opened for. It stays this one even if the list behind it changes. */
export interface BillToReturn {
  id: string;
  number: string;
  businessDate: string;
  customerName: string | null;
}

// Works only inside the box: on the page Alt+A prints on A4.
const EVERYTHING_KEYS = 'Alt+A';

const FIRST_QUANTITY = '[data-quantity]:not(:disabled)';

const BLOCKS = ['cancelled', 'other_branch', 'all_returned', 'too_late'] as const;
/** Another try can't change these either: the box then offers only Close. */
const FINAL = ['forbidden', 'not_found', 'key_reused', 'reload_failed'] as const;
/** The bill or the customer isn't as the box showed: it loads the numbers again. */
const CHANGED = [
  'quantity_changed',
  'refund_changed',
  'rest_mode_required',
  'customer_required',
  'unknown_line',
  'invalid_quantity',
] as const;

type Failure = CreditNoteBlock | (typeof FINAL)[number] | 'network' | 'failed';

/** What was different when the numbers were loaded again. */
interface News {
  code: (typeof CHANGED)[number];
  lines: ReturnableLine[];
  before: MoneyBack | null;
  after: MoneyBack | null;
}

const find = <T extends string>(codes: readonly T[], code: string): T | undefined =>
  codes.find((one) => one === code);

/** Takes goods back from a bill onto a credit note (design section 8). */
export function ReturnDialog({
  asked,
  onDone,
  onFailed,
  onSending,
  onClose,
}: {
  /** The box is open while this is set. */
  asked: BillToReturn | null;
  onDone: (note: CreditNoteView) => void;
  /** `unknown` when no answer came: the return may be saved or not. */
  onFailed: (outcome: 'refused' | 'unknown') => void;
  /** Also told after Esc closed the box, so the page can wait before opening another one. */
  onSending: (sending: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={asked !== null}
      title={t('bills.return.title', { number: asked?.number ?? '' })}
      onClose={onClose}
      wide
    >
      {asked !== null && (
        <LoadOptions bill={asked} onClose={onClose}>
          {(options) => (
            <ReturnForm
              bill={asked}
              loaded={options}
              onDone={onDone}
              onFailed={onFailed}
              onSending={onSending}
              onClose={onClose}
            />
          )}
        </LoadOptions>
      )}
    </Dialog>
  );
}

/** What can come back, read fresh for every opening, and never again behind the cashier's back. */
function LoadOptions({
  bill,
  onClose,
  children,
}: {
  bill: BillToReturn;
  onClose: () => void;
  children: (options: ReturnOptionsView) => ReactNode;
}) {
  const { t } = useTranslation();
  const blockWords = useBlockWords(bill);
  const options = useQuery({
    queryKey: ['return-options', bill.id],
    queryFn: () => getReturnOptions(bill.id),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (options.data?.block === null) return children(options.data);

  const code = options.error instanceof ApiError ? options.error.code : null;
  const block = options.data?.block ?? (code === null ? undefined : find(BLOCKS, code));
  const refused = code === 'forbidden' || code === 'not_found' ? code : null;
  return (
    <>
      {options.isPending ? (
        <p role="status" className="py-6 text-center text-muted">
          {t('bills.return.loading')}
        </p>
      ) : (
        <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
          {block !== undefined
            ? blockWords(block)
            : t(refused === null ? 'bills.return.loadFailed' : `bills.return.errors.${refused}`)}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <Button variant="secondary" onClick={onClose}>
          {t('bills.return.close')}
        </Button>
        {options.isError && block === undefined && refused === null && (
          <Button onClick={() => void options.refetch()}>{t('staff.retry')}</Button>
        )}
      </div>
    </>
  );
}

function useBlockWords(bill: BillToReturn): (block: CreditNoteBlock) => string {
  const { t } = useTranslation();
  const dates = useDateWords();
  return (block) =>
    t(`bills.return.blocked.${block}`, { date: dates.day(creditNoteDeadline(bill.businessDate)) });
}

function ReturnForm({
  bill,
  loaded,
  onDone,
  onFailed,
  onSending,
  onClose,
}: {
  bill: BillToReturn;
  loaded: ReturnOptionsView;
  onDone: (note: CreditNoteView) => void;
  onFailed: (outcome: 'refused' | 'unknown') => void;
  onSending: (sending: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const blockWords = useBlockWords(bill);
  const itemsId = useId();
  const form = useRef<HTMLFormElement>(null);
  const newsBox = useRef<HTMLDivElement>(null);
  const reasonBox = useRef<HTMLSelectElement>(null);
  const sending = useRef(false);

  const [options, setOptions] = useState(loaded);
  const [quantities, setQuantities] = useState<Quantities>({});
  const [damaged, setDamaged] = useState<readonly number[]>([]);
  const [reason, setReason] = useState<ReturnReason | ''>('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<RestMode>('cash');
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  // One key for this opening of the box, so a try after a lost answer can't refund twice.
  const [requestKey] = useState(() => crypto.randomUUID());
  /**
   * What was sent when no answer came. It may be saved, so nothing can be changed until the
   * server has answered the very same request: with other quantities it would be a second refund.
   */
  const [unanswered, setUnanswered] = useState<CreditNoteDraft | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [news, setNews] = useState<News | null>(null);
  const [busy, setBusy] = useState(false);

  const money = moneyBack(options, quantities);
  const block = failure === null ? undefined : find(BLOCKS, failure);
  const final = block !== undefined || (failure !== null && find(FINAL, failure) !== undefined);
  const restPaise = money?.restPaise ?? 0;
  const modes = REST_MODES.filter((one) => one !== 'advance' || options.hasCustomer);

  // The box opened on "Loading…": the first quantity takes the focus now that it is there.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>(FIRST_QUANTITY)?.focus();
  }, []);

  // To the first thing to correct (the fields are off while a return is on its way).
  useEffect(() => {
    if (busy || Object.keys(errors).length === 0) return;
    const wrong =
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      form.current?.querySelector<HTMLElement>(FIRST_QUANTITY);
    wrong?.focus();
  }, [errors, busy]);

  // The numbers aren't what the cashier saw any more: read that first, then go on to them.
  useEffect(() => {
    if (news !== null) newsBox.current?.focus();
  }, [news]);

  // A scan while a button has the focus would end by pressing it: its Enter goes nowhere here.
  useEffect(() => {
    const buffer = new ScanBuffer();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (buffer.key(event.key, event.timeStamp) === null) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);

  const locked = busy || unanswered !== null || final;

  function returnEverything() {
    if (locked) return;
    setQuantities(everythingLeft(options.lines));
    setErrors({});
    reasonBox.current?.focus();
  }
  useShortcut({
    keys: EVERYTHING_KEYS,
    description: 'bills.return.everything',
    group: 'general',
    action: returnEverything,
    inDialog: true,
  });

  /** The numbers as they are now; the reason and the rest of what was typed stay. */
  async function loadAgain(code: News['code'] | null) {
    let fresh: ReturnOptionsView;
    try {
      fresh = await getReturnOptions(options.billId);
    } catch {
      // A block already says why, and nothing more can be done with the old numbers.
      if (code !== null) setFailure('reload_failed');
      return;
    }
    const next = keepWithinLeft(fresh.lines, quantities);
    setOptions(fresh);
    setQuantities(next);
    if (!fresh.hasCustomer && mode === 'advance') setMode('cash');
    if (fresh.block !== null) setFailure(fresh.block);
    else if (code !== null) {
      setNews({
        code,
        lines: changedLines(options.lines, fresh.lines),
        before: money,
        after: moneyBack(fresh, next),
      });
    }
  }

  async function refused(error: unknown, draft: CreditNoteDraft) {
    const known = error instanceof ApiError ? error : null;
    if (known === null || known.code === 'network' || known.status >= 500) {
      setUnanswered(draft);
      setFailure(known?.code === 'network' ? 'network' : 'failed');
      onFailed('unknown');
      return;
    }
    // A refusal is an answer: nothing was saved, so the box can be changed again.
    setUnanswered(null);
    const { reason: badReason, note: badNote, reference: badReference } = known.fields;
    if (badReason !== undefined || badNote !== undefined || badReference !== undefined) {
      setErrors(known.fields);
      return;
    }
    onFailed('refused');
    const changed = find(CHANGED, known.code);
    const blocked = find(BLOCKS, known.code);
    if (changed !== undefined) {
      await loadAgain(changed);
    } else if (blocked !== undefined) {
      setFailure(blocked);
      await loadAgain(null);
    } else {
      setFailure(find(FINAL, known.code) ?? 'failed');
    }
  }

  async function send() {
    if (sending.current || final) return;
    let draft = unanswered;
    if (draft === null) {
      const asked = returnDraft(
        options,
        { quantities, damaged, reason, note, mode, reference },
        requestKey,
      );
      if ('errors' in asked) {
        setErrors(asked.errors);
        return;
      }
      draft = asked.draft;
    }
    sending.current = true;
    setBusy(true);
    setErrors({});
    setFailure(null);
    setNews(null);
    onSending(true);
    try {
      onDone(await saveReturn(options.billId, draft));
    } catch (error) {
      await refused(error, draft);
    } finally {
      sending.current = false;
      setBusy(false);
      onSending(false);
    }
  }

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      {/* The scroll margin keeps a field that takes the focus clear of the footer below. */}
      <fieldset
        disabled={locked}
        className="flex min-w-0 flex-col gap-4 [&_input]:scroll-mb-52 [&_select]:scroll-mb-52"
      >
        <div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="min-w-0 wrap-anywhere text-muted">
              {bill.customerName ?? t('bills.walkIn')}
            </p>
            <Button
              variant="secondary"
              size="sm"
              aria-keyshortcuts={EVERYTHING_KEYS}
              onClick={returnEverything}
            >
              <Undo2 aria-hidden="true" />
              {t('bills.return.everything')}
              <Kbd aria-hidden="true">{EVERYTHING_KEYS}</Kbd>
            </Button>
          </div>
          <h3 id={itemsId} className="sr-only">
            {t('bills.return.items')}
          </h3>
          {/* A long bill scrolls here, so the reason stays near. The padding keeps the focus ring
              of the outermost fields inside the scrolling part. */}
          <ul
            aria-labelledby={itemsId}
            className="-mx-1 mt-3 max-h-[32vh] divide-y divide-border overflow-y-auto border-y border-border px-1"
          >
            {options.lines.map((line) => (
              <ReturnLine
                key={line.lineNo}
                line={line}
                typed={quantities[line.lineNo] ?? ''}
                paise={money === null ? null : (money.lines.get(line.lineNo) ?? 0)}
                toShelf={!damaged.includes(line.lineNo)}
                onType={(typed) => {
                  setQuantities({ ...quantities, [line.lineNo]: typed });
                  setErrors({});
                }}
                onShelf={(toShelf) => {
                  setDamaged(
                    toShelf
                      ? damaged.filter((lineNo) => lineNo !== line.lineNo)
                      : [...damaged, line.lineNo],
                  );
                }}
              />
            ))}
          </ul>
          {errors.lines === 'required' && (
            <p role="alert" className="mt-2 text-label text-danger">
              {t('bills.return.nothingChosen')}
            </p>
          )}
        </div>

        <Field label={t('bills.return.reason')} error={fieldError('reason', errors.reason)}>
          {(props) => (
            <Select
              {...props}
              ref={reasonBox}
              value={reason}
              onChange={(event) => {
                setReason(RETURN_REASONS.find((one) => one === event.target.value) ?? '');
                setErrors({});
              }}
            >
              <option value="" disabled>
                {t('errors.choose')}
              </option>
              {RETURN_REASONS.map((one) => (
                <option key={one} value={one}>
                  {t(`bills.return.reasons.${one}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {reason === 'other' && (
          <Field label={t('bills.return.note')} error={fieldError('note', errors.note)}>
            {(props) => (
              <Input
                {...props}
                autoComplete="off"
                maxLength={200}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  setErrors({});
                }}
              />
            )}
          </Field>
        )}

        {restPaise > 0 && (
          <ChoiceCards
            label={t('bills.return.mode', { amount: formatPaise(restPaise) })}
            columns={modes.length === 4 ? 'grid-cols-4' : 'grid-cols-3'}
            choices={modes.map((one) => ({ value: one, title: t(`bills.return.modes.${one}`) }))}
            value={mode}
            inputProps={{
              name: 'restMode',
              onChange: (event) => {
                setMode(REST_MODES.find((one) => one === event.target.value) ?? 'cash');
              },
            }}
          />
        )}
        {restPaise > 0 && (mode === 'upi' || mode === 'card') && (
          <Field
            label={t('bills.return.reference')}
            error={fieldError('reference', errors.reference)}
          >
            {(props) => (
              <Input
                {...props}
                autoComplete="off"
                maxLength={40}
                value={reference}
                onChange={(event) => {
                  setReference(event.target.value);
                  setErrors({});
                }}
              />
            )}
          </Field>
        )}
      </fieldset>

      <div className="my-4 flex flex-col gap-3">
        {news !== null && <WhatChanged ref={newsBox} news={news} />}
        {!final && <p className="text-label text-muted">{t('bills.return.final')}</p>}
      </div>

      {/* Always in sight, on a low screen too: the refund, what went wrong, and Save. */}
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-col gap-3 border-t border-border bg-surface px-6 py-4">
        <RefundSummary money={money} hasCustomer={options.hasCustomer} mode={mode} />
        {failure !== null && (
          <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
            {final && `${t('bills.return.errors.notSaved')} `}
            {block !== undefined
              ? blockWords(block)
              : t(`bills.return.errors.${failure as Exclude<Failure, CreditNoteBlock>}`)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-3">
          {final ? (
            // eslint-disable-next-line jsx-a11y/no-autofocus -- it replaces the button that had the focus
            <Button key="close" variant="secondary" autoFocus onClick={onClose}>
              {t('bills.return.close')}
            </Button>
          ) : (
            <>
              <Button key="leave" variant="secondary" disabled={busy} onClick={onClose}>
                {t('bills.return.close')}
              </Button>
              {/* Not `disabled` while it sends: that would drop the focus, and Enter must retry. */}
              <Button
                key="save"
                aria-disabled={busy || undefined}
                className="aria-disabled:opacity-50"
                onClick={() => void send()}
              >
                {t(busy ? 'bills.return.saving' : 'bills.return.save')}
              </Button>
            </>
          )}
        </div>
      </div>
    </form>
  );
}

/** The item's name and its quantities in words, in the reader's language. */
function useLineWords() {
  const { t, i18n } = useTranslation();
  // An owner's own unit has no translation: its name is the text.
  const unit = (line: ReturnableLine) =>
    t(`units.${line.unit}` as 'units.kg', { defaultValue: line.unit });
  return {
    name: (line: ReturnableLine) =>
      i18n.language === 'hi' && line.itemHindiName !== null ? line.itemHindiName : line.itemName,
    unit,
    quantity: (line: ReturnableLine, thousandths: number) =>
      `${formatQuantity(thousandths)} ${unit(line)}`,
  };
}

/** One bill line: what was sold and is left, how much comes back now, and what that is worth. */
function ReturnLine({
  line,
  typed,
  paise,
  toShelf,
  onType,
  onShelf,
}: {
  line: ReturnableLine;
  typed: string;
  /** What it is worth; null while a quantity can't be read. */
  paise: number | null;
  toShelf: boolean;
  onType: (typed: string) => void;
  onShelf: (toShelf: boolean) => void;
}) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const words = useLineWords();
  const id = useId();
  const name = words.name(line);
  const left = leftOf(line);
  const none = left === 0;
  const quantity = readQuantity(line, typed);
  const problem = typeof quantity === 'number' ? null : quantity;
  const step = (by: 1 | -1) => {
    onType(stepQuantity(line, typed, by));
  };
  const stepButton =
    'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_6rem] items-center gap-x-4 gap-y-1.5 py-3 tabular-nums">
      <div className={none ? 'text-muted' : undefined}>
        <p className="font-medium wrap-anywhere">{name}</p>
        <p id={`${id}-left`} className="text-label text-muted">
          {[
            t('bills.return.line.sold', {
              quantity: words.quantity(line, line.quantityThousandths),
            }),
            ...(none
              ? [t('bills.return.line.none')]
              : line.returnedThousandths > 0
                ? [
                    t('bills.return.line.back', {
                      quantity: words.quantity(line, line.returnedThousandths),
                    }),
                    t('bills.return.line.left', { quantity: words.quantity(line, left) }),
                  ]
                : []),
          ].join(' · ')}
        </p>
      </div>
      {/* The arrow keys do what − and + do, so the buttons aren't stops for the Tab key. */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('bills.return.line.less', { name })}
          disabled={none || quantity === 0}
          onClick={() => {
            step(-1);
          }}
          className={stepButton}
        >
          <Minus aria-hidden="true" className="size-4" />
        </button>
        <Input
          data-quantity
          role="spinbutton"
          aria-label={t('bills.return.line.quantity', { name })}
          aria-valuemin={0}
          aria-valuemax={left / 1_000}
          aria-valuenow={typeof quantity === 'number' ? quantity / 1_000 : undefined}
          aria-valuetext={typeof quantity === 'number' ? words.quantity(line, quantity) : typed}
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem === null ? `${id}-left` : `${id}-problem ${id}-left`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          disabled={none}
          value={typed}
          onChange={(event) => {
            onType(event.target.value);
          }}
          onFocus={(event) => {
            event.target.select();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            step(event.key === 'ArrowUp' ? 1 : -1);
          }}
          className="w-20 text-right"
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('bills.return.line.more', { name })}
          disabled={none || quantity === left}
          onClick={() => {
            step(1);
          }}
          className={stepButton}
        >
          <Plus aria-hidden="true" className="size-4" />
        </button>
        <span aria-hidden="true" className="w-12 truncate text-label text-muted">
          {words.unit(line)}
        </span>
      </div>
      <p className={paise ? 'text-right font-medium' : 'text-right text-muted'}>
        {paise === null ? '—' : formatPaise(paise)}
      </p>
      {problem !== null && (
        <p id={`${id}-problem`} className="col-span-full text-label text-danger">
          {problem === 'too_many'
            ? t('bills.return.line.tooMany', { quantity: words.quantity(line, left) })
            : fieldError('quantity', problem)}
        </p>
      )}
      {/* A service has no stock to go back to. */}
      {line.stockQuantity !== null && typeof quantity === 'number' && quantity > 0 && (
        <label className="col-span-full flex w-fit items-center gap-2 text-label">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            aria-describedby={`${id}-left`}
            checked={toShelf}
            onChange={(event) => {
              onShelf(event.target.checked);
            }}
          />
          {t('bills.return.line.shelf')}
          <span className="sr-only">, {name}</span>
        </label>
      )}
    </li>
  );
}

/** What the refund is, what comes off the udhaar, and what is handed back, as it is typed. */
function RefundSummary({
  money,
  hasCustomer,
  mode,
}: {
  money: MoneyBack | null;
  hasCustomer: boolean;
  mode: RestMode;
}) {
  const { t } = useTranslation();
  const rest = money === null ? 0 : money.restPaise;
  // The way it is given is said here too: on a low screen the choice may be scrolled away.
  const restLabel =
    rest === 0
      ? t('bills.return.refund.handBack')
      : mode === 'advance'
        ? t('bills.return.refund.advance')
        : `${t('bills.return.refund.handBack')} · ${t(`bills.return.modes.${mode}`)}`;
  const figures = money !== null && [
    { label: t('bills.return.refund.total'), paise: money.refundPaise },
    ...(hasCustomer ? [{ label: t('bills.return.refund.udhaar'), paise: money.udhaarPaise }] : []),
    {
      label: restLabel,
      paise: rest,
      strong: true,
    },
  ];
  return (
    <div role="status" className="rounded-lg bg-surface-muted px-4 py-3 tabular-nums">
      {figures === false ? (
        <p className="text-muted">{t('bills.return.refund.fix')}</p>
      ) : (
        <dl className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          {figures.map(({ label, paise, strong }) => (
            <div key={label} className="last:text-right">
              <dt className="text-label text-muted">{label}</dt>
              <dd className={strong ? 'text-title font-semibold' : 'text-section font-medium'}>
                {formatPaise(paise)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Nothing was saved, and what is different from what the cashier saw. */
function WhatChanged({ ref, news }: { ref: React.Ref<HTMLDivElement>; news: News }) {
  const { t } = useTranslation();
  const words = useLineWords();
  const { code, lines, before, after } = news;
  const money = (part: 'refundPaise' | 'udhaarPaise') =>
    before !== null && after !== null && before[part] !== after[part]
      ? { before: formatPaise(before[part]), after: formatPaise(after[part]) }
      : null;
  const refund = money('refundPaise');
  const udhaar = money('udhaarPaise');
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="flex scroll-mb-52 gap-2.5 rounded-lg bg-warning-soft px-4 py-3 text-warning"
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere tabular-nums">
        <p className="font-medium">
          {t('bills.return.errors.notSaved')} {t(`bills.return.changed.${code}`)}
        </p>
        {lines.map((line) => (
          <p key={line.lineNo}>
            {leftOf(line) === 0
              ? t('bills.return.changed.none', { name: words.name(line) })
              : t('bills.return.changed.left', {
                  name: words.name(line),
                  quantity: words.quantity(line, leftOf(line)),
                })}
          </p>
        ))}
        {refund !== null && <p>{t('bills.return.changed.refund', refund)}</p>}
        {udhaar !== null && <p>{t('bills.return.changed.udhaar', udhaar)}</p>}
        <p>{t('bills.return.changed.check')}</p>
      </div>
    </div>
  );
}

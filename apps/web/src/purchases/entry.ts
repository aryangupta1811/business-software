// The purchase entry on the screen (P2.1 design §3, §6, §8). Inputs hold text; `pricePurchase`
// works out every amount, and the API's own schema checks the request before it is sent.
import {
  addDays,
  BUILT_IN_UNITS,
  fieldErrors,
  newPriceProblems,
  parseRupees,
  pricePurchase,
  PURCHASE_PAYMENT_MODES,
  purchaseDraftSchema,
  purchaseTaxKind,
  percentToBasisPoints,
  stockQuantity,
  stockQuantityProblem,
  type Bill,
  type BuiltInUnit,
  type ItemView,
  type Paise,
  type PricedPurchase,
  type PricedPurchaseLine,
  type PurchaseDraft,
  type PurchaseLineInput,
  type SupplierView,
} from '@business-software/shared';
import { z } from 'zod';
import { formatQuantity, parseQuantity, priceWithTax, rupeesText } from '../items/item-form';

const unit = z.enum(BUILT_IN_UNITS);

/** What a line keeps of its item. Never the purchase price: the draft is stored in the tab. */
const itemSchema = z.object({
  id: z.string(),
  name: z.string(),
  stockUnit: unit,
  sellingPrice: z.number(),
  mrp: z.number().nullable(),
  priceIncludesTax: z.boolean(),
  gstRate: z.number().nullable(),
  version: z.number(),
  /** Only the packs the shop buys by. */
  packs: z.array(
    z.object({
      id: z.string(),
      unitCode: unit.nullable(),
      unitName: z.string().nullable(),
      size: z.number(),
    }),
  ),
  /** What its new prices must still fit with (`01` #3, #16): every pack's own prices too. */
  wholesalePrice: z.number().nullable(),
  packPrices: z.array(
    z.object({ size: z.number(), sellingPrice: z.number().nullable(), mrp: z.number().nullable() }),
  ),
});
export type EntryItem = z.infer<typeof itemSchema>;

const lineSchema = z.object({
  /** Names the line on the screen; never sent. */
  key: z.string(),
  item: itemSchema,
  packId: z.string().nullable(),
  quantity: z.string(),
  free: z.string(),
  cost: z.string(),
  discount: z.string(),
  discountKind: z.enum(['percent', 'amount']),
  /** Basis points as text; '' while nobody has chosen one. */
  rate: z.string(),
  /** The item's new prices per stock unit (`04` #10); null: they stay as they are. */
  prices: z.object({ mrp: z.string(), sellingPrice: z.string() }).nullable(),
});
export type EntryLine = z.infer<typeof lineSchema>;

const paymentSchema = z.object({
  key: z.string(),
  mode: z.enum(PURCHASE_PAYMENT_MODES),
  amount: z.string(),
  reference: z.string(),
});
export type EntryPayment = z.infer<typeof paymentSchema>;

const supplierSchema = z.object({
  id: z.string(),
  name: z.string(),
  gstin: z.string().nullable(),
  stateCode: z.string(),
  creditDays: z.number(),
});
export type EntrySupplier = z.infer<typeof supplierSchema>;

const entrySchema = z.object({
  /** One per entry: a retry sends it again, so one bill is never saved twice. */
  requestKey: z.string(),
  supplier: supplierSchema.nullable(),
  /** What the supplier box shows: the picked name, or what is being typed. */
  supplierText: z.string(),
  billNumber: z.string(),
  billDate: z.string(),
  pricesIncludeTax: z.boolean(),
  lines: z.array(lineSchema),
  charges: z.object({ amount: z.string(), rate: z.string() }),
  billTotal: z.string(),
  payments: z.array(paymentSchema),
});
export type PurchaseEntry = z.infer<typeof entrySchema>;

/** The error code of each field, by the field's name on the screen (`<line key>.cost`). */
export type EntryErrors = Record<string, string>;

/** The new-price boxes start at what the item has now. */
export const pricesNow = (item: EntryItem): { mrp: string; sellingPrice: string } => ({
  mrp: rupeesText(item.mrp),
  sellingPrice: rupeesText(item.sellingPrice),
});

/** The errors without one field's: it was just changed. */
export const without = (errors: EntryErrors, field: string): EntryErrors =>
  Object.fromEntries(Object.entries(errors).filter(([name]) => name !== field));

/**
 * The errors left after a change on the entry. Those about several boxes at once go with any of
 * them: a line can put the bill total right, and one new price the other.
 */
export function errorsAfter(errors: EntryErrors, field: string): EntryErrors {
  const [key = '', part] = field.split('.');
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([name, code]) =>
        name !== field &&
        name !== 'payments' &&
        code !== 'total_mismatch' &&
        !((part === 'mrp' || part === 'sellingPrice') && isPriceOf(name, key)),
    ),
  );
}
const isPriceOf = (name: string, key: string) =>
  name === `${key}.mrp` || name === `${key}.sellingPrice`;

export interface EntryPricing {
  /** A regular GST shop: its costs leave GST out (`04` #13). */
  needsGst: boolean;
  /** The shop's own state: a supplier from another one charges IGST (`04` #12). */
  branchStateCode: string;
}

export const newPayment = (mode: EntryPayment['mode']): EntryPayment => ({
  key: crypto.randomUUID(),
  mode,
  amount: '',
  reference: '',
});

export function startEntry(today: string): PurchaseEntry {
  return {
    requestKey: crypto.randomUUID(),
    supplier: null,
    supplierText: '',
    billNumber: '',
    billDate: today,
    pricesIncludeTax: false,
    lines: [],
    charges: { amount: '', rate: '' },
    billTotal: '',
    payments: [newPayment('cash')],
  };
}

export const entrySupplier = (view: SupplierView): EntrySupplier => ({
  id: view.id,
  name: view.name,
  gstin: view.gstin,
  stateCode: view.stateCode,
  creditDays: view.creditDays,
});

const entryItem = (view: ItemView): EntryItem => ({
  id: view.id,
  name: view.name,
  stockUnit: view.stockUnit,
  sellingPrice: view.sellingPrice,
  mrp: view.mrp,
  priceIncludesTax: view.priceIncludesTax,
  gstRate: view.gstRate,
  version: view.version,
  packs: view.packs
    .filter((pack) => pack.boughtAsPack)
    .map(({ id, unitCode, unitName, size }) => ({ id, unitCode, unitName, size })),
  wholesalePrice: view.wholesalePrice,
  packPrices: view.packs.map(({ size, sellingPrice, mrp }) => ({ size, sellingPrice, mrp })),
});

const blank = (text: string) => text.trim() === '';

/**
 * Puts an item on the entry. A second scan of the same item and pack counts one more, until its
 * cost is typed: after that the line is a finished line of the bill, so a new one starts.
 */
export function addItem(
  entry: PurchaseEntry,
  view: ItemView,
  packId: string | null,
  quantityThousandths: number | null,
): { entry: PurchaseEntry; line: string } {
  const item = entryItem(view);
  const scanned = view.packs.find((pack) => pack.id === packId);
  const bought = item.packs.some((pack) => pack.id === packId);
  // A pack the shop doesn't buy by still holds its pieces.
  const count = stockQuantity(
    quantityThousandths ?? 1_000,
    scanned !== undefined && !bought ? scanned.size : null,
  );
  const by = bought ? packId : null;
  const open = entry.lines.find(
    (line) =>
      line.item.id === item.id && line.packId === by && blank(line.cost) && blank(line.discount),
  );
  if (open !== undefined) {
    const quantity = formatQuantity((parseQuantity(open.quantity) ?? 0) + count);
    return {
      entry: {
        ...entry,
        lines: entry.lines.map((line) => (line === open ? { ...line, quantity } : line)),
      },
      line: open.key,
    };
  }
  const line: EntryLine = {
    key: crypto.randomUUID(),
    item,
    packId: by,
    quantity: formatQuantity(count),
    free: '',
    cost: '',
    discount: '',
    discountKind: entry.lines.at(-1)?.discountKind ?? 'percent',
    rate: item.gstRate === null ? '' : String(item.gstRate),
    prices: null,
  };
  return { entry: { ...entry, lines: [...entry.lines, line] }, line: line.key };
}

/** The entry with a newer copy of one item (the server said it had changed). */
export function refreshItem(entry: PurchaseEntry, view: ItemView): PurchaseEntry {
  const item = entryItem(view);
  return {
    ...entry,
    lines: entry.lines.map((line) => (line.item.id === item.id ? { ...line, item } : line)),
  };
}

const packOf = (line: EntryLine) => line.item.packs.find((pack) => pack.id === line.packId);

/** The unit a line is counted in; the owner's own pack units are whole, as at the counter. */
const unitOf = (line: EntryLine): BuiltInUnit => {
  const pack = packOf(line);
  return pack === undefined ? line.item.stockUnit : (pack.unitCode ?? 'pack');
};

/** Whether this supplier's bills carry no GST at all. */
export const withoutGst = (entry: PurchaseEntry): boolean =>
  entry.supplier !== null && entry.supplier.gstin === null;

type Typed = { value: number } | { error: string };

const typed = (text: string, parse: (text: string) => number | null): Typed => {
  if (blank(text)) return { error: 'required' };
  const value = parse(text);
  return value === null ? { error: 'invalid' } : { value };
};

function typedQuantity(line: EntryLine, text: string, min: 0 | 1): Typed {
  if (min === 0 && blank(text)) return { value: 0 };
  const quantity = typed(text, parseQuantity);
  if ('error' in quantity) return quantity;
  if (quantity.value === 0) return min === 0 ? quantity : { error: 'too_small' };
  const problem = stockQuantityProblem(unitOf(line), quantity.value);
  return problem === null ? quantity : { error: problem };
}

type Discount = NonNullable<PurchaseDraft['lines'][number]['discount']>;

function typedDiscount(line: EntryLine): { value: Discount | undefined } | { error: string } {
  if (blank(line.discount)) return { value: undefined };
  const amount = typed(
    line.discount,
    line.discountKind === 'percent' ? percentToBasisPoints : parseRupees,
  );
  if ('error' in amount) return amount;
  // "0" is no discount; the request leaves it out.
  if (amount.value === 0) return { value: undefined };
  return {
    value:
      line.discountKind === 'percent'
        ? { kind: 'percent', basisPoints: amount.value }
        : { kind: 'amount', paise: amount.value },
  };
}

const typedRate = (rate: string, noGst: boolean): Typed =>
  noGst ? { value: 0 } : rate === '' ? { error: 'choose' } : { value: Number(rate) };

/** Each part of a line as typed: its value, or why it can't be read. */
function readLine(line: EntryLine, noGst: boolean) {
  return {
    quantity: typedQuantity(line, line.quantity, 1),
    free: typedQuantity(line, line.free, 0),
    cost: typed(line.cost, parseRupees),
    discount: typedDiscount(line),
    rate: typedRate(line.rate, noGst),
  };
}

/** A line the maths can take, or null while something on it is missing or can't be read. */
function lineInput(line: EntryLine, noGst: boolean): PurchaseLineInput | null {
  const { quantity, free, cost, discount, rate } = readLine(line, noGst);
  if (
    'error' in quantity ||
    'error' in free ||
    'error' in cost ||
    'error' in discount ||
    'error' in rate
  ) {
    return null;
  }
  return {
    quantityThousandths: quantity.value,
    unitCostPaise: cost.value,
    discount: discount.value,
    rateBasisPoints: rate.value,
    stockQuantity: stockQuantity(quantity.value + free.value, packOf(line)?.size ?? null),
  };
}

export type TotalCheck =
  /** Nothing to compare yet: the total is blank, or a line isn't finished. */
  { kind: 'waiting' } | { kind: 'matches' | 'off'; roundOffPaise: Paise };

export interface PricedEntry {
  tax: Bill['tax'];
  /** In the entry's order; null for a line that isn't finished. */
  lines: (PricedPurchaseLine | null)[];
  /** What each line adds to stock, in thousandths of the stock unit. */
  stock: (number | null)[];
  /** The finished lines and the other charges together; null while there is nothing to add. */
  total: PricedPurchase | null;
  check: TotalCheck;
  /** Lines whose ₹ discount is more than the line. */
  tooBigDiscounts: ReadonlySet<string>;
}

/** Every amount the screen shows. Half-typed lines are left out, and nothing here throws. */
export function priceEntry(entry: PurchaseEntry, pricing: EntryPricing): PricedEntry {
  const noGst = withoutGst(entry);
  // With no supplier yet the bill most likely has GST; which kind doesn't change the total.
  const tax =
    entry.supplier === null
      ? 'cgst-sgst'
      : purchaseTaxKind({
          supplierGstin: entry.supplier.gstin,
          supplierStateCode: entry.supplier.stateCode,
          branchStateCode: pricing.branchStateCode,
        });
  const billTotal = parseRupees(entry.billTotal);
  const chargesAmount = blank(entry.charges.amount) ? 0 : parseRupees(entry.charges.amount);
  const chargesRate = typedRate(entry.charges.rate, noGst);
  const chargesRead = chargesAmount === 0 || (chargesAmount !== null && 'value' in chargesRate);
  const price = (
    lines: PurchaseLineInput[],
    otherCharges: { amountPaise: Paise; rateBasisPoints: number } | null,
  ): PricedPurchase | null => {
    try {
      return pricePurchase({
        scheme: pricing.needsGst ? 'regular' : 'unregistered',
        tax,
        pricesIncludeTax: entry.pricesIncludeTax,
        lines,
        otherCharges,
        billTotalPaise: billTotal ?? 0,
      });
    } catch (error) {
      // A discount above its line, or a number too large to count: the line shows no amount.
      if (error instanceof RangeError) return null;
      throw error;
    }
  };

  const tooBigDiscounts = new Set<string>();
  const inputs = entry.lines.map((line) => {
    const input = lineInput(line, noGst);
    if (input === null || price([input], null) !== null) return input;
    if (input.discount?.kind === 'amount' && price([{ ...input, discount: undefined }], null)) {
      tooBigDiscounts.add(line.key);
    }
    return null;
  });
  const ready = inputs.filter((input) => input !== null);
  const total =
    ready.length === 0
      ? null
      : price(
          ready,
          chargesAmount !== null && chargesAmount > 0 && 'value' in chargesRate
            ? { amountPaise: chargesAmount, rateBasisPoints: chargesRate.value }
            : null,
        );
  let at = 0;
  const lines = inputs.map((input) =>
    input === null || total === null ? null : (total.lines[at++] ?? null),
  );
  const complete = ready.length === entry.lines.length && chargesRead;
  return {
    tax,
    lines,
    stock: inputs.map((input) => input?.stockQuantity ?? null),
    total,
    check:
      total === null || !complete || billTotal === null
        ? { kind: 'waiting' }
        : { kind: total.matches ? 'matches' : 'off', roundOffPaise: total.roundOffPaise },
    tooBigDiscounts,
  };
}

const paidPaise = (entry: PurchaseEntry): Paise =>
  entry.payments.reduce((sum, payment) => sum + (parseRupees(payment.amount) ?? 0), 0);

/**
 * What is paid now, and what stays on credit until when (`04` #8). `creditPaise` is below zero
 * when more is paid than the bill; null until the printed total is typed.
 */
export function settlement(entry: PurchaseEntry): {
  paidPaise: Paise;
  creditPaise: Paise | null;
  dueDate: string | null;
} {
  const paid = paidPaise(entry);
  const total = parseRupees(entry.billTotal);
  const credit = total === null ? null : total - paid;
  return {
    paidPaise: paid,
    creditPaise: credit,
    dueDate:
      credit !== null && credit > 0 && entry.supplier !== null && !blank(entry.billDate)
        ? addDays(entry.billDate, entry.supplier.creditDays)
        : null,
  };
}

/**
 * The price a line's cost is above, or null when it is fine (`04` #10). A regular shop's cost
 * leaves GST out, so its selling price is taken before GST too.
 */
export function costAboveSelling(
  line: EntryLine,
  costPerStockUnitPaise: Paise,
  needsGst: boolean,
): Paise | null {
  const { item } = line;
  const selling =
    (line.prices === null ? null : parseRupees(line.prices.sellingPrice)) ?? item.sellingPrice;
  const compared = needsGst
    ? (priceWithTax({
        sellingPrice: rupeesText(selling),
        gstRate: item.gstRate === null ? '' : String(item.gstRate),
        priceIncludesTax: item.priceIncludesTax,
      })?.taxable ?? selling)
    : selling;
  return costPerStockUnitPaise > compared ? compared : null;
}

// ---- The request ----

const HEAD_FIELDS: Partial<Record<string, string>> = {
  supplierId: 'supplier',
  billNumber: 'billNumber',
  billDate: 'billDate',
  lines: 'search',
  billTotalPaise: 'billTotal',
  payments: 'payments',
};
const LINE_FIELDS: Partial<Record<string, string>> = {
  packId: 'pack',
  quantityThousandths: 'quantity',
  freeThousandths: 'free',
  unitCostPaise: 'cost',
  discount: 'discount',
  rateBasisPoints: 'rate',
};

/** A blank amount, or a 0, is nothing paid. */
const sentPayments = (entry: PurchaseEntry) =>
  entry.payments.filter((row) => !blank(row.amount) && parseRupees(row.amount) !== 0);

/** The screen's field for a path in the request (`lines.0.unitCostPaise`), or null. */
export function fieldOf(entry: PurchaseEntry, path: string): string | null {
  const [first = '', index = '', part, inner] = path.split('.');
  if (first === 'otherCharges') {
    return index === 'rateBasisPoints' ? 'chargesRate' : 'chargesAmount';
  }
  if (first === 'lines' && index !== '') {
    const line = entry.lines[Number(index)];
    if (line === undefined) return null;
    const field =
      part === 'newPrices'
        ? inner === 'mrpPaise'
          ? 'mrp'
          : 'sellingPrice'
        : ((part === undefined ? undefined : LINE_FIELDS[part]) ?? 'item');
    return `${line.key}.${field}`;
  }
  if (first === 'payments' && index !== '') {
    const row = sentPayments(entry)[Number(index)];
    if (row === undefined) return null;
    return `${row.key}.${part === 'mode' || part === 'reference' ? part : 'amount'}`;
  }
  return HEAD_FIELDS[first] ?? null;
}

/** The new prices a line sends; undefined when it has none or they are what the item has. */
function newPrices(line: EntryLine, errors: EntryErrors) {
  if (line.prices === null) return undefined;
  const { item } = line;
  const selling = typed(line.prices.sellingPrice, parseRupees);
  const mrp = blank(line.prices.mrp) ? { value: null } : typed(line.prices.mrp, parseRupees);
  if ('error' in selling) errors[`${line.key}.sellingPrice`] = selling.error;
  if ('error' in mrp) errors[`${line.key}.mrp`] = mrp.error;
  if ('error' in selling || 'error' in mrp) return undefined;
  if (selling.value === item.sellingPrice && mrp.value === item.mrp) return undefined;
  const prices = { sellingPricePaise: selling.value, mrpPaise: mrp.value };
  // The item's own rules, said here before the server says them.
  const problems = newPriceProblems({ ...item, packs: item.packPrices }, prices);
  if (problems.sellingPricePaise) errors[`${line.key}.sellingPrice`] = problems.sellingPricePaise;
  if (problems.mrpPaise) errors[`${line.key}.mrp`] = problems.mrpPaise;
  return { itemVersion: item.version, ...prices };
}

/** The request for `POST /api/purchases`, or what has to be put right first. */
export function checkEntry(
  entry: PurchaseEntry,
  pricing: EntryPricing,
): { body: PurchaseDraft } | { errors: EntryErrors } {
  const errors: EntryErrors = {};
  const noGst = withoutGst(entry);
  const read = <T>(field: string, part: { value: T } | { error: string }): T | undefined => {
    if ('value' in part) return part.value;
    errors[field] ??= part.error;
    return undefined;
  };
  if (entry.supplier === null) errors.supplier = 'choose';
  if (blank(entry.billDate)) errors.billDate = 'required';
  if (entry.lines.length === 0) errors.search = 'no_lines';

  const lines = entry.lines.map((line) => {
    const parts = readLine(line, noGst);
    const discount = read(`${line.key}.discount`, parts.discount);
    const prices = newPrices(line, errors);
    return {
      itemId: line.item.id,
      packId: line.packId,
      quantityThousandths: read(`${line.key}.quantity`, parts.quantity),
      freeThousandths: read(`${line.key}.free`, parts.free),
      unitCostPaise: read(`${line.key}.cost`, parts.cost),
      ...(discount !== undefined && { discount }),
      rateBasisPoints: read(`${line.key}.rate`, parts.rate),
      ...(prices !== undefined && { newPrices: prices }),
    };
  });
  const charges = blank(entry.charges.amount)
    ? 0
    : read('chargesAmount', typed(entry.charges.amount, parseRupees));
  const body = {
    requestKey: entry.requestKey,
    supplierId: entry.supplier?.id,
    billNumber: entry.billNumber,
    billDate: entry.billDate,
    pricesIncludeTax: entry.pricesIncludeTax,
    lines,
    otherCharges:
      charges === 0
        ? null
        : {
            amountPaise: charges,
            rateBasisPoints: read('chargesRate', typedRate(entry.charges.rate, noGst)),
          },
    billTotalPaise: read('billTotal', typed(entry.billTotal, parseRupees)),
    payments: sentPayments(entry).map((row) => ({
      mode: row.mode,
      amountPaise: read(`${row.key}.amount`, typed(row.amount, parseRupees)),
      reference: row.mode === 'cash' ? null : row.reference,
    })),
  };

  const parsed = purchaseDraftSchema.safeParse(body);
  if (!parsed.success) {
    for (const [path, code] of Object.entries(fieldErrors(parsed.error))) {
      const field = fieldOf(entry, path);
      if (field !== null) errors[field] ??= code;
    }
  }
  const priced = priceEntry(entry, pricing);
  for (const key of priced.tooBigDiscounts) errors[`${key}.discount`] ??= 'discount_too_big';
  if (Object.keys(errors).length === 0 && priced.check.kind === 'off') {
    errors.billTotal = 'total_mismatch';
  }
  if (Object.keys(errors).length > 0) return { errors };
  // Anything the schema refused that no field shows is still a refusal.
  return parsed.success ? { body: parsed.data } : { errors: { save: 'invalid' } };
}

// ---- Moving with Enter ----

const LINE_ORDER = ['pack', 'quantity', 'free', 'cost', 'discount'];

/**
 * Where Enter goes from a field, so a whole bill can be typed with one hand on the number pad:
 * across the line, back to the search box, and from an empty search on to the totals.
 */
export function nextField(entry: PurchaseEntry, field: string, noGst: boolean): string {
  const [key = '', part] = field.split('.');
  if (part !== undefined) {
    const line = entry.lines.find((row) => row.key === key);
    if (line !== undefined) {
      if (part === 'mrp') return `${key}.sellingPrice`;
      const next = LINE_ORDER.includes(part) ? LINE_ORDER[LINE_ORDER.indexOf(part) + 1] : undefined;
      if (next !== undefined) return `${key}.${next}`;
      return part === 'discount' && !noGst && line.rate === '' ? `${key}.rate` : 'search';
    }
    const index = entry.payments.findIndex((row) => row.key === key);
    const payment = entry.payments[index];
    if (payment === undefined) return 'search';
    if (part === 'mode') return `${key}.amount`;
    if (part === 'amount' && payment.mode !== 'cash' && !blank(payment.amount)) {
      return `${key}.reference`;
    }
    const after = entry.payments[index + 1];
    return after === undefined ? 'save' : `${after.key}.amount`;
  }
  switch (field) {
    case 'supplier':
      return 'billNumber';
    case 'billNumber':
      return 'billDate';
    case 'search':
      return 'chargesAmount';
    case 'chargesAmount':
      return !blank(entry.charges.amount) && !noGst && entry.charges.rate === ''
        ? 'chargesRate'
        : 'billTotal';
    case 'chargesRate':
      return 'billTotal';
    case 'billTotal':
      return `${entry.payments[0]?.key ?? ''}.amount`;
    default:
      return 'search';
  }
}

// ---- Surviving a refresh ----

// Kept in this tab as the counter's open bill is: gone when Chrome closes or the person logs
// out (`00` #40), because a shared counter must not show one person's costs to the next.
const PREFIX = 'purchase:';

/** Nothing worth keeping, or asking about, is on it. */
export function isUntouched(entry: PurchaseEntry): boolean {
  return (
    entry.supplier === null &&
    entry.lines.length === 0 &&
    entry.payments.length === 1 &&
    [
      entry.supplierText,
      entry.billNumber,
      entry.charges.amount,
      entry.billTotal,
      ...entry.payments.flatMap((row) => [row.amount, row.reference]),
    ].every(blank)
  );
}

export function saveEntry(userId: string, entry: PurchaseEntry): void {
  try {
    if (isUntouched(entry)) sessionStorage.removeItem(PREFIX + userId);
    else sessionStorage.setItem(PREFIX + userId, JSON.stringify(entry));
  } catch {
    // Storage full or blocked: the entry still lives on the screen.
  }
}

export function loadEntry(userId: string): PurchaseEntry | null {
  try {
    const stored = sessionStorage.getItem(PREFIX + userId);
    if (stored === null) return null;
    const parsed = entrySchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function clearPurchaseEntries(): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing to clear.
  }
}

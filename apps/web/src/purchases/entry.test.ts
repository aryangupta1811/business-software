import { beforeEach, describe, expect, test } from 'vitest';
import { BISCUIT, BOX_ID, GUPTA, MANDI, SOAP } from '../test/fake-purchases';
import {
  addItem,
  checkEntry,
  clearPurchaseEntries,
  costAboveSelling,
  entrySupplier,
  errorsAfter,
  fieldOf,
  loadEntry,
  nextField,
  priceEntry,
  refreshItem,
  saveEntry,
  settlement,
  startEntry,
  type EntryLine,
  type EntryPricing,
  type PurchaseEntry,
} from './entry';

const REGULAR: EntryPricing = { needsGst: true, branchStateCode: '27' };
const USER = 'user-1';

function withLine(patch: Partial<EntryLine> = {}, item = SOAP): PurchaseEntry {
  const { entry } = addItem(
    { ...startEntry('2026-12-24'), supplier: entrySupplier(GUPTA), billNumber: '1182' },
    item,
    null,
    null,
  );
  return { ...entry, lines: entry.lines.map((line) => ({ ...line, ...patch })) };
}

const only = (entry: PurchaseEntry): EntryLine => {
  const [line] = entry.lines;
  if (line === undefined || entry.lines.length !== 1) throw new Error('Expected one line');
  return line;
};

/** The design's example: 10 + 1 free at ₹110, 18%, ₹50 freight at 18%, ₹1,357 in all. */
const example = (): PurchaseEntry => ({
  ...withLine({ quantity: '10', free: '1', cost: '110' }),
  charges: { amount: '50', rate: '1800' },
  billTotal: '1357',
});

describe('adding items', () => {
  test('an item starts at one of its stock unit, with its GST rate', () => {
    const line = only(withLine());
    expect(line).toMatchObject({ packId: null, quantity: '1', free: '', cost: '', rate: '1800' });
  });

  test('scanning the same item again counts one more, until its cost is typed', () => {
    const once = withLine();
    const twice = addItem(once, SOAP, null, null);
    expect(only(twice.entry).quantity).toBe('2');
    expect(twice.line).toBe(only(once).key);

    const costed = withLine({ quantity: '10', cost: '110' });
    const again = addItem(costed, SOAP, null, null).entry;
    expect(again.lines.map((line) => line.quantity)).toEqual(['10', '1']);
  });

  test('a box code adds the box; one the shop does not buy by counts its pieces', () => {
    expect(only(addItem(startEntry('2026-12-24'), BISCUIT, BOX_ID, null).entry)).toMatchObject({
      packId: BOX_ID,
      quantity: '1',
    });
    const notBought = {
      ...BISCUIT,
      packs: BISCUIT.packs.map((pack) => ({ ...pack, boughtAsPack: false })),
    };
    expect(only(addItem(startEntry('2026-12-24'), notBought, BOX_ID, 2_000).entry)).toMatchObject({
      packId: null,
      quantity: '48',
    });
  });

  test('the next line starts with the discount kind of the one before', () => {
    const first = withLine({ discountKind: 'amount' });
    expect(addItem(first, BISCUIT, null, null).entry.lines[1]?.discountKind).toBe('amount');
  });

  test('the purchase price a person may not see again is never kept', () => {
    expect(JSON.stringify(withLine())).not.toContain('purchasePrice');
  });
});

describe('live amounts', () => {
  test('the design example adds up and matches', () => {
    const priced = priceEntry(example(), REGULAR);
    expect(priced.lines[0]).toMatchObject({ totalPaise: 129_800, costPerStockUnitPaise: 10_000 });
    expect(priced.total?.calculatedPaise).toBe(135_700);
    expect(priced.check).toEqual({ kind: 'matches', roundOffPaise: 0 });
  });

  test('a box of 24 spreads its cost over the pieces', () => {
    const entry = withLine({ packId: BOX_ID, quantity: '1', cost: '240' }, BISCUIT);
    const priced = priceEntry(entry, REGULAR);
    expect(priced.lines[0]?.costPerStockUnitPaise).toBe(1_000);
    expect(priced.stock[0]).toBe(24_000);
  });

  test('a composition shop’s cost has the GST in it', () => {
    const priced = priceEntry(example(), { ...REGULAR, needsGst: false });
    expect(priced.lines[0]?.costPerStockUnitPaise).toBe(11_800);
  });

  test('a supplier without a GSTIN charges no GST, whatever rates were there', () => {
    const priced = priceEntry({ ...example(), supplier: entrySupplier(MANDI) }, REGULAR);
    expect(priced.tax).toBe('none');
    expect(priced.total?.calculatedPaise).toBe(115_000);
  });

  test('a supplier from another state charges IGST', () => {
    const priced = priceEntry(example(), { ...REGULAR, branchStateCode: '29' });
    expect(priced.tax).toBe('igst');
    expect(priced.total?.igstPaise).toBe(20_700);
  });

  test('a half-typed line has no amount and holds the total check back', () => {
    const entry = { ...addItem(example(), BISCUIT, null, null).entry };
    const priced = priceEntry(entry, REGULAR);
    expect(priced.lines[1]).toBeNull();
    expect(priced.total?.calculatedPaise).toBe(135_700);
    expect(priced.check).toEqual({ kind: 'waiting' });
  });

  test('a total more than ₹1 out says by how much; ₹1 is still fine', () => {
    const off = (billTotal: string) => priceEntry({ ...example(), billTotal }, REGULAR).check;
    expect(off('1358')).toEqual({ kind: 'matches', roundOffPaise: 100 });
    expect(off('1358.01')).toEqual({ kind: 'off', roundOffPaise: 101 });
    expect(off('1300')).toEqual({ kind: 'off', roundOffPaise: -5_700 });
    expect(off('')).toEqual({ kind: 'waiting' });
  });

  test('a discount bigger than its line is caught, not thrown', () => {
    const entry = withLine({ cost: '10', discount: '11', discountKind: 'amount' });
    expect(priceEntry(entry, REGULAR).tooBigDiscounts.has(only(entry).key)).toBe(true);
  });

  test('numbers too large to count never break the screen', () => {
    expect(
      priceEntry(withLine({ quantity: '9007199254740', cost: '90071992547409' }), REGULAR).total,
    ).toBeNull();
  });
});

describe('what is paid and what is on credit', () => {
  test('the rest of the printed total is due after the supplier’s credit days', () => {
    const entry = example();
    const [payment] = entry.payments;
    expect(
      settlement({ ...entry, payments: payment ? [{ ...payment, amount: '500' }] : [] }),
    ).toEqual({ paidPaise: 50_000, creditPaise: 85_700, dueDate: '2027-01-23' });
  });

  test('nothing is due on a fully paid bill, and more than the bill is below zero', () => {
    const pay = (amount: string) =>
      settlement({
        ...example(),
        payments: [{ key: 'p', mode: 'upi', amount, reference: '' }],
      });
    expect(pay('1357')).toMatchObject({ creditPaise: 0, dueDate: null });
    expect(pay('1400').creditPaise).toBe(-4_300);
  });
});

describe('cost above the selling price', () => {
  test('is compared before GST for a regular shop', () => {
    // ₹150 with 18% GST is ₹127.12 before it.
    const line = only(withLine());
    expect(costAboveSelling(line, 12_712, true)).toBeNull();
    expect(costAboveSelling(line, 12_713, true)).toBe(12_712);
  });

  test('is compared as it stands for a shop that charges no GST', () => {
    const line = only(withLine());
    expect(costAboveSelling(line, 15_000, false)).toBeNull();
    expect(costAboveSelling(line, 15_001, false)).toBe(15_000);
  });

  test('uses the new selling price typed on the line', () => {
    const line = { ...only(withLine()), prices: { mrp: '200', sellingPrice: '200' } };
    expect(costAboveSelling(line, 15_001, false)).toBeNull();
  });
});

describe('checking before it is sent', () => {
  const check = (entry: PurchaseEntry) => checkEntry(entry, REGULAR);
  const errors = (entry: PurchaseEntry) => {
    const checked = check(entry);
    return 'errors' in checked ? checked.errors : {};
  };

  test('a good entry becomes the request, with blank payments left out', () => {
    const entry = example();
    expect(check(entry)).toEqual({
      body: {
        requestKey: entry.requestKey,
        supplierId: GUPTA.id,
        billNumber: '1182',
        billDate: '2026-12-24',
        pricesIncludeTax: false,
        lines: [
          {
            itemId: SOAP.id,
            packId: null,
            quantityThousandths: 10_000,
            freeThousandths: 1_000,
            unitCostPaise: 11_000,
            rateBasisPoints: 1_800,
          },
        ],
        otherCharges: { amountPaise: 5_000, rateBasisPoints: 1_800 },
        billTotalPaise: 135_700,
        payments: [],
      },
    });
  });

  test('the same entry makes the same request twice, so a retry is recognised', () => {
    const entry = example();
    expect(check(entry)).toEqual(check(structuredClone(entry)));
  });

  test('an empty entry points at each thing that is missing', () => {
    expect(errors(startEntry('2026-12-24'))).toEqual({
      supplier: 'choose',
      billNumber: 'required',
      search: 'no_lines',
      billTotal: 'required',
    });
  });

  test('a line’s mistakes land on that line’s fields', () => {
    const entry = withLine({ quantity: '1.5', free: 'x', cost: '', rate: '' });
    const { key } = only(entry);
    expect(errors({ ...entry, billTotal: '1' })).toEqual({
      [`${key}.quantity`]: 'whole_units_only',
      [`${key}.free`]: 'invalid',
      [`${key}.cost`]: 'required',
      [`${key}.rate`]: 'choose',
    });
  });

  test('a total that is out is refused here already', () => {
    expect(errors({ ...example(), billTotal: '1300' })).toEqual({ billTotal: 'total_mismatch' });
  });

  test('more paid than the bill is refused', () => {
    const payments = [{ key: 'p', mode: 'cash' as const, amount: '1400', reference: '' }];
    expect(errors({ ...example(), payments })).toEqual({ payments: 'too_big' });
  });

  test('new prices go with the version they were read at; unchanged ones do not go', () => {
    const line = (prices: EntryLine['prices']) => ({
      ...withLine({ quantity: '10', free: '1', cost: '110', prices }),
      billTotal: '1298',
    });
    const sent = check(line({ mrp: '170', sellingPrice: '155.50' }));
    expect('body' in sent && sent.body.lines[0]?.newPrices).toEqual({
      itemVersion: 2,
      sellingPricePaise: 15_550,
      mrpPaise: 17_000,
    });
    const same = check(line({ mrp: '160.00', sellingPrice: '150' }));
    expect('body' in same && same.body.lines[0]).not.toHaveProperty('newPrices');
    const { lines } = line({ mrp: '150', sellingPrice: '151' });
    expect(errors({ ...line({ mrp: '150', sellingPrice: '151' }), lines })).toEqual({
      [`${lines[0]?.key ?? ''}.sellingPrice`]: 'above_mrp',
    });
  });

  const box = { size: 24_000, sellingPrice: null, mrp: null };
  test.each([
    ['an MRP of 0', {}, '0', '150', 'mrp', 'too_small'],
    ['above the MRP', {}, '150', '151', 'sellingPrice', 'above_mrp'],
    [
      'an MRP on a price before GST',
      { priceIncludesTax: false },
      '170',
      '150',
      'mrp',
      'mrp_needs_inclusive_price',
    ],
    [
      'an MRP below the wholesale price',
      { wholesalePrice: 14_000 },
      '139',
      '130',
      'mrp',
      'below_wholesale',
    ],
    [
      'an MRP below what a pack sells for',
      { packPrices: [{ ...box, sellingPrice: 340_000 }] },
      '141',
      '130',
      'mrp',
      'below_pack_price',
    ],
    [
      'a price that takes a pack above its MRP',
      { packPrices: [{ ...box, mrp: 340_000 }] },
      '170',
      '142',
      'sellingPrice',
      'above_pack_mrp',
    ],
  ])('new prices the item cannot take: %s', (_, item, mrp, sellingPrice, field, code) => {
    const entry = withLine({ quantity: '10', cost: '10', prices: { mrp, sellingPrice } });
    const line = { ...only(entry), item: { ...only(entry).item, ...item } };
    expect(errors({ ...entry, lines: [line], billTotal: '118' })).toEqual({
      [`${line.key}.${field}`]: code,
    });
  });

  test('a pack the shop only sells by still counts for the new prices', () => {
    const [pack] = BISCUIT.packs;
    if (pack === undefined) throw new Error('Expected a pack');
    const sold = { ...BISCUIT, packs: [{ ...pack, boughtAsPack: false, sellingPrice: 22_000 }] };
    const entry = withLine({ cost: '1', prices: { mrp: '9', sellingPrice: '9' } }, sold);
    expect(errors({ ...entry, billTotal: '1.18' })).toEqual({
      [`${only(entry).key}.mrp`]: 'below_pack_price',
    });
  });

  test('a payment of 0 is nothing paid, and is not sent', () => {
    const payments = [{ key: 'p', mode: 'cash' as const, amount: '0', reference: '' }];
    const checked = check({ ...example(), payments });
    expect('body' in checked && checked.body.payments).toEqual([]);
  });

  test('with no GST on the bill every rate goes as 0', () => {
    const entry = { ...example(), supplier: entrySupplier(MANDI), billTotal: '1150' };
    const checked = check(entry);
    expect('body' in checked && checked.body.lines[0]?.rateBasisPoints).toBe(0);
    expect('body' in checked && checked.body.otherCharges?.rateBasisPoints).toBe(0);
  });
});

test('the server’s field paths come back to the field on the screen', () => {
  const entry = {
    ...example(),
    payments: [
      { key: 'blank', mode: 'cash' as const, amount: '', reference: '' },
      { key: 'upi', mode: 'upi' as const, amount: '10', reference: '' },
    ],
  };
  const { key } = only(entry);
  expect(fieldOf(entry, 'lines.0.quantityThousandths')).toBe(`${key}.quantity`);
  expect(fieldOf(entry, 'lines.0.discount.basisPoints')).toBe(`${key}.discount`);
  expect(fieldOf(entry, 'lines.0.newPrices.sellingPricePaise')).toBe(`${key}.sellingPrice`);
  expect(fieldOf(entry, 'lines.0.itemId')).toBe(`${key}.item`);
  expect(fieldOf(entry, 'lines.0')).toBe(`${key}.item`);
  expect(fieldOf(entry, 'billTotalPaise')).toBe('billTotal');
  // The blank row wasn't sent, so the server's first payment is the screen's second.
  expect(fieldOf(entry, 'payments.0.amountPaise')).toBe('upi.amount');
  expect(fieldOf(entry, 'somethingNew')).toBeNull();
});

test('a change ends its own error, and those it may have put right elsewhere', () => {
  const errors = {
    supplier: 'choose',
    billTotal: 'total_mismatch',
    payments: 'too_big',
    'a.cost': 'required',
    'a.mrp': 'below_wholesale',
    'a.sellingPrice': 'above_mrp',
    'b.mrp': 'too_small',
  };
  expect(errorsAfter(errors, 'a.cost')).toEqual({
    supplier: 'choose',
    'a.mrp': 'below_wholesale',
    'a.sellingPrice': 'above_mrp',
    'b.mrp': 'too_small',
  });
  expect(errorsAfter(errors, 'a.mrp')).toEqual({
    supplier: 'choose',
    'a.cost': 'required',
    'b.mrp': 'too_small',
  });
  // A total that was never typed is still missing.
  expect(errorsAfter({ billTotal: 'required' }, 'a.cost')).toEqual({ billTotal: 'required' });
});

test('Enter walks a line, skips a filled GST rate, and comes back to the search', () => {
  const entry = withLine();
  const { key } = only(entry);
  const walk = (from: string) => nextField(entry, from, false);
  expect(walk('supplier')).toBe('billNumber');
  expect(walk('billNumber')).toBe('billDate');
  expect(walk('billDate')).toBe('search');
  expect(walk(`${key}.pack`)).toBe(`${key}.quantity`);
  expect(walk(`${key}.quantity`)).toBe(`${key}.free`);
  expect(walk(`${key}.free`)).toBe(`${key}.cost`);
  expect(walk(`${key}.cost`)).toBe(`${key}.discount`);
  expect(walk(`${key}.discount`)).toBe('search');
  expect(walk('search')).toBe('chargesAmount');
  expect(walk('chargesAmount')).toBe('billTotal');
  expect(walk('billTotal')).toBe(`${entry.payments[0]?.key ?? ''}.amount`);
  expect(walk(`${entry.payments[0]?.key ?? ''}.amount`)).toBe('save');

  const unrated = withLine({ rate: '' });
  expect(nextField(unrated, `${only(unrated).key}.discount`, false)).toBe(
    `${only(unrated).key}.rate`,
  );
  expect(nextField(unrated, `${only(unrated).key}.discount`, true)).toBe('search');
});

test('a newer copy of an item brings its version and prices, and keeps what was typed', () => {
  const entry = withLine({ quantity: '7', prices: { mrp: '170', sellingPrice: '160' } });
  const line = only(refreshItem(entry, { ...SOAP, version: 9, mrp: 16_500 }));
  expect(line.item).toMatchObject({ version: 9, mrp: 16_500 });
  expect(line).toMatchObject({ quantity: '7', prices: { mrp: '170', sellingPrice: '160' } });
});

describe('surviving a refresh', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  test('comes back exactly as it was typed, for that person only', () => {
    const entry = example();
    saveEntry(USER, entry);
    expect(loadEntry(USER)).toEqual(entry);
    expect(loadEntry('user-2')).toBeNull();
  });

  test('an untouched entry leaves nothing behind, and so does logging out', () => {
    saveEntry(USER, example());
    saveEntry(USER, startEntry('2026-12-24'));
    expect(sessionStorage).toHaveLength(0);
    saveEntry(USER, example());
    clearPurchaseEntries();
    expect(loadEntry(USER)).toBeNull();
  });

  test('something unreadable is ignored', () => {
    sessionStorage.setItem(`purchase:${USER}`, '{"lines":3}');
    expect(loadEntry(USER)).toBeNull();
  });
});

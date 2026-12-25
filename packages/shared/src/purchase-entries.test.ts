import { describe, expect, it } from 'vitest';
import {
  newPriceProblems,
  purchaseCancelBlock,
  purchaseDraftSchema,
  supplierSchema,
} from './purchase-entries.js';

const id = (last: number) => `0190f0f0-0000-7000-8000-00000000000${String(last)}`;
const line = {
  itemId: id(1),
  packId: null,
  quantityThousandths: 1000,
  freeThousandths: 0,
  unitCostPaise: 5000,
  rateBasisPoints: 500,
};
const draft = {
  requestKey: id(9),
  supplierId: id(8),
  billNumber: ' 1182 ',
  billDate: '2026-12-24',
  pricesIncludeTax: false,
  lines: [line],
  otherCharges: null,
  billTotalPaise: 5250,
  payments: [{ mode: 'cash', amountPaise: 5250, reference: null }],
};
const problems = (schema: typeof purchaseDraftSchema | typeof supplierSchema, body: unknown) =>
  schema.safeParse(body).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

describe('purchaseDraftSchema', () => {
  it('takes a good entry, all on credit too, and trims the bill number', () => {
    expect(purchaseDraftSchema.parse(draft).billNumber).toBe('1182');
    expect(problems(purchaseDraftSchema, { ...draft, payments: [] })).toBeUndefined();
  });

  it('refuses paying more than the bill, and a mode twice', () => {
    const cash = { mode: 'cash', amountPaise: 3000, reference: null };
    expect(
      problems(purchaseDraftSchema, { ...draft, payments: [{ ...cash, amountPaise: 5251 }] }),
    ).toEqual(['payments: too_big']);
    expect(problems(purchaseDraftSchema, { ...draft, payments: [cash, cash] })).toEqual([
      'payments.1.mode: duplicate',
      'payments: too_big',
    ]);
  });

  it("refuses two new prices for one item, but takes the item's second line", () => {
    const newPrices = { itemVersion: 1, sellingPricePaise: 6000, mrpPaise: 6500 };
    const priced = { ...line, newPrices };
    expect(problems(purchaseDraftSchema, { ...draft, lines: [priced, line] })).toBeUndefined();
    expect(problems(purchaseDraftSchema, { ...draft, lines: [priced, priced] })).toEqual([
      'lines.1.newPrices: duplicate',
    ]);
  });

  it('refuses no lines, no bill number and a date that is not one', () => {
    expect(
      problems(purchaseDraftSchema, {
        ...draft,
        lines: [],
        billNumber: ' ',
        billDate: '2026-02-30',
      }),
    ).toEqual(['billNumber: required', 'billDate: invalid', 'lines: required']);
  });
});

describe('supplierSchema', () => {
  const supplier = { name: 'Gupta Traders', phone: null, gstin: null, stateCode: '09' };

  it('gives 30 credit days unless told otherwise (`04` #1)', () => {
    expect(supplierSchema.parse(supplier).creditDays).toBe(30);
    expect(supplierSchema.parse({ ...supplier, creditDays: 0 }).creditDays).toBe(0);
  });

  it('refuses a state that is not the one in the GSTIN', () => {
    const gstin = '27ABCDE1234F1Z0';
    expect(problems(supplierSchema, { ...supplier, gstin })).toEqual(['stateCode: gstin_state']);
    expect(problems(supplierSchema, { ...supplier, gstin, stateCode: '27' })).toBeUndefined();
  });
});

describe('purchaseCancelBlock', () => {
  it('refuses a second cancellation and another branch', () => {
    expect(purchaseCancelBlock({ cancelled: false, sameBranch: true })).toBeNull();
    expect(purchaseCancelBlock({ cancelled: true, sameBranch: false })).toBe('already_cancelled');
    expect(purchaseCancelBlock({ cancelled: false, sameBranch: false })).toBe('other_branch');
  });
});

describe('newPriceProblems', () => {
  const item = { priceIncludesTax: true, wholesalePrice: null, packs: [] };
  const box = { size: 24_000, sellingPrice: null, mrp: null };
  const to = (sellingPricePaise: number, mrpPaise: number | null) => ({
    sellingPricePaise,
    mrpPaise,
  });

  it('takes a price at or under the MRP, or no MRP at all', () => {
    expect(newPriceProblems(item, to(1_000, 1_000))).toEqual({});
    expect(newPriceProblems({ ...item, priceIncludesTax: false }, to(1_000, null))).toEqual({});
    expect(newPriceProblems({ ...item, packs: [box] }, to(1_000, 1_000))).toEqual({});
  });

  it('keeps the item’s own rules about the MRP', () => {
    expect(newPriceProblems(item, to(0, 0))).toEqual({ mrpPaise: 'too_small' });
    expect(newPriceProblems(item, to(1_001, 1_000))).toEqual({ sellingPricePaise: 'above_mrp' });
    expect(newPriceProblems({ ...item, priceIncludesTax: false }, to(900, 1_000))).toEqual({
      mrpPaise: 'mrp_needs_inclusive_price',
    });
    expect(newPriceProblems({ ...item, wholesalePrice: 950 }, to(900, 940))).toEqual({
      mrpPaise: 'below_wholesale',
    });
  });

  it('refuses prices a pack with its own price or MRP would no longer fit', () => {
    const priced = { ...item, packs: [{ ...box, sellingPrice: 24_000 }] };
    expect(newPriceProblems(priced, to(900, 1_000))).toEqual({});
    expect(newPriceProblems(priced, to(900, 999))).toEqual({ mrpPaise: 'below_pack_price' });
    const printed = { ...item, packs: [{ ...box, mrp: 24_000 }] };
    expect(newPriceProblems(printed, to(1_000, 2_000))).toEqual({});
    expect(newPriceProblems(printed, to(1_001, 2_000))).toEqual({
      sellingPricePaise: 'above_pack_mrp',
    });
  });
});

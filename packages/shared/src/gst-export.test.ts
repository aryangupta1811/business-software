import { describe, expect, it } from 'vitest';
import { priceCreditNote } from './credit-notes.js';
import { calculateBill, type Bill, type TaxAmounts } from './gst.js';
import {
  addAmounts,
  B2CL_OVER_PAISE,
  gstExportQuerySchema,
  gstPeriod,
  gstReport,
  gstSection,
  gstUnitCode,
  noAmounts,
  type GstDocumentTotals,
  type GstLineGroup,
  type GstReport,
} from './gst-export.js';

/** A repeatable random number generator (mulberry32): a failing seed can be run again. */
function random(seed: number): (max: number) => number {
  let state = seed;
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % max;
  };
}

describe('gstPeriod', () => {
  it.each([
    ['2026-12', 'month', '2026-12-01', '2026-12-31'],
    ['2028-02', 'month', '2028-02-01', '2028-02-29'],
    ['2026-12', 'quarter', '2026-10-01', '2026-12-31'],
    ['2026-10', 'quarter', '2026-10-01', '2026-12-31'],
    ['2027-02', 'quarter', '2027-01-01', '2027-03-31'],
    ['2026-04', 'quarter', '2026-04-01', '2026-06-30'],
  ] as const)('%s, %s: %s to %s', (month, span, from, to) => {
    expect(gstPeriod(month, span)).toEqual({ from, to });
  });
});

describe('gstExportQuerySchema', () => {
  it('takes a month, and means the whole month unless told', () => {
    expect(gstExportQuerySchema.parse({ month: '2026-12' })).toEqual({
      month: '2026-12',
      span: 'month',
    });
  });

  it('takes a real GSTIN or "none"', () => {
    const ok = (gstin: string) => gstExportQuerySchema.safeParse({ month: '2026-12', gstin });
    expect(ok('27ABCDE1234F1Z0').success).toBe(true);
    expect(ok('none').success).toBe(true);
    // A wrong check digit.
    expect(ok('27ABCDE1234F1Z1').success).toBe(false);
  });

  it.each([{}, { month: '2026-13' }, { month: '2026-12', span: 'year' }, { month: '2026-1' }])(
    'refuses %j',
    (query) => {
      expect(gstExportQuerySchema.safeParse(query).success).toBe(false);
    },
  );
});

describe('gstSection', () => {
  const line = {
    source: 'bill',
    registered: false,
    interState: false,
    large: false,
    rateBasisPoints: 1800,
  } as const;

  it.each([
    ['a business in the same state', { registered: true }, 'b2b', 'cdnr'],
    [
      'a business elsewhere, over ₹1 lakh',
      { registered: true, interState: true, large: true },
      'b2b',
      'cdnr',
    ],
    ['a consumer elsewhere, over ₹1 lakh', { interState: true, large: true }, 'b2cl', 'cdnur'],
    ['a consumer elsewhere, up to ₹1 lakh', { interState: true }, 'b2cs', 'b2cs'],
    ['a consumer here, whatever the total', { large: true }, 'b2cs', 'b2cs'],
    ['a 0% line for a business', { registered: true, rateBasisPoints: 0 }, 'nil', 'nil'],
    [
      'a 0% line on a large bill',
      { interState: true, large: true, rateBasisPoints: 0 },
      'nil',
      'nil',
    ],
  ] as const)('%s', (_name, change, bill, creditNote) => {
    expect(gstSection({ ...line, ...change })).toBe(bill);
    expect(gstSection({ ...line, ...change, source: 'credit_note' })).toBe(creditNote);
  });

  it('counts a bill as large only over ₹1,00,000', () => {
    expect(B2CL_OVER_PAISE).toBe(1_00_000 * 100);
  });
});

describe('gstUnitCode', () => {
  it.each([
    ['kg', '1006', 'KGS'],
    ['dozen', '0407', 'DOZ'],
    ['foot', '7306', 'OTH'],
    ["the owner's own box", '1006', 'OTH'],
    ['piece', '998714', 'NA'],
  ])('%s of HSN %s is %s', (unit, hsn, code) => {
    expect(gstUnitCode(unit, hsn)).toBe(code);
  });
});

// ---- A whole period ----

/** What the database holds of one bill or credit note. */
interface Saved {
  source: 'bill' | 'credit_note';
  registered: boolean;
  placeOfSupplyStateCode: string;
  bill: Bill;
  /** The billed total decides B2CL, for the credit note too. */
  amounts: TaxAmounts & { roundOffPaise: number; grandTotalPaise: number };
  lines: (TaxAmounts & {
    hsn: string;
    unit: string;
    rateBasisPoints: number;
    quantityThousandths: number;
  })[];
}

function sold(input: {
  registered?: boolean;
  placeOfSupplyStateCode?: string;
  lines: { rate: number; price: number; quantity?: number; hsn?: string; unit?: string }[];
}): Saved {
  const placeOfSupplyStateCode = input.placeOfSupplyStateCode ?? '27';
  const bill = calculateBill({
    scheme: 'regular',
    supplierStateCode: '27',
    placeOfSupplyStateCode,
    lines: input.lines.map((line) => ({
      unitPricePaise: line.price,
      quantityThousandths: line.quantity ?? 1000,
      rateBasisPoints: line.rate,
      priceIncludesTax: true,
      hsn: line.hsn ?? '1006',
    })),
  });
  return {
    source: 'bill',
    registered: input.registered ?? false,
    placeOfSupplyStateCode,
    bill,
    amounts: bill,
    lines: bill.lines.map((line, index) => ({
      ...line,
      unit: input.lines[index]?.unit ?? 'kg',
      quantityThousandths: input.lines[index]?.quantity ?? 1000,
    })),
  };
}

/** `back` thousandths of each line returned, `earlier` having come back before. */
function returned(saved: Saved, back: number[], earlier: number[] = back.map(() => 0)): Saved {
  const note = priceCreditNote(
    saved.lines.map((line, index) => ({
      ...line,
      lineNo: index + 1,
      returnedThousandths: earlier[index] ?? 0,
      stockQuantity: null,
    })),
    new Map(back.flatMap((quantity, index) => (quantity > 0 ? [[index + 1, quantity]] : []))),
  );
  return {
    ...saved,
    source: 'credit_note',
    amounts: { ...note, grandTotalPaise: note.refundPaise },
    lines: note.lines.map((line) => {
      const billed = saved.lines[line.lineNo - 1];
      if (billed === undefined) throw new Error('No such line');
      return { ...billed, ...line };
    }),
  };
}

/** The two things `gstReport` takes, added up as the database does. */
function grouped(saved: Saved[]): [GstLineGroup[], GstDocumentTotals[]] {
  const lines = saved.flatMap((document) =>
    document.lines.map((line): GstLineGroup => ({
      ...line,
      source: document.source,
      registered: document.registered,
      interState: document.bill.tax === 'igst',
      large: document.bill.grandTotalPaise > B2CL_OVER_PAISE,
      placeOfSupplyStateCode: document.placeOfSupplyStateCode,
    })),
  );
  const documents = saved.map(({ source, amounts }): GstDocumentTotals => ({
    ...amounts,
    source,
    document: 'tax_invoice',
    count: 1,
  }));
  return [lines, documents];
}

const report = (saved: Saved[]) => gstReport(...grouped(saved));

/** The sections as they add up to the net sales: credit notes with a minus. */
function netOfSections({ sections }: GstReport): TaxAmounts {
  const net = noAmounts();
  for (const key of ['b2b', 'b2cl', 'b2cs', 'nil'] as const) addAmounts(net, sections[key]);
  for (const key of ['cdnr', 'cdnur'] as const) addAmounts(net, sections[key], -1);
  return net;
}

const sum = (rows: TaxAmounts[]): TaxAmounts => {
  const total = noAmounts();
  for (const row of rows) addAmounts(total, row);
  return total;
};

describe('gstReport', () => {
  it('puts each line of a mixed bill in its own table', () => {
    const mixed = sold({
      registered: true,
      lines: [
        { rate: 1800, price: 11_800, hsn: '3304' },
        { rate: 0, price: 5_000, hsn: '0713' },
      ],
    });
    const result = report([mixed]);
    expect(result.sections.b2b).toMatchObject({ taxablePaise: 10_000, cgstPaise: 900 });
    expect(result.nil).toEqual([
      { interState: false, registered: true, amountPaise: 5_000 },
      { interState: false, registered: false, amountPaise: 0 },
      { interState: true, registered: true, amountPaise: 0 },
      { interState: true, registered: false, amountPaise: 0 },
    ]);
    expect(result.b2cs).toEqual([]);
    expect(result.hsnB2b.map((row) => row.hsn)).toEqual(['0713', '3304']);
    expect(result.hsnB2c).toEqual([]);
  });

  it('takes a small return off its own rate and state, even below zero', () => {
    const last = sold({ placeOfSupplyStateCode: '29', lines: [{ rate: 500, price: 21_000 }] });
    const here = sold({ lines: [{ rate: 500, price: 10_500 }] });
    // The bill was last month's: this month has only its credit note.
    const result = report([here, returned(last, [1000])]);
    expect(result.b2cs).toEqual([
      {
        placeOfSupplyStateCode: '27',
        rateBasisPoints: 500,
        taxablePaise: 10_000,
        cgstPaise: 250,
        sgstPaise: 250,
        igstPaise: 0,
        totalPaise: 10_500,
      },
      {
        placeOfSupplyStateCode: '29',
        rateBasisPoints: 500,
        taxablePaise: -20_000,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: -1_000,
        totalPaise: -21_000,
      },
    ]);
    expect(result.taxInvoices).toMatchObject({ bills: 1, creditNotes: 1, totalPaise: -10_500 });
  });

  it('lists the credit note of a large bill apart, however small it is', () => {
    const large = sold({
      placeOfSupplyStateCode: '29',
      lines: [{ rate: 1800, price: 11_800, quantity: 1_000_000 }],
    });
    const result = report([large, returned(large, [1000])]);
    expect(result.sections.b2cl.totalPaise).toBe(11_800_000);
    expect(result.sections.cdnur.totalPaise).toBe(11_800);
    expect(result.b2cs).toEqual([]);
  });

  it('treats a bill of exactly ₹1,00,000 as small and one rupee more as large', () => {
    const at = (price: number) =>
      report([sold({ placeOfSupplyStateCode: '29', lines: [{ rate: 1800, price }] })]).sections;
    expect(at(10_000_000).b2cs.totalPaise).toBe(10_000_000);
    expect(at(10_000_000).b2cl.totalPaise).toBe(0);
    expect(at(10_000_100).b2cl.totalPaise).toBe(10_000_100);
  });

  it('adds HSN rows by code, unit and rate, and gives a service no quantity', () => {
    const result = report([
      sold({
        lines: [
          { rate: 500, price: 10_500, hsn: '1006', quantity: 2_500 },
          { rate: 500, price: 10_500, hsn: '1006', quantity: 500, unit: 'kg' },
          { rate: 500, price: 10_500, hsn: '1006', unit: 'bag' },
          { rate: 1800, price: 11_800, hsn: '998714', unit: 'piece' },
        ],
      }),
    ]);
    expect(
      result.hsnB2c.map((row) => [
        row.hsn,
        row.unitCode,
        row.rateBasisPoints,
        row.quantityThousandths,
      ]),
    ).toEqual([
      ['1006', 'BAG', 500, 1000],
      ['1006', 'KGS', 500, 3000],
      ['998714', 'NA', 1800, 0],
    ]);
  });

  it('keeps bills without GST out of every table', () => {
    const plain: GstDocumentTotals = {
      ...noAmounts(),
      taxablePaise: 10_050,
      totalPaise: 10_050,
      source: 'bill',
      document: 'bill_of_supply',
      count: 1,
      roundOffPaise: 50,
      grandTotalPaise: 10_100,
    };
    const result = gstReport([], [plain, { ...plain, source: 'credit_note' }, plain]);
    expect(result.otherBills).toMatchObject({ bills: 2, creditNotes: 1, grandTotalPaise: 10_100 });
    expect(result.taxInvoices.bills).toBe(0);
    expect(result.sections.nil.totalPaise).toBe(0);
  });

  it('refuses to answer when the lines and their bills differ by a paisa', () => {
    const [lines, documents] = grouped([sold({ lines: [{ rate: 1800, price: 9_999 }] })]);
    const [first] = documents;
    if (first === undefined) throw new Error('No bill');
    const wrong = { ...first, cgstPaise: first.cgstPaise + 1, totalPaise: first.totalPaise + 1 };
    expect(() => gstReport(lines, documents)).not.toThrow();
    expect(() => gstReport(lines, [wrong])).toThrow('does not add up');
  });

  it('agrees with the saved bills in 300 random shops', () => {
    const rates = [0, 25, 300, 500, 1800, 4000];
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const saved: Saved[] = [];
      for (let count = 1 + next(25); count > 0; count -= 1) {
        const bill = sold({
          registered: next(3) === 0,
          placeOfSupplyStateCode: ['27', '27', '29', '07'][next(4)] ?? '27',
          lines: Array.from({ length: 1 + next(5) }, () => ({
            rate: rates[next(rates.length)] ?? 0,
            price: 1 + next(next(10) === 0 ? 20_000_000 : 50_000),
            quantity: 1 + next(5_000),
            hsn: ['1006', '3304', '0401', '998714'][next(4)] ?? '1006',
            unit: ['kg', 'piece', 'crate'][next(3)] ?? 'kg',
          })),
        });
        // Some bills are an earlier month's: only their credit notes are in this one.
        if (next(5) > 0) saved.push(bill);
        const returns = next(4) === 0 ? 1 + next(3) : 0;
        const earlier = bill.lines.map(() => 0);
        for (let visit = 0; visit < returns; visit += 1) {
          const back = bill.lines.map((line, index) =>
            next(2 + line.quantityThousandths - (earlier[index] ?? 0) - 1),
          );
          if (back.every((quantity) => quantity === 0)) continue;
          saved.push(returned(bill, back, earlier));
          back.forEach((quantity, index) => {
            earlier[index] = (earlier[index] ?? 0) + quantity;
          });
        }
      }

      const result = report(saved);
      const net = noAmounts();
      let rupees = 0;
      for (const { source, amounts } of saved) {
        addAmounts(net, amounts, source === 'bill' ? 1 : -1);
        rupees += source === 'bill' ? amounts.grandTotalPaise : -amounts.grandTotalPaise;
      }
      const { taxInvoices } = result;
      expect(taxInvoices, `seed ${String(seed)}`).toMatchObject({
        ...net,
        grandTotalPaise: rupees,
      });
      expect(taxInvoices.totalPaise + taxInvoices.roundOffPaise).toBe(rupees);
      expect(netOfSections(result), `seed ${String(seed)}`).toEqual(net);
      expect(sum([...result.hsnB2b, ...result.hsnB2c]), `seed ${String(seed)}`).toEqual(net);
      expect(sum(result.b2cs)).toEqual(result.sections.b2cs);
      expect(result.nil.reduce((total, row) => total + row.amountPaise, 0)).toBe(
        result.sections.nil.totalPaise,
      );
    }
  });
});

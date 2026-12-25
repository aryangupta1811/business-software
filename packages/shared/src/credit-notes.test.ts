import { describe, expect, it } from 'vitest';
import {
  creditNoteBlock,
  creditNoteDeadline,
  creditNoteDraftSchema,
  creditNoteNumber,
  priceCreditNote,
  refundSplit,
  returnQuantityProblem,
  type CreditableLine,
} from './credit-notes.js';
import { calculateBill, type TaxScheme } from './gst.js';

/** A line of three pieces for ₹100, no GST, nothing returned yet, unless overridden. */
function line(overrides: Partial<CreditableLine> = {}): CreditableLine {
  return {
    lineNo: 1,
    quantityThousandths: 3000,
    returnedThousandths: 0,
    stockQuantity: 3000,
    taxablePaise: 10_000,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    ...overrides,
  };
}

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

describe('priceCreditNote', () => {
  it('gives three single returns of a ₹100 line exactly ₹100 back (the design example)', () => {
    const notes = [0, 1000, 2000].map((returnedThousandths) =>
      priceCreditNote([line({ returnedThousandths })], new Map([[1, 1000]])),
    );
    expect(notes.map((note) => note.totalPaise)).toEqual([3333, 3334, 3333]);
    expect(notes.map((note) => note.refundPaise)).toEqual([3300, 3400, 3300]);
    expect(notes.map((note) => note.roundOffPaise)).toEqual([-33, 66, -33]);
  });

  it("returns GST at the bill's own rate, with CGST equal to SGST", () => {
    const sold = line({
      quantityThousandths: 2000,
      stockQuantity: 2000,
      taxablePaise: 20_000,
      cgstPaise: 1_800,
      sgstPaise: 1_800,
    });
    expect(priceCreditNote([sold], new Map([[1, 1000]]))).toMatchObject({
      taxablePaise: 10_000,
      cgstPaise: 900,
      sgstPaise: 900,
      igstPaise: 0,
      totalPaise: 11_800,
      refundPaise: 11_800,
      lines: [{ lineNo: 1, quantityThousandths: 1000, stockQuantity: 1000, totalPaise: 11_800 }],
    });
  });

  it('counts the lines that are not coming back when it rounds to the rupee', () => {
    // The bill is ₹0.40 + ₹0.40 = ₹0.80, charged as ₹1. Both lines back is ₹1, not ₹0 + ₹0.
    const one = line({ quantityThousandths: 1000, stockQuantity: 1000, taxablePaise: 40 });
    const two = { ...one, lineNo: 2 };
    expect(priceCreditNote([one, two], new Map([[1, 1000]])).refundPaise).toBe(0);
    expect(
      priceCreditNote([{ ...one, returnedThousandths: 1000 }, two], new Map([[2, 1000]]))
        .refundPaise,
    ).toBe(100);
  });

  it('brings no stock back for a service, and running shares of a pack', () => {
    expect(
      priceCreditNote([line({ stockQuantity: null })], new Map([[1, 1000]])).lines[0]
        ?.stockQuantity,
    ).toBeNull();
    // Three packs that took 1.000 kg in all: 333 + 334 + 333 g.
    const packs = [0, 1000, 2000].map(
      (returnedThousandths) =>
        priceCreditNote([line({ stockQuantity: 1000, returnedThousandths })], new Map([[1, 1000]]))
          .lines[0]?.stockQuantity,
    );
    expect(packs).toEqual([333, 334, 333]);
  });

  it('refuses more than is left, nothing, a part of a thousandth, and a line not on the bill', () => {
    const left = line({ returnedThousandths: 2000 });
    for (const wrong of [
      new Map([[1, 1001]]),
      new Map([[1, 0]]),
      new Map([[1, -1000]]),
      new Map([[1, 0.5]]),
      new Map([[9, 1000]]),
      new Map<number, number>(),
    ]) {
      expect(() => priceCreditNote([left], wrong)).toThrow(RangeError);
    }
  });

  it('adds up to the bill to the paisa, however the goods come back', () => {
    const schemes: TaxScheme[] = ['regular', 'composition', 'unregistered'];
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = random(seed);
      const interState = seed % 4 === 0;
      const scheme = interState ? 'regular' : (schemes[seed % 3] ?? 'regular');
      const lines = Array.from({ length: 1 + next(4) }, () => ({
        unitPricePaise: 1 + next(50_000),
        quantityThousandths: 1 + next(9_000),
        rateBasisPoints: [0, 500, 1200, 1800, 2800][next(5)] ?? 0,
        priceIncludesTax: next(2) === 1,
        hsn: '1006',
      }));
      const bill = calculateBill({
        scheme,
        supplierStateCode: '09',
        placeOfSupplyStateCode: interState ? '27' : '09',
        billDiscount: { kind: 'percent', basisPoints: next(3000) },
        lines,
      });
      const state = bill.lines.map((sold, index) => ({
        lineNo: index + 1,
        quantityThousandths: lines[index]?.quantityThousandths ?? 0,
        returnedThousandths: 0,
        stockQuantity: lines[index]?.quantityThousandths ?? 0,
        taxablePaise: sold.taxablePaise,
        cgstPaise: sold.cgstPaise,
        sgstPaise: sold.sgstPaise,
        igstPaise: sold.igstPaise,
      }));
      const sum = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0, refund: 0, stock: 0 };
      while (state.some((sold) => sold.returnedThousandths < sold.quantityThousandths)) {
        const returning = new Map<number, number>();
        for (const sold of state) {
          const left = sold.quantityThousandths - sold.returnedThousandths;
          const back = next(3) === 0 ? left : next(left + 1);
          if (back > 0) returning.set(sold.lineNo, back);
        }
        if (returning.size === 0) continue;
        const note = priceCreditNote(state, returning);
        expect(note.cgstPaise).toBe(note.sgstPaise);
        expect(note.refundPaise).toBe(note.totalPaise + note.roundOffPaise);
        expect(note.refundPaise % 100).toBe(0);
        expect(Math.abs(note.roundOffPaise)).toBeLessThan(100);
        for (const part of note.lines) {
          expect(
            Math.min(part.taxablePaise, part.cgstPaise, part.igstPaise),
          ).toBeGreaterThanOrEqual(0);
          sum.stock += part.stockQuantity ?? 0;
        }
        expect(note.refundPaise).toBeGreaterThanOrEqual(0);
        sum.taxable += note.taxablePaise;
        sum.cgst += note.cgstPaise;
        sum.sgst += note.sgstPaise;
        sum.igst += note.igstPaise;
        sum.total += note.totalPaise;
        sum.refund += note.refundPaise;
        for (const [lineNo, back] of returning) {
          const sold = state[lineNo - 1];
          if (sold !== undefined) sold.returnedThousandths += back;
        }
      }
      expect({ seed, ...sum }).toEqual({
        seed,
        taxable: bill.taxablePaise,
        cgst: bill.cgstPaise,
        sgst: bill.sgstPaise,
        igst: bill.igstPaise,
        total: bill.totalPaise,
        refund: bill.grandTotalPaise,
        stock: state.reduce((all, sold) => all + sold.quantityThousandths, 0),
      });
    }
  });
});

describe('refundSplit (`02` #38)', () => {
  const split = (refundPaise: number, billUdhaarPaise: number, credited: number, balance: number) =>
    refundSplit({
      refundPaise,
      billUdhaarPaise,
      creditedUdhaarPaise: credited,
      balancePaise: balance,
    });

  it("takes the bill's unpaid udhaar off first and leaves the rest to hand back", () => {
    expect(split(70_000, 60_000, 0, 60_000)).toEqual({ udhaarPaise: 60_000, restPaise: 10_000 });
    expect(split(12_000, 17_000, 0, 17_000)).toEqual({ udhaarPaise: 12_000, restPaise: 0 });
  });

  it('counts what earlier returns took, and what the customer has already paid', () => {
    expect(split(30_000, 60_000, 50_000, 90_000)).toEqual({
      udhaarPaise: 10_000,
      restPaise: 20_000,
    });
    expect(split(30_000, 60_000, 0, 5_000)).toEqual({ udhaarPaise: 5_000, restPaise: 25_000 });
  });

  it('hands all of it back for a cash bill, a paid-up customer and one with an advance', () => {
    for (const [udhaar, balance] of [
      [0, 80_000],
      [60_000, 0],
      [60_000, -5_000],
    ] as const) {
      expect(split(10_000, udhaar, 0, balance)).toEqual({ udhaarPaise: 0, restPaise: 10_000 });
    }
  });
});

describe('creditNoteBlock and the GST date (`02` #39, #40)', () => {
  const bill = {
    cancelled: false,
    sameBranch: true,
    allReturned: false,
    document: 'tax_invoice',
    billDate: '2026-12-25',
    today: '2027-11-30',
  } as const;

  it('is 30 November after the financial year ends', () => {
    expect(creditNoteDeadline('2026-12-25')).toBe('2027-11-30');
    expect(creditNoteDeadline('2027-03-31')).toBe('2027-11-30');
    expect(creditNoteDeadline('2027-04-01')).toBe('2028-11-30');
  });

  it('allows the last day and refuses the next, only for a business with GST', () => {
    expect(creditNoteBlock(bill)).toBeNull();
    expect(creditNoteBlock({ ...bill, today: '2027-12-01' })).toBe('too_late');
    expect(creditNoteBlock({ ...bill, document: 'bill_of_supply', today: '2027-12-01' })).toBe(
      'too_late',
    );
    expect(creditNoteBlock({ ...bill, document: 'bill', today: '2031-01-01' })).toBeNull();
  });

  it('refuses a cancelled bill, another branch, and a bill with nothing left', () => {
    expect(creditNoteBlock({ ...bill, cancelled: true })).toBe('cancelled');
    expect(creditNoteBlock({ ...bill, sameBranch: false })).toBe('other_branch');
    expect(creditNoteBlock({ ...bill, allReturned: true })).toBe('all_returned');
  });
});

describe('creditNoteNumber', () => {
  it('has its own series, marked with a C, within 16 characters', () => {
    const year = { financialYear: '2026-27' };
    expect(creditNoteNumber({ label: 'ABC', ...year, sequence: 1 })).toBe('ABC/26-27/C1');
    expect(creditNoteNumber({ label: null, ...year, sequence: 42 })).toBe('26-27/C42');
    expect(creditNoteNumber({ label: 'ABCD', ...year, sequence: 9999 })).toBe('ABCD/26-27/C9999');
    expect(() => creditNoteNumber({ label: 'ABCD', ...year, sequence: 10_000 })).toThrow(
      RangeError,
    );
  });
});

describe('creditNoteDraftSchema', () => {
  const draft = {
    requestKey: '0190f0f0-0000-7000-8000-00000000a001',
    lines: [{ lineNo: 1, quantityThousandths: 1000, toShelf: true }],
    reason: 'changed_mind',
    note: null,
    restMode: 'cash',
    reference: null,
    shownRefundPaise: 3300,
  };
  const problems = (body: unknown) =>
    creditNoteDraftSchema
      .safeParse(body)
      .error?.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);

  it('takes a good draft', () => {
    expect(problems(draft)).toBeUndefined();
    expect(problems({ ...draft, restMode: null })).toBeUndefined();
  });

  it('refuses no lines, a line twice, and a quantity of zero', () => {
    expect(problems({ ...draft, lines: [] })).toEqual(['lines: required']);
    expect(problems({ ...draft, lines: [draft.lines[0], draft.lines[0]] })).toEqual([
      'lines.1.lineNo: duplicate',
    ]);
    expect(
      problems({ ...draft, lines: [{ ...draft.lines[0], quantityThousandths: 0 }] }),
    ).toHaveLength(1);
  });

  it('needs a note for "other", and a reference only with UPI or card', () => {
    expect(problems({ ...draft, reason: 'other' })).toEqual(['note: required']);
    expect(problems({ ...draft, reason: 'other', note: 'Too sweet' })).toBeUndefined();
    expect(problems({ ...draft, reference: '1234' })).toEqual(['reference: invalid']);
    expect(problems({ ...draft, restMode: 'upi', reference: '1234' })).toBeUndefined();
  });
});

describe('returnQuantityProblem (design section 7: whole pieces where the bill was)', () => {
  it.each([
    ['piece', 1_500, 'whole_units_only'],
    ['bag', 500, 'whole_units_only'],
    ['piece', 2_000, null],
    ['kg', 250, null],
    // The owner's own pack unit, by its name: a pack, so whole.
    ['Peti', 500, 'whole_units_only'],
    ['Peti', 1_000, null],
  ])('%s × %i is %s', (unit, quantity, problem) => {
    expect(returnQuantityProblem(unit, quantity)).toBe(problem);
  });
});

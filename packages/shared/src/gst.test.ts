import { describe, expect, it } from 'vitest';
import {
  BillError,
  calculateBill,
  type BillInput,
  type BillLineInput,
  type Discount,
} from './gst.js';

/** A line of ₹100 tax-exclusive at 18%, quantity 1, unless overridden. */
function line(overrides: Partial<BillLineInput> = {}): BillLineInput {
  return {
    unitPricePaise: 10000,
    quantityThousandths: 1000,
    rateBasisPoints: 1800,
    priceIncludesTax: false,
    hsn: '1006',
    ...overrides,
  };
}

/** A regular business in Uttar Pradesh (09) selling at its own counter, unless overridden. */
function bill(lines: BillLineInput[], overrides: Partial<BillInput> = {}): BillInput {
  return {
    scheme: 'regular',
    supplierStateCode: '09',
    placeOfSupplyStateCode: '09',
    lines,
    ...overrides,
  };
}

const INTER_STATE = { placeOfSupplyStateCode: '27' } as const;

function only<T>(items: readonly T[]): T {
  expect(items).toHaveLength(1);
  return items[0] as T;
}

describe('calculateBill: line amount (price × quantity)', () => {
  it.each<[number, number, number]>([
    [10000, 1000, 10000], // 1 piece of ₹100
    [10000, 3000, 30000], // 3 pieces
    [4250, 250, 1063], // 250 g of ₹42.50/kg = ₹10.625, half up
    [4250, 750, 3188], // 750 g = ₹31.875
    [1, 500, 1], // half a paisa rounds up
    [1, 499, 0],
    [0, 1000, 0], // a free item
    [1999, 1, 2], // 1 g of ₹19.99/kg = 1.999 paise
    [900719925474, 10000, 9007199254740], // big, still exact
  ])('%i paise × %i thousandths = %i paise', (unitPricePaise, quantityThousandths, amount) => {
    const result = calculateBill(
      bill([line({ unitPricePaise, quantityThousandths, rateBasisPoints: 0 })]),
    );
    expect(only(result.lines).amountPaise).toBe(amount);
  });
});

describe('calculateBill: tax-exclusive prices', () => {
  it.each<[string, number, number, number, number, number, number]>([
    // name, taxable, rate, CGST, SGST, IGST (inter-state), total
    ['₹100 at 18%', 10000, 1800, 900, 900, 1800, 11800],
    ['₹100 at 0%', 10000, 0, 0, 0, 0, 10000],
    ['₹100 at 5%', 10000, 500, 250, 250, 500, 10500],
    ['₹100 at 40%', 10000, 4000, 2000, 2000, 4000, 14000],
    ['₹10.05 at 5%', 1005, 500, 25, 25, 50, 1055], // 25.125 each; IGST 50.25
    ['₹1 at 3% (gold)', 100, 300, 2, 2, 3, 104], // 1.5 each rounds up; IGST is exactly 3
    ['₹1,000 at 0.25%', 100000, 25, 125, 125, 250, 100250],
    ['₹10 at 0.25%', 1000, 25, 1, 1, 3, 1002], // 1.25 each; IGST 2.5 rounds up
    ['₹100 at 1.5% (cut diamonds)', 10000, 150, 75, 75, 150, 10150], // 0.75% each
    ['₹1 at 1.5%', 100, 150, 1, 1, 2, 102], // 0.75 each rounds up; IGST 1.5 rounds up
    ['₹97.50 at 18%', 9750, 1800, 878, 878, 1755, 11506], // 877.5 rounds up
  ])('%s', (_name, taxable, rateBasisPoints, cgst, sgst, igst, intraTotal) => {
    const intra = only(
      calculateBill(bill([line({ unitPricePaise: taxable, rateBasisPoints })])).lines,
    );
    expect(intra).toMatchObject({
      taxablePaise: taxable,
      cgstPaise: cgst,
      sgstPaise: sgst,
      igstPaise: 0,
      totalPaise: intraTotal,
    });

    const inter = only(
      calculateBill(bill([line({ unitPricePaise: taxable, rateBasisPoints })], INTER_STATE)).lines,
    );
    expect(inter).toMatchObject({
      taxablePaise: taxable,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: igst,
      totalPaise: taxable + igst,
    });
  });
});

describe('calculateBill: tax-inclusive prices', () => {
  it.each<[string, number, number, number, number, number, number]>([
    // name, price paid, rate, taxable (intra), CGST = SGST, taxable (inter), IGST
    ['₹118 at 18%', 11800, 1800, 10000, 900, 10000, 1800],
    ['₹100 at 18%', 10000, 1800, 8474, 763, 8475, 1525], // 762.71 each; IGST 1525.42
    ['₹140 at 40%', 14000, 4000, 10000, 2000, 10000, 4000],
    ['₹105 at 5%', 10500, 500, 10000, 250, 10000, 500],
    ['₹50 at 0%', 5000, 0, 5000, 0, 5000, 0],
    ['₹0.01 at 18%', 1, 1800, 1, 0, 1, 0],
    ['₹101.50 at 1.5%', 10150, 150, 10000, 75, 10000, 150],
    ['₹100 at 1.5%', 10000, 150, 9852, 74, 9852, 148], // 73.89 each; IGST 147.78
    ['₹1.03 at 3%', 103, 300, 99, 2, 100, 3], // 1.5 each rounds up, so the odd paisa leaves taxable
  ])('%s', (_name, paid, rateBasisPoints, intraTaxable, half, interTaxable, igst) => {
    const priced = line({ unitPricePaise: paid, rateBasisPoints, priceIncludesTax: true });

    const intra = only(calculateBill(bill([priced])).lines);
    expect(intra).toMatchObject({
      amountPaise: paid,
      taxablePaise: intraTaxable,
      cgstPaise: half,
      sgstPaise: half,
      igstPaise: 0,
      totalPaise: paid, // the customer pays exactly the price, never a paisa more
    });

    const inter = only(calculateBill(bill([priced], INTER_STATE)).lines);
    expect(inter).toMatchObject({
      taxablePaise: interTaxable,
      igstPaise: igst,
      totalPaise: paid,
    });
  });
  it('keeps the price exact and the halves equal, so a half may be a paisa off rate × taxable', () => {
    // ₹52.12 at 0.25%: each half is 5212 × 25 ÷ 20050 = 6.4988 → 6, taxable 5212 − 12 = 5200.
    // 0.125% of 5200 is 6.5, which would round to 7: the printed half is 1 paisa under it.
    const result = calculateBill(
      bill([line({ unitPricePaise: 5212, rateBasisPoints: 25, priceIncludesTax: true })]),
    );
    const l = only(result.lines);
    expect(l).toMatchObject({ taxablePaise: 5200, cgstPaise: 6, sgstPaise: 6, totalPaise: 5212 });
    const fromTaxable = Math.round((l.taxablePaise * l.rateBasisPoints) / 20000);
    expect(fromTaxable).toBe(7);
    expect(Math.abs(l.cgstPaise - fromTaxable)).toBeLessThanOrEqual(1);
  });
});

describe('calculateBill: item discounts (GST after discount)', () => {
  it('takes a percent discount off a tax-inclusive price before working out the tax', () => {
    // ₹118 MRP at 18%, 10% off: the customer pays ₹106.20 = ₹90 + ₹8.10 + ₹8.10
    const result = calculateBill(
      bill([
        line({
          unitPricePaise: 11800,
          priceIncludesTax: true,
          discount: { kind: 'percent', basisPoints: 1000 },
        }),
      ]),
    );
    expect(only(result.lines)).toMatchObject({
      amountPaise: 11800,
      itemDiscountPaise: 1180,
      grossPaise: 11800,
      subtotalPaise: 10620,
      billDiscountPaise: 0,
      taxablePaise: 9000,
      cgstPaise: 810,
      sgstPaise: 810,
      totalPaise: 10620,
    });
    expect(result).toMatchObject({ grossPaise: 11800, subtotalPaise: 10620, totalPaise: 10620 });
  });

  it('takes an amount discount off a tax-exclusive line, in the line’s own price basis', () => {
    const result = calculateBill(bill([line({ discount: { kind: 'amount', paise: 500 } })]));
    expect(only(result.lines)).toMatchObject({
      amountPaise: 10000,
      itemDiscountPaise: 500,
      grossPaise: 11800, // ₹100 + 18%, what the customer would pay with no discount
      subtotalPaise: 11210,
      taxablePaise: 9500,
      cgstPaise: 855,
      sgstPaise: 855,
      totalPaise: 11210,
    });
  });

  it.each<[number, number, number]>([
    [999, 1050, 105], // 10.5% of ₹9.99 = 104.895 paise
    [1000, 1050, 105],
    [10, 500, 1], // 0.5 paisa rounds up
    [9, 500, 0], // 0.45 paisa rounds down
    [10000, 10000, 10000], // 100% off
    [10000, 0, 0],
  ])('%i paise with %i bp off gives %i paise off', (unitPricePaise, basisPoints, off) => {
    const result = calculateBill(
      bill([line({ unitPricePaise, discount: { kind: 'percent', basisPoints } })]),
    );
    expect(only(result.lines).itemDiscountPaise).toBe(off);
  });

  it('charges no tax on a line given away free', () => {
    const result = calculateBill(
      bill([line({ discount: { kind: 'amount', paise: 10000 } })], INTER_STATE),
    );
    expect(only(result.lines)).toMatchObject({ taxablePaise: 0, igstPaise: 0, totalPaise: 0 });
  });

  it.each<Discount>([
    { kind: 'amount', paise: 10001 },
    { kind: 'amount', paise: -1 },
    { kind: 'amount', paise: 0.5 },
    { kind: 'percent', basisPoints: 10001 },
    { kind: 'percent', basisPoints: -1 },
    { kind: 'percent', basisPoints: 12.5 },
  ])('refuses the item discount %j on a ₹100 line', (discount) => {
    expect(() => calculateBill(bill([line({ discount })]))).toThrow(RangeError);
  });
});

describe('calculateBill: an amount off the bill (the customer pays exactly that much less)', () => {
  // Owner's decision 2026-11-18 (Module 02 #5): ₹X off the bill means the payable drops by ₹X.
  it('takes ₹10 off a tax-exclusive line: ₹118 becomes ₹108, tax taken out of it', () => {
    const result = calculateBill(bill([line()], { billDiscount: { kind: 'amount', paise: 1000 } }));
    // 10800 × 1800 ÷ 23600 = 823.73 → 824 each; taxable 10800 − 1648 = 9152
    expect(only(result.lines)).toMatchObject({
      grossPaise: 11800,
      subtotalPaise: 11800,
      billDiscountPaise: 1000,
      taxablePaise: 9152,
      cgstPaise: 824,
      sgstPaise: 824,
      totalPaise: 10800,
    });
    expect(result).toMatchObject({ billDiscountPaise: 1000, totalPaise: 10800 });
  });

  it('takes ₹10 off the same line sold to another state', () => {
    const result = calculateBill(
      bill([line()], { ...INTER_STATE, billDiscount: { kind: 'amount', paise: 1000 } }),
    );
    // 10800 × 1800 ÷ 11800 = 1647.46 → 1647; taxable 9153
    expect(only(result.lines)).toMatchObject({
      taxablePaise: 9153,
      igstPaise: 1647,
      totalPaise: 10800,
    });
  });

  it('takes ₹20 off a mixed bill (₹118 inclusive + ₹100 exclusive, both 18%)', () => {
    const lines = [line({ unitPricePaise: 11800, priceIncludesTax: true }), line()];
    const full = calculateBill(bill(lines));
    const result = calculateBill(bill(lines, { billDiscount: { kind: 'amount', paise: 2000 } }));
    expect(full).toMatchObject({ grossPaise: 23600, totalPaise: 23600 });
    expect(result.lines.map((l) => l.billDiscountPaise)).toEqual([1000, 1000]);
    expect(result).toMatchObject({
      grossPaise: 23600,
      subtotalPaise: 23600,
      billDiscountPaise: 2000,
      totalPaise: 21600,
    });
  });

  it('shares it by what the customer pays for each line, then takes the tax out', () => {
    const twoRates = [
      line({ unitPricePaise: 10000, rateBasisPoints: 1800, hsn: '3304' }), // pays ₹118
      line({ unitPricePaise: 30000, rateBasisPoints: 500, hsn: '0401' }), // pays ₹315
    ];
    const result = calculateBill(bill(twoRates, { billDiscount: { kind: 'amount', paise: 1000 } }));
    // ₹10 by 11800 : 31500 = 272.52 and 727.48; the leftover paisa goes to the bigger remainder
    const [first, second] = result.lines;
    expect(first).toMatchObject({
      billDiscountPaise: 273,
      totalPaise: 11527,
      cgstPaise: 879, // 11527 × 1800 ÷ 23600 = 879.17
      taxablePaise: 9769,
    });
    expect(second).toMatchObject({
      billDiscountPaise: 727,
      totalPaise: 30773,
      cgstPaise: 733, // 30773 × 500 ÷ 21000 = 732.69
      taxablePaise: 29307,
    });
    expect(result).toMatchObject({
      subtotalPaise: 43300,
      billDiscountPaise: 1000,
      totalPaise: 42300,
      roundOffPaise: 0,
      grandTotalPaise: 42300,
    });
  });

  it('shares one paisa to the first of equal lines', () => {
    const threeLines = [1, 2, 3].map(() => line({ rateBasisPoints: 0 }));
    const result = calculateBill(bill(threeLines, { billDiscount: { kind: 'amount', paise: 1 } }));
    expect(result.lines.map((l) => l.billDiscountPaise)).toEqual([1, 0, 0]);
  });

  it('shares by what is left after each item discount', () => {
    const lines = [line({ discount: { kind: 'percent', basisPoints: 10000 } }), line()];
    const result = calculateBill(bill(lines, { billDiscount: { kind: 'amount', paise: 500 } }));
    expect(result.lines.map((l) => l.billDiscountPaise)).toEqual([0, 500]);
  });

  it('can take off the whole bill', () => {
    const result = calculateBill(
      bill([line()], { billDiscount: { kind: 'amount', paise: 11800 } }),
    );
    expect(result).toMatchObject({ taxablePaise: 0, cgstPaise: 0, totalPaise: 0 });
  });

  it.each<Discount>([
    { kind: 'amount', paise: 11801 },
    { kind: 'amount', paise: -5 },
    { kind: 'amount', paise: 1.5 },
  ])('refuses %j off a bill of ₹118', (billDiscount) => {
    expect(() => calculateBill(bill([line()], { billDiscount }))).toThrow(RangeError);
  });

  it('refuses an amount off an empty bill', () => {
    expect(() => calculateBill(bill([], { billDiscount: { kind: 'amount', paise: 1 } }))).toThrow(
      RangeError,
    );
  });
});

describe('calculateBill: a percent off the bill', () => {
  it('takes the percent off each line in its own price basis', () => {
    // 10% off ₹100 + 18%: taxable ₹90, so the customer pays ₹106.20, ₹11.80 less
    const result = calculateBill(
      bill([line()], { billDiscount: { kind: 'percent', basisPoints: 1000 } }),
    );
    expect(only(result.lines)).toMatchObject({
      taxablePaise: 9000,
      cgstPaise: 810,
      totalPaise: 10620,
      billDiscountPaise: 1180, // how much less the customer pays
    });
  });

  it('works it out once on the subtotal, then shares it', () => {
    // 10% of ₹9.99 is 99.9 paise → 100 paise; 10% of each ₹3.33 line separately would give only 99
    const threeLines = [1, 2, 3].map(() => line({ unitPricePaise: 333, rateBasisPoints: 0 }));
    const result = calculateBill(
      bill(threeLines, { billDiscount: { kind: 'percent', basisPoints: 1000 } }),
    );
    expect(result.billDiscountPaise).toBe(100);
    expect(result.lines.map((l) => l.billDiscountPaise)).toEqual([34, 33, 33]);
  });

  it('allows 100%', () => {
    const result = calculateBill(
      bill([line(), line({ priceIncludesTax: true })], {
        billDiscount: { kind: 'percent', basisPoints: 10000 },
      }),
    );
    expect(result).toMatchObject({ taxablePaise: 0, cgstPaise: 0, grandTotalPaise: 0 });
  });

  it.each([10001, -1, 0.5])('refuses %d basis points', (basisPoints) => {
    expect(() =>
      calculateBill(bill([line()], { billDiscount: { kind: 'percent', basisPoints } })),
    ).toThrow(RangeError);
  });
});

describe('calculateBill: place of supply', () => {
  it('charges CGST + SGST within a state', () => {
    const result = calculateBill(bill([line()]));
    expect(result).toMatchObject({ tax: 'cgst-sgst', stateTaxName: 'SGST' });
  });

  it('charges IGST across states, with no state tax name', () => {
    const result = calculateBill(bill([line()], INTER_STATE));
    expect(result).toMatchObject({
      tax: 'igst',
      stateTaxName: null,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 1800,
    });
  });

  it('gives no state tax name on IGST from a Union Territory', () => {
    const result = calculateBill(
      bill([line()], { supplierStateCode: '04', placeOfSupplyStateCode: '07' }),
    );
    expect(result).toMatchObject({ tax: 'igst', stateTaxName: null });
  });

  it.each(['04', '26', '31', '35', '38', '97'])(
    'calls the state half UTGST in Union Territory %s',
    (code) => {
      const result = calculateBill(
        bill([line()], { supplierStateCode: code, placeOfSupplyStateCode: code }),
      );
      expect(result).toMatchObject({ tax: 'cgst-sgst', stateTaxName: 'UTGST', sgstPaise: 900 });
    },
  );

  it.each(['07', '34', '01', '27'])(
    'keeps SGST in %s (a state or a UT with a legislature)',
    (code) => {
      const result = calculateBill(
        bill([line()], { supplierStateCode: code, placeOfSupplyStateCode: code }),
      );
      expect(result.stateTaxName).toBe('SGST');
    },
  );

  it.each(['9', '099', 'UP', '', ' 09', '0a', '25', '96', '99'])(
    'refuses the state code %j',
    (code) => {
      expect(() => calculateBill(bill([line()], { placeOfSupplyStateCode: code }))).toThrow(
        RangeError,
      );
      expect(() => calculateBill(bill([line()], { supplierStateCode: code }))).toThrow(RangeError);
    },
  );
});

describe('calculateBill: composition and unregistered businesses', () => {
  it.each(['composition', 'unregistered'] as const)(
    'a %s business charges no tax, whatever the price basis',
    (scheme) => {
      const lines = [
        line({ priceIncludesTax: false }),
        line({ priceIncludesTax: true, unitPricePaise: 11800 }),
      ];
      const result = calculateBill(bill(lines, { scheme }));
      expect(result).toMatchObject({
        tax: 'none',
        stateTaxName: null,
        grossPaise: 21800,
        taxablePaise: 21800,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        totalPaise: 21800,
        grandTotalPaise: 21800,
      });
      expect(result.lines.map((l) => l.rateBasisPoints)).toEqual([0, 0]);
      expect(result.byRate).toEqual([
        {
          rateBasisPoints: 0,
          taxablePaise: 21800,
          cgstPaise: 0,
          sgstPaise: 0,
          igstPaise: 0,
          totalPaise: 21800,
        },
      ]);
    },
  );

  it.each(['composition', 'unregistered'] as const)(
    'a %s business can’t sell to another state (CGST Act ss. 10(2)(c) and 24(i))',
    (scheme) => {
      expect(() => calculateBill(bill([line()], { scheme, ...INTER_STATE }))).toThrow(RangeError);
    },
  );

  it('gives no state tax name in a Union Territory either', () => {
    const result = calculateBill(
      bill([line()], {
        scheme: 'composition',
        supplierStateCode: '04',
        placeOfSupplyStateCode: '04',
      }),
    );
    expect(result.stateTaxName).toBeNull();
  });

  it('still rounds off and takes discounts', () => {
    const result = calculateBill(
      bill([line({ unitPricePaise: 10099, discount: { kind: 'amount', paise: 49 } })], {
        scheme: 'composition',
        billDiscount: { kind: 'percent', basisPoints: 1000 },
      }),
    );
    expect(result).toMatchObject({
      grossPaise: 10099,
      subtotalPaise: 10050,
      billDiscountPaise: 1005,
      totalPaise: 9045,
      roundOffPaise: -45,
      grandTotalPaise: 9000,
    });
  });

  it('accepts an item with no HSN code', () => {
    const result = calculateBill(bill([line({ hsn: '' })], { scheme: 'unregistered' }));
    expect(only(result.lines).hsn).toBe('');
  });
});

describe('calculateBill: round-off to the nearest rupee', () => {
  it.each<[number, number, number]>([
    [10049, -49, 10000],
    [10050, 50, 10100],
    [10051, 49, 10100],
    [10000, 0, 10000],
    [10099, 1, 10100],
    [49, -49, 0],
    [50, 50, 100],
    [0, 0, 0],
  ])('a total of %i paise rounds by %i to %i', (total, roundOff, grandTotal) => {
    const result = calculateBill(bill([line({ unitPricePaise: total, rateBasisPoints: 0 })]));
    expect(result.totalPaise).toBe(total);
    expect(result.roundOffPaise).toBe(roundOff); // toBe also tells 0 from -0
    expect(result.grandTotalPaise).toBe(grandTotal);
  });

  it('gives an empty bill zero everywhere', () => {
    expect(calculateBill(bill([]))).toMatchObject({
      lines: [],
      grossPaise: 0,
      subtotalPaise: 0,
      billDiscountPaise: 0,
      totalPaise: 0,
      roundOffPaise: 0,
      grandTotalPaise: 0,
      byRate: [],
      byHsn: [],
    });
  });
});

describe('calculateBill: summaries by rate and by HSN', () => {
  const lines = [
    line({ unitPricePaise: 10000, rateBasisPoints: 1800, hsn: '1006' }),
    line({ unitPricePaise: 20000, rateBasisPoints: 500, hsn: '0401' }),
    line({ unitPricePaise: 5000, rateBasisPoints: 1800, hsn: '3304' }),
    line({ unitPricePaise: 1000, rateBasisPoints: 1800, hsn: '1006' }),
  ];
  const sum = (taxable: number, half: number) => ({
    taxablePaise: taxable,
    cgstPaise: half,
    sgstPaise: half,
    igstPaise: 0,
    totalPaise: taxable + 2 * half,
  });

  it('groups by rate, lowest first', () => {
    expect(calculateBill(bill(lines)).byRate).toEqual([
      { rateBasisPoints: 500, ...sum(20000, 500) },
      { rateBasisPoints: 1800, ...sum(16000, 1440) },
    ]);
  });

  it('groups by HSN code and rate, sorted by rate then code', () => {
    expect(calculateBill(bill(lines)).byHsn).toEqual([
      { hsn: '0401', rateBasisPoints: 500, ...sum(20000, 500) },
      { hsn: '1006', rateBasisPoints: 1800, ...sum(11000, 990) },
      { hsn: '3304', rateBasisPoints: 1800, ...sum(5000, 450) },
    ]);
  });

  it('keeps one HSN code sold at two rates apart', () => {
    const twoRates = [
      line({ hsn: '6109', rateBasisPoints: 500 }),
      line({ hsn: '6109', rateBasisPoints: 1800 }),
    ];
    expect(calculateBill(bill(twoRates)).byHsn.map((s) => s.rateBasisPoints)).toEqual([500, 1800]);
  });

  it('keeps the totals equal to the sum of the lines', () => {
    const result = calculateBill(bill(lines));
    expect(result).toMatchObject({
      grossPaise: 39880,
      subtotalPaise: 39880,
      billDiscountPaise: 0,
      taxablePaise: 36000,
      cgstPaise: 1940,
      sgstPaise: 1940,
      igstPaise: 0,
      totalPaise: 39880,
    });
  });

  it('copies each line’s HSN code and rate into its result', () => {
    const result = calculateBill(bill(lines));
    expect(result.lines.map((l) => [l.hsn, l.rateBasisPoints])).toEqual([
      ['1006', 1800],
      ['0401', 500],
      ['3304', 1800],
      ['1006', 1800],
    ]);
  });
});

describe('calculateBill: the discount off the taxable value, for printing a tax invoice', () => {
  // A tax invoice shows each line's value, its discount and its taxable value before tax
  // (CGST Act s. 15(3)(a)), so a line must add up: value − discount = taxable.
  it('gives an exclusive line with an item and a rupee bill discount in pre-tax terms', () => {
    // ₹100 + 18%, ₹5 off the item, ₹10 off the bill: the customer pays ₹112.10 − ₹10 = ₹102.10;
    // 10210 × 1800 ÷ 23600 = 778.73 → 779 each, taxable 10210 − 1558 = 8652
    const result = calculateBill(
      bill([line({ discount: { kind: 'amount', paise: 500 } })], {
        billDiscount: { kind: 'amount', paise: 1000 },
      }),
    );
    const l = only(result.lines);
    expect(l).toMatchObject({
      amountPaise: 10000,
      itemDiscountPaise: 500,
      billDiscountPaise: 1000,
      taxableBeforeDiscountsPaise: 10000,
      discountOffTaxablePaise: 1348,
      taxablePaise: 8652,
      totalPaise: 10210,
    });
  });

  it('gives a percent bill discount on an exclusive line in pre-tax terms', () => {
    const result = calculateBill(
      bill([line()], { billDiscount: { kind: 'percent', basisPoints: 1000 } }),
    );
    expect(only(result.lines)).toMatchObject({
      taxableBeforeDiscountsPaise: 10000,
      discountOffTaxablePaise: 1000,
      taxablePaise: 9000,
      billDiscountPaise: 1180,
    });
  });

  it('takes the tax out of an inclusive line’s price and its discount', () => {
    // ₹118 MRP at 18%, 10% off: worth ₹100 before tax, ₹10 off, taxable ₹90
    const result = calculateBill(
      bill([
        line({
          unitPricePaise: 11800,
          priceIncludesTax: true,
          discount: { kind: 'percent', basisPoints: 1000 },
        }),
      ]),
    );
    expect(only(result.lines)).toMatchObject({
      taxableBeforeDiscountsPaise: 10000,
      discountOffTaxablePaise: 1000,
      taxablePaise: 9000,
    });
  });

  it('gives a line with no discount no discount off its taxable value', () => {
    const result = calculateBill(
      bill([line(), line({ unitPricePaise: 10000, priceIncludesTax: true })]),
    );
    expect(result.lines.map((l) => l.discountOffTaxablePaise)).toEqual([0, 0]);
    expect(result.lines.map((l) => l.taxableBeforeDiscountsPaise)).toEqual([10000, 8474]);
  });

  it('uses the plain price for a business that charges no tax', () => {
    const result = calculateBill(
      bill([line({ priceIncludesTax: true, discount: { kind: 'amount', paise: 300 } })], {
        scheme: 'composition',
        billDiscount: { kind: 'amount', paise: 200 },
      }),
    );
    expect(only(result.lines)).toMatchObject({
      taxableBeforeDiscountsPaise: 10000,
      discountOffTaxablePaise: 500,
      taxablePaise: 9500,
    });
  });

  it('never prints a negative discount, even when rounding moves a tiny line’s taxable value', () => {
    // 11 paise at 40% inclusive: 2 + 2 paise tax, taxable 7. One paisa off the bill leaves
    // 10 paise: 1 + 1 paise tax, taxable 8. The taxable value went up by a paisa.
    const result = calculateBill(
      bill([line({ unitPricePaise: 11, rateBasisPoints: 4000, priceIncludesTax: true })], {
        billDiscount: { kind: 'amount', paise: 1 },
      }),
    );
    const l = only(result.lines);
    expect(l).toMatchObject({ taxablePaise: 8, cgstPaise: 1, totalPaise: 10 });
    expect(l.discountOffTaxablePaise).toBe(0);
    expect(l.taxableBeforeDiscountsPaise - l.discountOffTaxablePaise).toBe(l.taxablePaise);
  });
});

describe('calculateBill: bad input', () => {
  it.each<[string, Partial<BillLineInput>]>([
    ['a negative price', { unitPricePaise: -1 }],
    ['a price in fractions of a paisa', { unitPricePaise: 1.5 }],
    ['an unsafe price', { unitPricePaise: 2 ** 53 }],
    ['a quantity of 0', { quantityThousandths: 0 }],
    ['a negative quantity', { quantityThousandths: -1000 }],
    ['a fractional quantity', { quantityThousandths: 0.5 }],
    ['a negative rate', { rateBasisPoints: -1 }],
    ['a rate over 100%', { rateBasisPoints: 10001 }],
    ['a fractional rate', { rateBasisPoints: 1.5 }],
    ['a NaN price', { unitPricePaise: Number.NaN }],
    ['no HSN code on a tax invoice', { hsn: '' }],
    ['a 3-digit HSN code', { hsn: '100' }],
    ['a 5-digit HSN code', { hsn: '10061' }],
    ['a 9-digit HSN code', { hsn: '100610109' }],
    ['an HSN code with a space', { hsn: '1006 ' }],
    ['an HSN code with letters', { hsn: '10a6' }],
  ])('refuses %s', (_name, overrides) => {
    expect(() => calculateBill(bill([line(overrides)]))).toThrow(RangeError);
  });

  it.each(['1006', '100630', '10063020'])('accepts the HSN code %s', (hsn) => {
    expect(only(calculateBill(bill([line({ hsn })])).lines).hsn).toBe(hsn);
  });

  it.each(['false', 'true', 0, 1, null, undefined])(
    'refuses %j for priceIncludesTax from untyped code',
    (value) => {
      const untyped = { ...line(), priceIncludesTax: value } as unknown as BillLineInput;
      expect(() => calculateBill(bill([untyped]))).toThrow(RangeError);
    },
  );

  it('refuses an HSN code that isn’t a string', () => {
    const untyped = { ...line(), hsn: 1006 } as unknown as BillLineInput;
    expect(() => calculateBill(bill([untyped]))).toThrow(RangeError);
  });

  it('refuses an amount past the safe range', () => {
    const huge = line({ unitPricePaise: Number.MAX_SAFE_INTEGER, quantityThousandths: 2000 });
    expect(() => calculateBill(bill([huge]))).toThrow(RangeError);
  });

  it('refuses a bill whose total is past the safe range, even when each line is safe', () => {
    const big = line({ unitPricePaise: 2 ** 52, rateBasisPoints: 0 });
    expect(() => calculateBill(bill([big, big, big]))).toThrow(RangeError);
  });

  it('refuses an unknown discount kind on an item or the bill, naming it', () => {
    const unknown = { kind: 'pct', basisPoints: 1000 } as unknown as Discount;
    expect(() => calculateBill(bill([line({ discount: unknown })]))).toThrow(/kind.*"pct"/);
    expect(() => calculateBill(bill([line()], { billDiscount: unknown }))).toThrow(/kind.*"pct"/);
    expect(() => calculateBill(bill([line()], { billDiscount: unknown }))).toThrow(RangeError);
  });

  it('refuses an unknown scheme from untyped code', () => {
    const input = { ...bill([line()]), scheme: 'exempt' } as unknown as BillInput;
    expect(() => calculateBill(input)).toThrow(RangeError);
  });
});

/** mulberry32: a tiny seeded generator, so the random carts are the same on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How a generated cart is discounted; an amount is a fraction of the subtotal, known later. */
type BillDiscountChoice =
  | { readonly kind: 'none' }
  | { readonly kind: 'percent'; readonly basisPoints: number }
  | { readonly kind: 'amount'; readonly fraction: number };

describe('calculateBill: invariants over generated carts', () => {
  const random = seeded(20261118);
  const int = (max: number) => Math.floor(random() * (max + 1));
  const pick = <T>(items: readonly T[]): T => items[int(items.length - 1)] as T;
  const RATES = [0, 25, 300, 500, 1800, 4000];
  const STATES = ['09', '27', '04', '26'];

  const carts = Array.from({ length: 400 }, (): [BillInput, BillDiscountChoice] => {
    const lines = Array.from({ length: int(8) }, (): BillLineInput => {
      const unitPricePaise = int(500000);
      const quantityThousandths = 1 + int(50000);
      const floorAmount = Math.floor((unitPricePaise * quantityThousandths) / 1000);
      const discount = pick<Discount | undefined>([
        undefined,
        { kind: 'percent', basisPoints: int(10000) },
        { kind: 'amount', paise: int(floorAmount) },
      ]);
      return {
        unitPricePaise,
        quantityThousandths,
        rateBasisPoints: pick(RATES),
        priceIncludesTax: random() < 0.5,
        hsn: pick(['1006', '040110', '33049910']),
        ...(discount ? { discount } : {}),
      };
    });
    const scheme = pick(['regular', 'regular', 'regular', 'composition', 'unregistered'] as const);
    const supplierStateCode = pick(STATES);
    // Composition and unregistered businesses sell only within their own state.
    const placeOfSupplyStateCode = scheme === 'regular' ? pick(STATES) : supplierStateCode;
    const choice = pick<BillDiscountChoice>([
      { kind: 'none' },
      { kind: 'percent', basisPoints: int(3000) },
      { kind: 'amount', fraction: random() },
    ]);
    return [{ scheme, supplierStateCode, placeOfSupplyStateCode, lines }, choice];
  });

  const total = <T>(items: readonly T[], field: (item: T) => number) =>
    items.reduce((sum, item) => sum + field(item), 0);

  function withDiscount(plain: BillInput, choice: BillDiscountChoice, subtotal: number): BillInput {
    if (choice.kind === 'none') return plain;
    if (choice.kind === 'percent') return { ...plain, billDiscount: choice };
    const paise = Math.floor(subtotal * choice.fraction);
    return { ...plain, billDiscount: { kind: 'amount', paise } };
  }

  it.each(carts.map(([cart, choice], index) => [index, cart, choice] as const))(
    'cart %i',
    (_index, plain, choice) => {
      const undiscounted = calculateBill(plain);
      const cart = withDiscount(plain, choice, undiscounted.subtotalPaise);
      const result = calculateBill(cart);

      // The owner's rule: ₹X off the bill means the customer pays exactly ₹X less.
      if (cart.billDiscount?.kind === 'amount') {
        expect(result.billDiscountPaise).toBe(cart.billDiscount.paise);
        expect(undiscounted.totalPaise - result.totalPaise).toBe(cart.billDiscount.paise);
      }
      expect(result.subtotalPaise).toBe(undiscounted.totalPaise);

      expect(result.lines).toHaveLength(cart.lines.length);
      for (const [index, l] of result.lines.entries()) {
        const input = cart.lines[index];
        if (input === undefined) throw new Error(`No input for line ${String(index)}`);
        const afterItemDiscount = l.amountPaise - l.itemDiscountPaise;
        expect(afterItemDiscount).toBeGreaterThanOrEqual(0);
        expect(l.grossPaise).toBeGreaterThanOrEqual(l.subtotalPaise);
        expect(l.billDiscountPaise).toBe(l.subtotalPaise - l.totalPaise);
        // A printed tax invoice line adds up: value before tax − discount = taxable value.
        expect(l.discountOffTaxablePaise).toBeGreaterThanOrEqual(0);
        expect(l.taxableBeforeDiscountsPaise - l.discountOffTaxablePaise).toBe(l.taxablePaise);
        if (result.tax === 'none' || !input.priceIncludesTax) {
          expect(l.taxableBeforeDiscountsPaise).toBe(l.amountPaise);
        }
        if (l.amountPaise === l.totalPaise && result.tax === 'none') {
          expect(l.discountOffTaxablePaise).toBe(0);
        }
        expect(l.totalPaise).toBeGreaterThanOrEqual(0);
        expect(l.totalPaise).toBe(l.taxablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise);
        expect(l.cgstPaise).toBe(l.sgstPaise);
        if (result.tax === 'none' || input.priceIncludesTax) {
          expect(l.subtotalPaise).toBe(afterItemDiscount);
        }
        if (result.tax !== 'none' && !input.priceIncludesTax && l.billDiscountPaise === 0) {
          expect(l.taxablePaise).toBe(afterItemDiscount);
        }
        // The taxable value is within one paisa of the exact total ÷ (1 + rate) …
        const exact = (l.totalPaise * 10000) / (10000 + l.rateBasisPoints);
        expect(Math.abs(l.taxablePaise - exact)).toBeLessThanOrEqual(1);
        // … and each tax within one paisa of rate × taxable, rounded.
        const half = Math.round((l.taxablePaise * l.rateBasisPoints) / 20000);
        const full = Math.round((l.taxablePaise * l.rateBasisPoints) / 10000);
        if (result.tax === 'cgst-sgst') expect(Math.abs(l.cgstPaise - half)).toBeLessThanOrEqual(1);
        if (result.tax === 'igst') expect(Math.abs(l.igstPaise - full)).toBeLessThanOrEqual(1);
      }

      expect(result.stateTaxName === null).toBe(result.tax !== 'cgst-sgst');
      expect(result.grossPaise).toBe(total(result.lines, (l) => l.grossPaise));
      expect(result.subtotalPaise).toBe(total(result.lines, (l) => l.subtotalPaise));
      expect(result.billDiscountPaise).toBe(total(result.lines, (l) => l.billDiscountPaise));
      expect(result.totalPaise).toBe(result.subtotalPaise - result.billDiscountPaise);
      expect(result.taxablePaise).toBe(total(result.lines, (l) => l.taxablePaise));
      expect(result.cgstPaise).toBe(total(result.lines, (l) => l.cgstPaise));
      expect(result.sgstPaise).toBe(total(result.lines, (l) => l.sgstPaise));
      expect(result.igstPaise).toBe(total(result.lines, (l) => l.igstPaise));
      expect(result.totalPaise).toBe(total(result.lines, (l) => l.totalPaise));
      expect(result.roundOffPaise).toBeGreaterThanOrEqual(-49);
      expect(result.roundOffPaise).toBeLessThanOrEqual(50);
      expect(result.grandTotalPaise % 100).toBe(0);
      expect(result.grandTotalPaise).toBe(result.totalPaise + result.roundOffPaise);

      for (const summary of [result.byRate, result.byHsn]) {
        expect(total(summary, (s) => s.taxablePaise)).toBe(result.taxablePaise);
        expect(total(summary, (s) => s.cgstPaise)).toBe(result.cgstPaise);
        expect(total(summary, (s) => s.sgstPaise)).toBe(result.sgstPaise);
        expect(total(summary, (s) => s.igstPaise)).toBe(result.igstPaise);
        expect(total(summary, (s) => s.totalPaise)).toBe(result.totalPaise);
      }
    },
  );
});

describe('calculateBill: what a person can ask for but the engine refuses (BillError)', () => {
  function refusal(input: BillInput): BillError {
    try {
      calculateBill(input);
    } catch (error) {
      if (error instanceof BillError) return error;
      throw error;
    }
    throw new Error('Expected a BillError');
  }

  it('names the line whose ₹ discount is more than the line', () => {
    const error = refusal(bill([line(), line({ discount: { kind: 'amount', paise: 10001 } })]));
    expect(error).toBeInstanceOf(RangeError);
    expect(error).toMatchObject({ code: 'line_discount_too_big', line: 2 });
  });

  it('says when a ₹ bill discount is more than the bill', () => {
    const billDiscount = { kind: 'amount', paise: 11801 } as const;
    expect(refusal(bill([line()], { billDiscount }))).toMatchObject({
      code: 'bill_discount_too_big',
      line: null,
    });
  });

  it.each(['composition', 'unregistered'] as const)(
    'says a %s business can’t sell to another state',
    (scheme) => {
      expect(refusal(bill([line()], { scheme, ...INTER_STATE })).code).toBe('other_state');
    },
  );

  it('says when a total is too large to count', () => {
    const big = line({ unitPricePaise: 2 ** 52, rateBasisPoints: 0 });
    expect(refusal(bill([big, big, big])).code).toBe('too_large');
  });

  it('keeps a plain RangeError for a caller’s bug, such as an unknown scheme', () => {
    const input = { ...bill([line()]), scheme: 'exempt' } as unknown as BillInput;
    expect(() => calculateBill(input)).toThrow(RangeError);
    expect(() => calculateBill(input)).not.toThrow(BillError);
  });
});

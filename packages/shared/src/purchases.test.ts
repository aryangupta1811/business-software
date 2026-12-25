import { describe, expect, it } from 'vitest';
import {
  pricePurchase,
  purchaseTaxKind,
  type PurchaseInput,
  type PurchaseLineInput,
} from './purchases.js';
import {
  averageAfter,
  averageWithout,
  type CostMovement,
  type StockMovementKind,
} from './stock.js';

/** Ten pieces at ₹110 before GST, 18%, unless overridden. */
function line(overrides: Partial<PurchaseLineInput> = {}): PurchaseLineInput {
  return {
    quantityThousandths: 10_000,
    unitCostPaise: 11_000,
    rateBasisPoints: 1800,
    stockQuantity: 10_000,
    ...overrides,
  };
}

/** A regular business buying in its own state, unless overridden. */
function purchase(overrides: Partial<PurchaseInput> = {}): PurchaseInput {
  return {
    scheme: 'regular',
    tax: 'cgst-sgst',
    pricesIncludeTax: false,
    lines: [line()],
    otherCharges: null,
    billTotalPaise: 129_800,
    ...overrides,
  };
}

describe('pricePurchase', () => {
  const free = line({ stockQuantity: 11_000 });

  it('spreads the cost over free goods, without GST for a regular business (the design example)', () => {
    const priced = pricePurchase(purchase({ lines: [free] }));
    expect(priced.lines).toEqual([
      {
        discountPaise: 0,
        taxablePaise: 110_000,
        cgstPaise: 9_900,
        sgstPaise: 9_900,
        igstPaise: 0,
        totalPaise: 129_800,
        costPerStockUnitPaise: 10_000,
      },
    ]);
    expect(priced).toMatchObject({ calculatedPaise: 129_800, roundOffPaise: 0, matches: true });
  });

  it('puts GST into the cost when it cannot be claimed back (`04` #13)', () => {
    for (const scheme of ['composition', 'unregistered'] as const) {
      const priced = pricePurchase(purchase({ scheme, lines: [free] }));
      expect(priced.lines[0]?.costPerStockUnitPaise).toBe(11_800);
      expect(priced.lines[0]?.cgstPaise).toBe(9_900);
    }
  });

  it('takes GST out of prices that include it, and uses IGST from another state', () => {
    const priced = pricePurchase(
      purchase({ tax: 'igst', pricesIncludeTax: true, lines: [line({ unitCostPaise: 11_800 })] }),
    );
    expect(priced.lines[0]).toMatchObject({
      taxablePaise: 100_000,
      igstPaise: 18_000,
      cgstPaise: 0,
      totalPaise: 118_000,
      costPerStockUnitPaise: 10_000,
    });
  });

  it('charges no GST when the supplier has no GSTIN', () => {
    const priced = pricePurchase(purchase({ tax: 'none' }));
    expect(priced.calculatedPaise).toBe(110_000);
    expect(priced.lines[0]).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
  });

  it('takes the line discount off before GST and the cost', () => {
    const percent = line({ discount: { kind: 'percent', basisPoints: 1000 } });
    const amount = line({ discount: { kind: 'amount', paise: 11_000 } });
    for (const discounted of [percent, amount]) {
      expect(pricePurchase(purchase({ lines: [discounted] })).lines[0]).toMatchObject({
        discountPaise: 11_000,
        taxablePaise: 99_000,
        cgstPaise: 8_910,
        costPerStockUnitPaise: 9_900,
      });
    }
    expect(() =>
      pricePurchase(purchase({ lines: [line({ discount: { kind: 'amount', paise: 110_001 } })] })),
    ).toThrow(RangeError);
  });

  it('keeps other charges, with their own GST, out of the item cost (`04` #5)', () => {
    const priced = pricePurchase(
      purchase({
        lines: [free],
        otherCharges: { amountPaise: 5_000, rateBasisPoints: 1800 },
        billTotalPaise: 135_700,
      }),
    );
    expect(priced.otherCharges).toEqual({
      taxablePaise: 5_000,
      cgstPaise: 450,
      sgstPaise: 450,
      igstPaise: 0,
      totalPaise: 5_900,
    });
    expect(priced.calculatedPaise).toBe(135_700);
    expect(priced.taxablePaise).toBe(115_000);
    expect(priced.lines[0]?.costPerStockUnitPaise).toBe(10_000);
  });

  it('accepts a bill total within ₹1 and stores the difference as round-off (`04` #6)', () => {
    const check = (billTotalPaise: number) => {
      const { matches, roundOffPaise } = pricePurchase(purchase({ billTotalPaise }));
      return { matches, roundOffPaise };
    };
    expect(check(129_900)).toEqual({ matches: true, roundOffPaise: 100 });
    expect(check(129_700)).toEqual({ matches: true, roundOffPaise: -100 });
    expect(check(129_901).matches).toBe(false);
    expect(check(129_699).matches).toBe(false);
  });

  it('costs a pack per stock unit, and refuses a line that adds no stock', () => {
    // Two boxes of 12 at ₹120 a box: ₹10 a piece.
    const box = line({ quantityThousandths: 2_000, unitCostPaise: 12_000, stockQuantity: 24_000 });
    expect(pricePurchase(purchase({ lines: [box] })).lines[0]?.costPerStockUnitPaise).toBe(1_000);
    expect(() => pricePurchase(purchase({ lines: [line({ stockQuantity: 0 })] }))).toThrow(
      RangeError,
    );
    expect(() => pricePurchase(purchase({ lines: [] }))).toThrow(RangeError);
  });

  it('adds up for any mix of lines', () => {
    let seed = 7;
    const next = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };
    for (let run = 0; run < 2000; run += 1) {
      const pricesIncludeTax = next(2) === 1;
      const priced = pricePurchase(
        purchase({
          tax: (['cgst-sgst', 'igst', 'none'] as const)[next(3)] ?? 'none',
          pricesIncludeTax,
          lines: Array.from({ length: 1 + next(5) }, () => {
            const quantityThousandths = 1 + next(50_000);
            return line({
              quantityThousandths,
              unitCostPaise: next(100_000),
              rateBasisPoints: [0, 500, 1200, 1800, 2800][next(5)] ?? 0,
              stockQuantity: quantityThousandths + next(5_000),
              discount: { kind: 'percent', basisPoints: next(10_001) },
            });
          }),
          otherCharges: next(2) === 1 ? { amountPaise: next(50_000), rateBasisPoints: 1800 } : null,
        }),
      );
      const parts = [...priced.lines, ...(priced.otherCharges ? [priced.otherCharges] : [])];
      const sum = (key: 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'totalPaise') =>
        parts.reduce((all, part) => all + part[key], 0);
      for (const part of parts) {
        expect(part.cgstPaise).toBe(part.sgstPaise);
        expect(part.totalPaise).toBe(
          part.taxablePaise + part.cgstPaise + part.sgstPaise + part.igstPaise,
        );
        expect(part.taxablePaise).toBeGreaterThanOrEqual(0);
      }
      expect(priced.taxablePaise).toBe(sum('taxablePaise'));
      expect(priced.cgstPaise).toBe(sum('cgstPaise'));
      expect(priced.igstPaise).toBe(sum('igstPaise'));
      expect(priced.calculatedPaise).toBe(sum('totalPaise'));
    }
  });
});

describe('purchaseTaxKind', () => {
  it('compares the states, and is none without a GSTIN', () => {
    const kind = (supplierGstin: string | null, supplierStateCode: string) =>
      purchaseTaxKind({ supplierGstin, supplierStateCode, branchStateCode: '09' });
    expect(kind('09ABCDE1234F1Z0', '09')).toBe('cgst-sgst');
    expect(kind('27ABCDE1234F1Z0', '27')).toBe('igst');
    expect(kind(null, '27')).toBe('none');
  });
});

describe('averageWithout', () => {
  const MISTAKE = 'mistake';
  const none: ReadonlySet<string> = new Set();
  const mistaken: ReadonlySet<string> = new Set([MISTAKE]);
  const move = (
    kind: StockMovementKind,
    quantity: number,
    unitCost: number | null,
    source: { billId?: string; purchaseId?: string } = {},
  ): CostMovement => ({ kind, quantity, unitCost, billId: null, purchaseId: null, ...source });
  const opening = move('opening', 10_000, 10_000);
  const mistake = move('purchase', 10_000, 100_000, { purchaseId: MISTAKE });

  it('is what the movements gave one by one when nothing is left out', () => {
    expect(averageWithout([], none)).toBeNull();
    expect(averageWithout([opening, mistake], none)).toBe(55_000);
  });

  it('forgets a purchase and its cancellation, keeping real purchases at their own cost', () => {
    const undone = move('purchase_cancelled', -10_000, 100_000, { purchaseId: MISTAKE });
    const real = move('purchase', 10_000, 12_000, { purchaseId: 'real' });
    expect(averageWithout([opening, mistake, undone, real], mistaken)).toBe(11_000);
  });

  it('puts found stock in at the average it would have had, not the mistaken one', () => {
    const found = move('adjustment', 5_000, 55_000);
    expect(averageWithout([opening, mistake, found], mistaken)).toBe(10_000);
  });

  it.each(['sale_return', 'sale_cancelled'] as const)(
    'brings a %s back at what the goods would have cost at the sale',
    (kind) => {
      const sold = move('sale', -5_000, 55_000, { billId: 'bill' });
      const real = move('purchase', 5_000, 20_000, { purchaseId: 'real' });
      const back = move(kind, 5_000, 55_000, { billId: 'bill' });
      // 5 left at 100, 5 in at 200 = 150; then 5 back at 100.
      expect(averageWithout([opening, mistake, sold, real, back], mistaken)).toBe(13_333);
    },
  );

  it('trusts a recorded cost from before the mistake, and nothing guessed after it', () => {
    const found = move('adjustment', 5_000, 6_000);
    expect(averageWithout([found, mistake], mistaken)).toBe(6_000);
    expect(averageWithout([mistake, move('adjustment', 5_000, 100_000)], mistaken)).toBeNull();
  });

  it('trusts a recorded cost again once the mistake is cancelled', () => {
    const undone = move('purchase_cancelled', -10_000, 100_000, { purchaseId: MISTAKE });
    const found = move('adjustment', 5_000, 6_000);
    expect(averageWithout([mistake, undone, found], mistaken)).toBe(6_000);
  });

  // The same shop twice, once with the mistake and once without it: cancelling must give the
  // second shop's average exactly, whatever happened around the mistake.
  it('equals a shop that never made the mistake, for random histories', () => {
    let seed = 20_261_225;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    for (let round = 0; round < 3_000; round += 1) {
      const steps = Array.from({ length: 1 + random(14) }, () => ({
        what: random(5),
        quantity: 1 + random(20_000),
        cost: random(200_000),
        bill: random(4),
      }));
      const at = random(steps.length + 1);
      // Half of the mistakes are cancelled along the way, and the shop goes on after that.
      const cancelledAt = at + random(2 * (steps.length - at) + 1);
      const run = (withMistake: boolean) => {
        const movements: CostMovement[] = [opening];
        let quantity = opening.quantity;
        let average = opening.unitCost;
        let undone = false;
        const sales: { billId: string; quantity: number; unitCost: number | null }[] = [];
        const add = (movement: CostMovement) => {
          movements.push(movement);
          average = undone
            ? averageWithout(movements, mistaken)
            : averageAfter(quantity, average, movement.quantity, movement.unitCost);
          quantity += movement.quantity;
        };
        steps.forEach((step, index) => {
          if (index === at && withMistake) add(mistake);
          if (index === cancelledAt && withMistake) {
            undone = true;
            add(move('purchase_cancelled', -10_000, 100_000, { purchaseId: MISTAKE }));
          }
          const billId = `bill ${String(index)}`;
          const sale = sales[step.bill];
          if (step.what === 0)
            add(move('purchase', step.quantity, step.cost, { purchaseId: billId }));
          else if (step.what === 1) add(move('adjustment', step.quantity, average));
          else if (step.what === 2 && sale !== undefined) {
            add(move('sale_return', sale.quantity, sale.unitCost, { billId: sale.billId }));
          } else {
            sales.push({ billId, quantity: step.quantity, unitCost: average });
            add(move('sale', -step.quantity, average, { billId }));
          }
        });
        if (at === steps.length && withMistake) add(mistake);
        return { movements, average };
      };
      expect(averageWithout(run(true).movements, mistaken)).toBe(run(false).average);
    }
  });
});

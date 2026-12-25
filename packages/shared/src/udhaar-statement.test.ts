import { describe, expect, it } from 'vitest';
import { statementFigures, statementPeriodSchema, type StatementLine } from './udhaar-statement.js';

function line(businessDate: string, amountPaise: number, extra: Partial<StatementLine> = {}) {
  return {
    businessDate,
    kind: amountPaise > 0 ? ('bill' as const) : ('payment' as const),
    amountPaise,
    balanceAfterPaise: 0,
    billNumber: null,
    creditNoteNumber: null,
    mode: null,
    reference: null,
    ...extra,
  };
}

const LEDGER = [
  line('2026-10-05', 50_000),
  line('2026-10-31', -20_000),
  line('2026-11-01', 10_000),
  line('2026-11-30', -45_000),
  line('2026-12-01', 7_000),
];

describe('statementFigures', () => {
  it('opens with the balance before the period and ends with the balance on its last day', () => {
    const figures = statementFigures(LEDGER, { from: '2026-11-01', to: '2026-11-30' });
    expect(figures).toMatchObject({
      openingPaise: 30_000,
      addedPaise: 10_000,
      paidPaise: 45_000,
      closingPaise: -5_000,
    });
    // Both ends of the period are in it.
    expect(
      figures.lines.map(({ businessDate, balanceAfterPaise }) => [businessDate, balanceAfterPaise]),
    ).toEqual([
      ['2026-11-01', 40_000],
      ['2026-11-30', -5_000],
    ]);
  });

  it('is the balance alone when nothing happened in the period', () => {
    expect(statementFigures(LEDGER, { from: '2026-11-10', to: '2026-11-12' })).toEqual({
      openingPaise: 40_000,
      lines: [],
      addedPaise: 0,
      paidPaise: 0,
      closingPaise: 40_000,
    });
  });

  it('carries on from one period to the next', () => {
    const november = statementFigures(LEDGER, { from: '2026-11-01', to: '2026-11-30' });
    const december = statementFigures(LEDGER, { from: '2026-12-01', to: '2026-12-31' });
    expect(december.openingPaise).toBe(november.closingPaise);
  });

  it("leaves out the owner's own note and everything else a customer shouldn't see", () => {
    const entry = { ...line('2026-11-01', 10_000), reason: 'he never pays', createdBy: 'x' };
    const { lines } = statementFigures([entry], { from: '2026-11-01', to: '2026-11-01' });
    expect(JSON.stringify(lines)).not.toMatch(/never pays|createdBy/);
  });
});

describe('statementPeriodSchema', () => {
  it('takes two calendar days in order', () => {
    expect(statementPeriodSchema.safeParse({ from: '2026-11-01', to: '2026-11-01' }).success).toBe(
      true,
    );
    for (const period of [
      { from: '2026-11-02', to: '2026-11-01' },
      { from: '2026-02-30', to: '2026-03-01' },
      { from: '2026-11-01' },
    ]) {
      expect(statementPeriodSchema.safeParse(period).success).toBe(false);
    }
  });
});

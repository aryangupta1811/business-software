// The salary slip on paper (`05` #22, #24).
import type { SalarySlipPaper } from '@business-software/shared';
import { describe, expect, it } from 'vitest';
import { renderSalarySlip } from './salary-slip.js';
import { sampleSalarySlip } from './sample.js';

const printed = (doc: SalarySlipPaper) =>
  renderSalarySlip(doc)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');
const withSlip = (change: Partial<SalarySlipPaper['slip']>): SalarySlipPaper => {
  const doc = sampleSalarySlip();
  return { ...doc, slip: { ...doc.slip, ...change } };
};

describe('renderSalarySlip', () => {
  it('says whose it is, from which shop and branch, for which month and salary', () => {
    const words = printed(sampleSalarySlip());
    expect(words).toContain('Sample Store');
    expect(words).toContain('Salary slip');
    expect(words).toContain('Month November 2026');
    expect(words).toContain('Salary ₹12,000.00 a month');
    expect(words).toContain('Raju Singh');
  });

  it('names the branch only where it differs from the shop', () => {
    const doc = sampleSalarySlip();
    const at = (branchName: string) => printed({ ...doc, seller: { ...doc.seller, branchName } });
    expect(at('Station Road')).toContain('Raju Singh Station Road Details');
    expect(at(doc.seller.businessName)).toContain('Raju Singh Details');
  });

  it('adds up line by line to what there is to pay', () => {
    const words = printed(sampleSalarySlip());
    expect(words).toContain('Basic 30 of 30 days 12,000.00');
    // A day, a half-day, and the second paid leave where one is allowed.
    expect(words).toContain(
      'Less days absent 2.5 days, includes 1 paid leave beyond the 1 allowed 1,000.00',
    );
    expect(words).toContain('Work on days off 1 day 400.00');
    expect(words).toContain('Overtime 1.5 hours at ₹60.00 an hour 90.00');
    expect(words).toContain('Bonus or extra pay Diwali 500.00');
    expect(words).toContain('Fine Broke a glass jar 100.00');
    expect(words).toContain('Total 12,990.00 3,100.00');
    expect(words).toContain('To pay ₹9,890.00');
    expect(words).toContain('Rupees Nine Thousand Eight Hundred Ninety Only');
  });

  it('shows the advance taken off and what is still to return (05 #22)', () => {
    const words = printed(sampleSalarySlip());
    expect(words).toContain('Advance taken off 2,000.00');
    expect(words).toContain('Advance still to return: ₹2,000.00');
    // Nothing owed and nothing taken off: no line about it.
    expect(printed(withSlip({ recoveryPaise: 0, advanceAfterPaise: 0 }))).not.toContain('Advance');
    // An advance that is only waiting still shows.
    expect(printed(withSlip({ recoveryPaise: 0, advanceAfterPaise: 100 }))).toContain(
      'Advance still to return: ₹1.00',
    );
  });

  it('counts the late days beside the others, though they take nothing off (05 #14)', () => {
    const words = printed(sampleSalarySlip());
    expect(words).toContain('Half days 1 Absent 1 Paid leave 2');
    expect(words).toContain('Late 1');
  });

  it('is a final settlement for the month someone left (05 #4)', () => {
    const words = printed(withSlip({ settlement: true }));
    expect(words).toContain('Final settlement');
    expect(words).not.toContain('Salary slip');
  });

  it('says why marked overtime paid nothing', () => {
    expect(printed(withSlip({ overtimeRatePaise: null, overtimePaise: 0 }))).toContain(
      'Overtime 1.5 hours, no overtime rate set 0.00',
    );
  });

  it('pays a daily wage by the days worked, to the half, with no line for days absent', () => {
    const words = printed(
      withSlip({ rate: { kind: 'daily', amountPaise: 50_000 }, basicPaise: 1_225_000 }),
    );
    expect(words).toContain('Salary ₹500.00 a day');
    expect(words).toContain('Basic 24.5 days 12,250.00');
    expect(words).not.toContain('Less days absent');
  });

  it('puts a round off in the column its sign belongs to', () => {
    expect(renderSalarySlip(withSlip({ roundOffPaise: 40 }))).toContain('<td>0.40</td><td></td>');
    expect(renderSalarySlip(withSlip({ roundOffPaise: -40 }))).toContain('<td></td><td>0.40</td>');
  });

  it('prints in Hindi with Latin digits', () => {
    const words = printed(sampleSalarySlip({ language: 'hi' }));
    expect(words).toContain('वेतन पर्ची');
    expect(words).toContain('नवंबर 2026');
    expect(words).toContain('30 में से 30 दिन');
    expect(words).toContain('कुल देना ₹9,890.00');
    expect(words).not.toMatch(/[०-९]/);
    expect(words).not.toMatch(/Basic|Overtime|To pay|November/);
  });

  it('escapes what people typed', () => {
    const evil = '<script>alert(1)</script>';
    const html = renderSalarySlip({
      ...withSlip({
        adjustments: [{ id: 'a1', kind: 'fine', amountPaise: 100, reason: evil }],
      }),
      personName: evil,
    });
    expect(html).not.toContain('<script');
  });
});

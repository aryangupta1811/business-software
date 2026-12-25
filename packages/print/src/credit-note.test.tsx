// The printed credit note (P1.16; `02` #15; ADR 0051).
import type { CreditNoteView, PrintSize } from '@business-software/shared';
import { describe, expect, it } from 'vitest';
import { renderCreditNote } from './credit-note.js';
import { printCss } from './css.js';
import { amount } from './format.js';
import { sampleCreditNote } from './sample.js';

const SIZES = ['80', '58', 'a4'] as const;
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const printed = (note: CreditNoteView, size: PrintSize = '80', reprintedAt?: string) =>
  text(renderCreditNote(note, { size, ...(reprintedAt !== undefined && { reprintedAt }) }));

const note = sampleCreditNote();

describe('what it is, and against what (CGST Rule 53)', () => {
  it.each(SIZES)('has its own number and date, and the bill’s (%s)', (size) => {
    const words = printed(note, size);
    expect(words).toContain('CREDIT NOTE');
    expect(words).toContain('Credit note no. ST/26-27/C7');
    expect(words).toContain('Date 25-11-2026');
    expect(words).toContain('Against bill ST/26-27/101');
    expect(words).toContain('Bill date 23-11-2026');
    // It must never pass for a bill.
    expect(words).not.toContain('Tax Invoice');
    expect(words).not.toContain('Grand total');
  });

  it('names both parties', () => {
    const words = printed(sampleCreditNote({ interState: true }));
    expect(words).toContain('Sample Store');
    expect(words).toContain('GSTIN: 27ABCDE1234F1Z5');
    expect(words).toContain('Patel Traders');
    expect(words).toContain('GSTIN: 24ABCDE1234F1Z5');
    expect(words).toContain('Place of supply: Gujarat (24)');
  });

  it('says Reprint with the date on a second copy only', () => {
    expect(printed(note)).not.toContain('Reprint');
    expect(printed(note, '80', '2026-11-26T09:00:00.000Z')).toMatch(
      /CREDIT NOTE Reprint 26-11-2026/,
    );
  });
});

describe('the goods and the money', () => {
  it.each(SIZES)('lists only what came back, with its quantity (%s)', (size) => {
    const words = printed(note, size);
    expect(words).toContain('Basmati rice');
    expect(words).toContain('1.5 kg');
    expect(words).toContain('1 piece');
    expect(words).not.toContain('Glucose biscuits');
  });

  it('shows each line with its tax on a receipt, and the tax by rate below', () => {
    const words = printed(note);
    for (const line of note.lines) expect(words).toContain(amount(line.totalPaise));
    expect(words).toContain('HSN 1006 GST 5%');
    expect(words).toContain(`Taxable value ${amount(note.taxablePaise)}`);
    expect(words).toContain('CGST 2.5%');
    expect(words).toContain('SGST 6%');
    expect(words).toContain(`Total tax ${amount(note.cgstPaise + note.sgstPaise)}`);
  });

  it('shows IGST for a buyer in another state', () => {
    for (const size of SIZES) {
      const words = printed(sampleCreditNote({ interState: true }), size);
      expect(words).toContain('IGST');
      expect(words).not.toContain('CGST');
    }
  });

  it.each(SIZES)('ends on the round-off and the refund (%s)', (size) => {
    expect(note.roundOffPaise).not.toBe(0);
    const sign = note.roundOffPaise > 0 ? '+' : '';
    expect(printed(note, size)).toContain(
      `Round off ${sign}${amount(note.roundOffPaise)} Refund ₹${amount(note.refundPaise)}`,
    );
  });

  it.each(SIZES)('says how the refund was given (%s)', (size) => {
    const words = printed(
      {
        ...note,
        refunds: [
          { mode: 'udhaar', amountPaise: 10_000, reference: null },
          { mode: 'upi', amountPaise: 2_500, reference: 'UPI-778' },
        ],
      },
      size,
    );
    expect(words).toContain('Refund given Taken off udhaar 100.00 UPI UPI-778 25.00');
  });

  it('leaves the refund rows out of a credit note worth nothing', () => {
    const words = printed({ ...note, refundPaise: 0, roundOffPaise: 0, refunds: [] });
    expect(words).toContain('Refund ₹0.00');
    expect(words).not.toContain('Refund given');
  });

  it('has the amount in words and a place to sign on A4', () => {
    const words = printed(note, 'a4');
    expect(words).toContain('Amount in words: Rupees');
    expect(words).toContain('Authorised signatory');
  });
});

describe('the reason', () => {
  it.each([
    ['changed_mind', 'Reason: Customer changed their mind'],
    ['faulty', 'Reason: Damaged or faulty'],
    ['wrong_item', 'Reason: Wrong item'],
  ] as const)('%s', (reason, words) => {
    for (const size of SIZES)
      expect(printed({ ...note, reason, note: null }, size)).toContain(words);
  });

  it('is the cashier’s own words for "other"', () => {
    const words = printed({ ...note, reason: 'other', note: 'Ordered twice' });
    expect(words).toContain('Reason: Ordered twice');
    expect(words).not.toContain('Other');
  });
});

describe('a shop without GST columns', () => {
  it.each(['composition', 'unregistered'] as const)('shows no tax (%s)', (scheme) => {
    for (const size of SIZES) {
      const words = printed(sampleCreditNote({ scheme }), size);
      expect(words).toContain('CREDIT NOTE');
      for (const tax of ['CGST', 'SGST', 'IGST', 'Taxable value', 'Tax summary']) {
        expect(words).not.toContain(tax);
      }
    }
  });

  it('shows no GSTIN or HSN when the shop is unregistered', () => {
    const words = printed(sampleCreditNote({ scheme: 'unregistered' }), 'a4');
    expect(words).not.toContain('GSTIN');
    expect(words).not.toContain('HSN');
  });
});

describe('in Hindi', () => {
  it.each(SIZES)('uses Hindi labels and names, and Latin digits (%s)', (size) => {
    const words = printed(sampleCreditNote({ language: 'hi' }), size);
    for (const label of ['क्रेडिट नोट', 'किस बिल पर', 'वापसी की रकम', 'कारण', 'बासमती चावल']) {
      expect(words).toContain(label);
    }
    expect(words).not.toContain('CREDIT NOTE');
    expect(words).not.toMatch(/[०-९]/);
  });
});

describe('on paper', () => {
  it.each(SIZES)('has no inline style and escapes what the shop typed (%s)', (size) => {
    const html = renderCreditNote(
      { ...note, reason: 'other', note: '<script>alert(1)</script>' },
      { size, reprintedAt: '2026-11-26T09:00:00.000Z' },
    );
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });

  it.each(SIZES)(
    'marks the title with a border: a thermal printer drops backgrounds (%s)',
    (size) => {
      const scope = size === 'a4' ? 'a4' : `s${size}`;
      expect(renderCreditNote(note, { size })).toContain(`class="bill credit ${scope} `);
      expect(printCss(size, String)).toMatch(
        new RegExp(String.raw`\.${scope}\.credit \.title[^{]*\{[^}]*border:2px solid #000`),
      );
      expect(printCss(size, String)).not.toMatch(/\.credit[^{]*\{[^}]*background/);
    },
  );

  it('leaves out the shop’s note for bills, which often says goods are not taken back', () => {
    for (const size of SIZES) {
      expect(
        printed({ ...note, footerNote: 'Goods once sold will not be taken back.' }, size),
      ).not.toContain('Goods once sold');
    }
  });
});

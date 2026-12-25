// The udhaar statement on paper (`03` #14).
import { statementFigures, type UdhaarStatementView } from '@business-software/shared';
import { describe, expect, it } from 'vitest';
import { sampleStatement } from './sample.js';
import { renderStatement } from './statement.js';

const printed = (doc: UdhaarStatementView) =>
  renderStatement(doc)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');

describe('renderStatement', () => {
  it('says whose it is, from which shop, and for which days', () => {
    const words = printed(sampleStatement());
    expect(words).toContain('Udhaar statement');
    expect(words).toContain('Sample Store');
    expect(words).toContain('GSTIN: 27ABCDE1234F1Z5');
    expect(words).toContain('Meena Devi');
    expect(words).toContain('Phone: 9123456780');
    expect(words).toContain('Period 01-11-2026 to 30-11-2026');
  });

  it('lists every bill, payment and return with the balance after it', () => {
    const words = printed(sampleStatement());
    expect(words).toContain('01-11-2026 Balance before 1,240.00');
    expect(words).toContain('05-11-2026 Payment, UPI 4821 1,000.00 240.00');
    expect(words).toContain('23-11-2026 Bill ST/26-27/101 466.00 706.00');
    // A credit note goes by its own number, not its bill's.
    expect(words).toContain('25-11-2026 Credit note ST/26-27/C7 224.00 482.00');
    expect(words).toContain('Total 466.00 1,324.00 382.00');
    expect(words).toContain('To pay, 30-11-2026 ₹382.00');
    // The bill before the period is only in the opening balance.
    expect(words).not.toContain('ST/26-27/88');
  });

  it('calls a balance below zero an advance, never a debt', () => {
    const doc = sampleStatement();
    const words = printed({
      ...doc,
      ...statementFigures(
        doc.lines.map((line) => ({ ...line, amountPaise: -Math.abs(line.amountPaise) })),
        doc,
      ),
    });
    expect(words).toContain('Advance with the shop, 30-11-2026 ₹1,790.00');
    expect(words).not.toContain('To pay');
    expect(words).not.toContain('-1,790');
  });

  it('says so when the period is empty, and still gives the balance', () => {
    const words = printed({ ...sampleStatement(), ...statementFigures([], sampleStatement()) });
    expect(words).toContain('No bills or payments in this period.');
    expect(words).toContain('Nothing to pay, 30-11-2026 ₹0.00');
    expect(words).not.toContain('Total');
  });

  it('prints in Hindi with Latin digits', () => {
    const words = printed(sampleStatement({ language: 'hi' }));
    expect(words).toContain('उधार का हिसाब');
    expect(words).toContain('बिल ST/26-27/101');
    expect(words).toContain('देना बाकी है, 30-11-2026 ₹382.00');
    expect(words).not.toMatch(/[०-९]/);
    expect(words).not.toMatch(/Balance|Payment|To pay/);
  });

  it('escapes what people typed', () => {
    const html = renderStatement({
      ...sampleStatement(),
      customer: { name: '<script>alert(1)</script>', phone: null },
    });
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });
});

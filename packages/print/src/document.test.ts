// The closed page the worker prints to PDF (P1.15 PR 2; ADR 0055).
import { billPaper, DOCUMENT_KINDS } from '@business-software/shared';
import { describe, expect, it } from 'vitest';
import { documentHtml, type DocumentData } from './document.js';
import { sampleBill, sampleCreditNote, sampleSalarySlip, sampleStatement } from './sample.js';

const SAMPLES: DocumentData = {
  bill: billPaper(sampleBill()),
  credit_note: sampleCreditNote(),
  udhaar_statement: sampleStatement(),
  salary_slip: sampleSalarySlip(),
};
const options = { title: 'ST/26-27/101', fontUrl: (file: string) => `data:font/woff2,${file}` };

describe('documentHtml', () => {
  it.each(DOCUMENT_KINDS)('draws a %s on A4 with its own words', (kind) => {
    const html = documentHtml(kind, SAMPLES[kind], options);
    expect(html).toMatch(/^<!doctype html><html lang="en">/);
    expect(html).toContain('@page{size:A4');
    expect(html).toContain('class="bill');
    expect(html).toContain(
      {
        bill: 'Tax Invoice',
        credit_note: 'CREDIT NOTE',
        udhaar_statement: 'Udhaar statement',
        salary_slip: 'Salary slip',
      }[kind],
    );
  });

  it('lets the page run no script and load nothing from outside itself', () => {
    const html = documentHtml('bill', SAMPLES.bill, options);
    expect(html).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"`,
    );
    expect(html).not.toContain('<script');
    for (const [, url] of html.matchAll(/url\("([^"]*)"\)/g)) expect(url).toMatch(/^data:/);
  });

  it('escapes the title', () => {
    const html = documentHtml('bill', SAMPLES.bill, { ...options, title: '</title><script>x' });
    expect(html).not.toContain('<script>');
  });

  it("escapes a shop's and a customer's text", () => {
    const bill = SAMPLES.bill;
    const evil = '"><img src=https://example.com/x onerror=alert(1)>';
    const html = documentHtml(
      'bill',
      { ...bill, footerNote: evil, seller: { ...bill.seller, businessName: evil } },
      options,
    );
    expect(html).not.toContain('<img');
  });
});

describe('billPaper', () => {
  it('is the same paper whoever opens the bill, and on whichever day', () => {
    const bill = sampleBill();
    const seen = {
      ...bill,
      customerPhone: '9876543210',
      cancelBlock: 'not_today' as const,
      creditNotes: [
        { id: 'c1', number: 'ST/26-27/C1', businessDate: '2026-11-25', refundPaise: 100 },
      ],
    };
    expect(billPaper(seen)).toEqual(billPaper(bill));
    expect(billPaper(seen)).not.toHaveProperty('customerPhone');
  });
});

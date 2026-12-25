// The accountant's Excel file (P1.17 design sections 4, 5 and 7). In English whatever the app's
// language is: these are the GST portal's own words, and the reader is the accountant.
import {
  addAmounts,
  noAmounts,
  sameAmounts,
  stateByCode,
  type GstDocumentRun,
  type GstHsnRow,
  type GstNet,
  type GstSection,
  type GstSummaryView,
  type TaxAmounts,
} from '@business-software/shared';
import { Workbook, type Column, type Row } from '../export/xlsx.js';
import type { DocumentRow, PurchaseRow } from './gst-queries.js';

export interface GstWorkbookInput {
  businessName: string;
  /** The day the file was made, in India. */
  madeOn: string;
  summary: GstSummaryView;
  documentRows: (section: 'b2b' | 'b2cl' | 'cdnr' | 'cdnur') => AsyncIterable<DocumentRow[]>;
  purchaseRows: () => AsyncIterable<PurchaseRow[]>;
}

const text = (title: string, width: number): Column => ({ title, kind: 'text', width });
const money = (title: string, width = 14): Column => ({ title, kind: 'money', width });
const date = (title: string): Column => ({ title, kind: 'date', width: 13 });
const RATE: Column = { title: 'Rate %', kind: 'rate', width: 8 };

const AMOUNT_COLUMNS = [
  money('Taxable value'),
  money('IGST'),
  money('CGST'),
  money('SGST/UTGST'),
  money('Total with GST'),
];

const amounts = (row: TaxAmounts) => [
  row.taxablePaise,
  row.igstPaise,
  row.cgstPaise,
  row.sgstPaise,
  row.totalPaise,
];

/** "27-Maharashtra", as the GST portal writes a place of supply. */
const stateName = (code: string) => `${code}-${stateByCode(code)?.name ?? ''}`;

/** "1 Dec 2026". */
const dayText = (day: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

/**
 * Passes a list on row by row and adds it up. At its end the sum must be `expected`, worked out by
 * another query, or the file isn't made: a list that lost a row must never reach an accountant.
 */
async function* checked<Item extends TaxAmounts>(
  batches: AsyncIterable<Item[]>,
  expected: TaxAmounts,
  row: (item: Item) => Row,
): AsyncGenerator<Row[]> {
  const sum = noAmounts();
  for await (const batch of batches) {
    for (const item of batch) addAmounts(sum, item);
    yield batch.map(row);
  }
  if (!sameAmounts(sum, expected)) {
    throw new Error('The GST export does not add up: a list differs from its total');
  }
}

const SECTION_LABELS: Record<GstSection, string> = {
  b2b: 'To businesses with a GSTIN (Table 4, sheet B2B)',
  b2cl: 'To consumers in other states, bills above Rs 1,00,000 (Table 5, sheet B2CL)',
  b2cs: 'To all other consumers, less their returns (Table 7, sheet B2CS)',
  nil: 'Nil rated and exempt, less returns (Table 8)',
  cdnr: 'Less: credit notes to businesses (Table 9B, sheet CDNR)',
  cdnur: 'Less: credit notes for B2CL bills (Table 9B, sheet CDNUR)',
};

interface PageRow {
  row: Row;
  heading?: boolean;
}

const line = (...row: Row): PageRow => ({ row });
const heading = (...row: string[]): PageRow => ({ row, heading: true });
const AMOUNT_TITLES = AMOUNT_COLUMNS.map((column) => column.title);

function minus(row: TaxAmounts): TaxAmounts {
  const result = noAmounts();
  addAmounts(result, row, -1);
  return result;
}

function netLines(net: GstNet, what: string): PageRow[] {
  const zero = [null, null, null, null];
  return [
    line(`${what}, less returns`, ...amounts(net)),
    line('Round-off on those documents', ...zero, net.roundOffPaise),
    line('Billed, less refunds', ...zero, net.grandTotalPaise),
    line(`Bills: ${String(net.bills)}. Credit notes: ${String(net.creditNotes)}.`),
  ];
}

function summaryRows({ businessName, madeOn, summary }: GstWorkbookInput): PageRow[] {
  const { report, purchases, gstStatus } = summary;
  const rows: PageRow[] = [
    heading('GST summary'),
    line(businessName),
    line(summary.gstin === null ? 'No GSTIN' : `GSTIN ${summary.gstin}`),
    line(`${dayText(summary.from)} to ${dayText(summary.to)}`),
    line(`Made on ${dayText(madeOn)}`),
  ];
  if (!summary.finished) {
    rows.push(heading('This period is not over yet: bills made later are missing.'));
  }
  rows.push(
    line(),
    heading('A chartered accountant should check this before anything is filed.'),
    line('It is not a GST return and not the upload file of the GST portal.'),
    line(
      'Amounts are in rupees and are the ones saved with each bill; nothing is worked out again.',
    ),
    line('A credit note counts on the day it was made, also for an older bill.'),
  );
  if (summary.filesReturn) {
    rows.push(
      line('A minus in B2CS or HSN means more came back than was sold. The portal may refuse it.'),
      line(
        'The app cannot tell nil rated from exempt, and does not check HSN codes for 4 or 6 digits.',
      ),
      line(),
      heading('Tax invoices', ...AMOUNT_TITLES),
    );
    for (const section of ['b2b', 'b2cl', 'b2cs', 'nil'] as const) {
      rows.push(line(SECTION_LABELS[section], ...amounts(report.sections[section])));
    }
    for (const section of ['cdnr', 'cdnur'] as const) {
      rows.push(line(SECTION_LABELS[section], ...amounts(minus(report.sections[section]))));
    }
    rows.push(...netLines(report.taxInvoices, 'Tax invoices'));
    rows.push(line(), heading('Nil rated and exempt (Table 8)', 'Value'));
    for (const row of report.nil) {
      const where = row.interState ? 'Other states' : 'Within the state';
      const who = row.registered ? 'to registered buyers' : 'to unregistered buyers';
      rows.push(line(`${where}, ${who}`, row.amountPaise));
    }
  }
  if (!summary.filesReturn || report.otherBills.bills + report.otherBills.creditNotes > 0) {
    rows.push(
      line(),
      heading('Bills without GST', ...AMOUNT_TITLES),
      ...netLines(report.otherBills, 'Bills of supply and plain bills'),
    );
  }
  rows.push(
    line(),
    heading('Purchases entered (sheet Purchases)', ...AMOUNT_TITLES),
    line('While a regular GST business', ...amounts(purchases.claimable)),
    line(
      'While under composition or not registered: no credit',
      ...amounts(purchases.notClaimable),
    ),
    line('Not matched with GSTR-2B. Credit that the law blocks is not taken out.'),
  );
  if (gstStatus === 'composition') {
    rows.push(line('Tax under the composition scheme is not worked out here.'));
  }
  return rows;
}

const documentRow = (row: DocumentRow): Row => [
  row.buyerGstin,
  row.buyerName,
  row.number,
  row.date,
  row.documentPaise,
  stateName(row.placeOfSupplyStateCode),
  row.rateBasisPoints,
  ...amounts(row),
];

const documentColumns = (what: string): Column[] => [
  text('Buyer GSTIN', 18),
  text('Buyer', 28),
  text(`${what} number`, 18),
  date(`${what} date`),
  money(`${what} value`),
  text('Place of supply', 24),
  RATE,
  ...AMOUNT_COLUMNS,
];

const HSN_COLUMNS: Column[] = [
  text('HSN', 10),
  text('Unit', 8),
  { title: 'Quantity', kind: 'quantity', width: 14 },
  RATE,
  ...AMOUNT_COLUMNS,
];

const hsnRow = (row: GstHsnRow): Row => [
  row.hsn,
  row.unitCode,
  row.quantityThousandths,
  row.rateBasisPoints,
  ...amounts(row),
];

const COUNT = { kind: 'count', width: 10 } as const;
const RUN_COLUMNS: Column[] = [
  text('Document', 28),
  text('From', 18),
  text('To', 18),
  { title: 'Total', ...COUNT },
  { title: 'Cancelled', ...COUNT },
  { title: 'Net issued', ...COUNT },
];

const runRow = (run: GstDocumentRun): Row => [
  run.source === 'bill' ? 'Invoices for outward supply' : 'Credit Note',
  run.from,
  run.to,
  run.total,
  run.cancelled,
  run.total - run.cancelled,
];

const PURCHASE_COLUMNS: Column[] = [
  text('Entry', 18),
  date('Entry date'),
  text('Supplier GSTIN', 18),
  text('Supplier', 28),
  text('Supplier state', 24),
  text('Bill number', 18),
  date('Bill date'),
  money('Bill value'),
  text('Branch', 18),
  text('GST credit', 22),
  RATE,
  ...AMOUNT_COLUMNS,
];

const purchaseRow = (row: PurchaseRow): Row => [
  row.cancelled ? 'Cancelled' : 'Purchase',
  row.date,
  row.supplierGstin,
  row.supplierName,
  stateName(row.supplierStateCode),
  row.billNumber,
  row.billDate,
  row.billPaise,
  row.branchName,
  row.claimable ? 'May be claimed' : 'Cannot be claimed',
  row.rateBasisPoints,
  ...amounts(row),
];

export async function gstWorkbook(input: GstWorkbookInput): Promise<Buffer> {
  const { summary } = input;
  const { report } = summary;
  const book = new Workbook();
  await book.addPage(
    'Summary',
    [{ kind: 'text', width: 78 }, ...AMOUNT_COLUMNS],
    summaryRows(input),
  );
  if (summary.filesReturn) {
    const list = (section: 'b2b' | 'b2cl') =>
      checked(input.documentRows(section), report.sections[section], documentRow);
    await book.addList('B2B', documentColumns('Invoice'), list('b2b'));
    await book.addList('B2CL', documentColumns('Invoice'), list('b2cl'));
    await book.addList(
      'B2CS',
      [text('Place of supply', 24), RATE, ...AMOUNT_COLUMNS],
      [
        report.b2cs.map((row) => [
          stateName(row.placeOfSupplyStateCode),
          row.rateBasisPoints,
          ...amounts(row),
        ]),
      ],
    );
    for (const section of ['cdnr', 'cdnur'] as const) {
      await book.addList(
        section.toUpperCase(),
        [...documentColumns('Note'), text('For invoice', 18), date('Invoice date')],
        checked(input.documentRows(section), report.sections[section], (row) => [
          ...documentRow(row),
          row.billNumber,
          row.billDate,
        ]),
      );
    }
    await book.addList('HSN B2B', HSN_COLUMNS, [report.hsnB2b.map(hsnRow)]);
    await book.addList('HSN B2C', HSN_COLUMNS, [report.hsnB2c.map(hsnRow)]);
  }
  await book.addList('Documents', RUN_COLUMNS, [summary.documents.map(runRow)]);
  const purchased = noAmounts();
  addAmounts(purchased, summary.purchases.claimable);
  addAmounts(purchased, summary.purchases.notClaimable);
  await book.addList(
    'Purchases',
    PURCHASE_COLUMNS,
    checked(input.purchaseRows(), purchased, purchaseRow),
  );
  return book.finish();
}

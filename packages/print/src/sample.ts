// A made-up bill for the Settings "test print", the worker's own check and the tests. Its numbers come from the same
// engine that prices real bills, so the printed sums add up exactly as a saved bill's do.
import {
  calculateBill,
  monthCounts,
  monthDates,
  monthPay,
  priceCreditNote,
  statementFigures,
  type BillDetailView,
  type BillLanguage,
  type BillLineInput,
  type CreditNoteView,
  type SalaryDay,
  type SalarySlipPaper,
  type StatementLine,
  type TaxScheme,
  type UdhaarStatementView,
} from '@business-software/shared';

export interface SampleOptions {
  scheme?: TaxScheme;
  /** Sold to a buyer in Gujarat (GSTIN 24...), so IGST applies. Only a regular business can. */
  interState?: boolean;
  language?: BillLanguage;
}

const GOODS = [
  {
    itemName: 'Basmati rice',
    itemHindiName: 'बासमती चावल',
    unit: 'kg',
    hsn: '1006',
    rateBasisPoints: 500,
    unitPricePaise: 11_000,
    quantityThousandths: 2_500,
    priceIncludesTax: true,
  },
  {
    itemName: 'Notebook, long ruled, 172 pages, spiral bound, blue cover',
    itemHindiName: 'नोटबुक, लंबी लाइन, 172 पन्ने',
    unit: 'piece',
    hsn: '4820',
    rateBasisPoints: 1200,
    unitPricePaise: 4_500,
    quantityThousandths: 3_000,
    priceIncludesTax: false,
  },
  {
    itemName: 'Glucose biscuits',
    itemHindiName: null,
    unit: 'pack',
    hsn: '1905',
    rateBasisPoints: 1800,
    unitPricePaise: 1_000,
    quantityThousandths: 4_000,
    priceIncludesTax: true,
  },
] as const;

/** Three goods at 5%, 12% and 18%, paid part in cash and part by UPI. */
export function sampleBill(options: SampleOptions = {}): BillDetailView {
  const { scheme = 'regular', interState = false, language = 'en' } = options;
  const buyerStateCode = interState ? '24' : null;
  const priced = calculateBill({
    scheme,
    supplierStateCode: '27',
    placeOfSupplyStateCode: buyerStateCode ?? '27',
    lines: GOODS.map((item): BillLineInput => ({
      unitPricePaise: item.unitPricePaise,
      quantityThousandths: item.quantityThousandths,
      rateBasisPoints: item.rateBasisPoints,
      priceIncludesTax: item.priceIncludesTax,
      hsn: item.hsn,
    })),
  });
  const cash = Math.floor(priced.grandTotalPaise / 2 / 100) * 100;
  return {
    id: '0190f0f0-0000-7000-8000-0000000000a1',
    number: scheme === 'regular' ? 'ST/26-27/101' : 'ST/26-27/102',
    document:
      scheme === 'regular' ? 'tax_invoice' : scheme === 'composition' ? 'bill_of_supply' : 'bill',
    businessDate: '2026-11-23',
    createdAt: '2026-11-23T08:35:00.000Z',
    cashierName: 'Counter 1',
    seller: {
      businessName: 'Sample Store',
      branchName: 'Main shop',
      address: '12 Market Road, Shivajinagar, Pune',
      pinCode: '411005',
      stateCode: '27',
      gstin: scheme === 'unregistered' ? null : '27ABCDE1234F1Z5',
      drugLicence: null,
      fssai: null,
      phone: '9876543210',
    },
    buyer: interState
      ? {
          name: 'Patel Traders',
          gstin: '24ABCDE1234F1Z5',
          legalName: 'Patel Traders Private Limited',
          address: '5 Ring Road, Surat',
          pinCode: '395002',
          stateCode: '24',
        }
      : null,
    customerPhone: null,
    tax: priced.tax,
    supplierStateCode: '27',
    placeOfSupplyStateCode: buyerStateCode ?? '27',
    lines: priced.lines.map((line, index) => {
      const item = GOODS[index];
      if (item === undefined) throw new Error('A sample line without goods');
      return {
        lineNo: index + 1,
        itemName: item.itemName,
        itemHindiName: item.itemHindiName,
        unit: item.unit,
        quantityThousandths: item.quantityThousandths,
        unitPricePaise: item.unitPricePaise,
        priceIncludesTax: item.priceIncludesTax,
        ...line,
      };
    }),
    payments: [
      { mode: 'cash', amountPaise: cash, tenderedPaise: cash + 5_000, reference: null },
      {
        mode: 'upi',
        amountPaise: priced.grandTotalPaise - cash,
        tenderedPaise: null,
        reference: null,
      },
    ],
    grossPaise: priced.grossPaise,
    subtotalPaise: priced.subtotalPaise,
    billDiscountPaise: priced.billDiscountPaise,
    taxablePaise: priced.taxablePaise,
    cgstPaise: priced.cgstPaise,
    sgstPaise: priced.sgstPaise,
    igstPaise: priced.igstPaise,
    totalPaise: priced.totalPaise,
    roundOffPaise: priced.roundOffPaise,
    grandTotalPaise: priced.grandTotalPaise,
    changePaise: 5_000,
    cancellation: null,
    cancelBlock: null,
    creditNotes: [],
    language,
    footerNote: 'Goods once sold will not be taken back.',
  };
}

/** 1.5 kg of the sample bill's rice and one notebook, back two days later and paid out in cash. */
export function sampleCreditNote(options: SampleOptions = {}): CreditNoteView {
  const bill = sampleBill(options);
  const { lines, ...amounts } = priceCreditNote(
    bill.lines.map((line) => ({ ...line, returnedThousandths: 0, stockQuantity: null })),
    new Map([
      [1, 1_500],
      [2, 1_000],
    ]),
  );
  return {
    ...amounts,
    id: '0190f0f0-0000-7000-8000-0000000000c1',
    number: 'ST/26-27/C7',
    billId: bill.id,
    billNumber: bill.number,
    billDate: bill.businessDate,
    document: bill.document,
    businessDate: '2026-11-25',
    createdAt: '2026-11-25T06:10:00.000Z',
    cashierName: bill.cashierName,
    seller: bill.seller,
    buyer: bill.buyer,
    tax: bill.tax,
    placeOfSupplyStateCode: bill.placeOfSupplyStateCode,
    reason: 'changed_mind',
    note: null,
    lines: lines.map((line) => {
      const sold = bill.lines.find(({ lineNo }) => lineNo === line.lineNo);
      if (sold === undefined) throw new Error('A returned line that was never sold');
      const { lineNo, quantityThousandths, taxablePaise } = line;
      const { cgstPaise, sgstPaise, igstPaise, totalPaise } = line;
      const { itemName, itemHindiName, unit, hsn, rateBasisPoints } = sold;
      return {
        ...{ lineNo, itemName, itemHindiName, unit, hsn, rateBasisPoints, quantityThousandths },
        ...{ taxablePaise, cgstPaise, sgstPaise, igstPaise, totalPaise },
      };
    }),
    refunds: [{ mode: 'cash', amountPaise: amounts.refundPaise, reference: null }],
    language: bill.language,
    footerNote: bill.footerNote,
  };
}

/** November of a customer who took goods on udhaar, returned some and paid twice. */
export function sampleStatement({
  language = 'en',
}: Pick<SampleOptions, 'language'> = {}): UdhaarStatementView {
  const line = (
    businessDate: string,
    kind: StatementLine['kind'],
    amountPaise: number,
    more: Partial<StatementLine> = {},
  ): StatementLine => ({
    businessDate,
    kind,
    amountPaise,
    balanceAfterPaise: 0,
    billNumber: null,
    creditNoteNumber: null,
    mode: null,
    reference: null,
    ...more,
  });
  const period = { from: '2026-11-01', to: '2026-11-30' };
  const ledger = [
    line('2026-10-12', 'bill', 124_000, { billNumber: 'ST/26-27/88' }),
    line('2026-11-05', 'payment', -100_000, { mode: 'upi', reference: '4821' }),
    line('2026-11-23', 'bill', 46_600, { billNumber: 'ST/26-27/101' }),
    line('2026-11-25', 'credit_note', -22_400, {
      billNumber: 'ST/26-27/101',
      creditNoteNumber: 'ST/26-27/C7',
    }),
    line('2026-11-28', 'payment', -10_000, { mode: 'cash' }),
  ];
  return {
    ...period,
    ...statementFigures(ledger, period),
    seller: sampleBill().seller,
    customer: { name: 'Meena Devi', phone: '9123456780' },
    language,
  };
}

/** November of a helper on Rs 12,000 a month, with something on every line of the slip. */
export function sampleSalarySlip({
  language = 'en',
}: Pick<SampleOptions, 'language'> = {}): SalarySlipPaper {
  const month = '2026-11';
  const special: Record<string, Partial<SalaryDay>> = {
    '2026-11-03': { status: 'absent' },
    '2026-11-09': { status: 'half_day' },
    '2026-11-12': { status: 'paid_leave' },
    '2026-11-13': { status: 'paid_leave' },
    '2026-11-15': { offDay: true, overtimeMinutes: 90 },
    '2026-11-20': { late: true },
  };
  const days = monthDates(month).map((date): SalaryDay => {
    const day: SalaryDay = {
      ...{ date, status: 'present', late: false, overtimeMinutes: 0, marked: true, offDay: false },
    };
    return { ...day, ...special[date] };
  });
  const adjustments = [
    { id: 'a1', kind: 'addition' as const, amountPaise: 50_000, reason: 'Diwali' },
    { id: 'a2', kind: 'fine' as const, amountPaise: 10_000, reason: 'Broke a glass jar' },
  ];
  const advancePaise = 400_000;
  const terms = {
    rate: { kind: 'monthly' as const, amountPaise: 1_200_000 },
    overtimeRatePaise: 6_000,
    paidLeavesPerMonth: 1,
    settlement: false,
  };
  const pay = monthPay({
    ...terms,
    ...{ month, days, adjustments, advancePaise },
    plan: { perMonthPaise: 200_000, capPercent: 50 },
  });
  return {
    seller: sampleBill().seller,
    personName: 'Raju Singh',
    slip: {
      ...pay,
      ...terms,
      month,
      counts: monthCounts(days),
      adjustments,
      advanceAfterPaise: advancePaise - pay.recoveryPaise,
    },
    language,
  };
}

// What a bill says, in each bill language (`02` #17). GSTIN, HSN, CGST, SGST and IGST are the
// names the law and the GST portal use, so they stay in Latin letters in every language.
import type {
  AdjustmentKind,
  BillDocument,
  BillLanguage,
  RefundMode,
  ReturnReason,
  SalaryKind,
  UdhaarEntryKind,
} from '@business-software/shared';

export interface Labels {
  documents: Record<BillDocument, string>;
  reprint: string;
  /** On a cancelled bill, over the day it was cancelled (`02` #13). */
  cancelled: string;
  /** The title of a credit note, and the names of its own number and of the bill it is against. */
  creditNote: string;
  creditNoteNo: string;
  againstBill: string;
  billDate: string;
  /** Its big total, how that money was given, and why the goods came back. */
  refund: string;
  refundGiven: string;
  refundModes: Record<RefundMode, string>;
  reason: string;
  returnReasons: Record<ReturnReason, string>;
  billNo: string;
  date: string;
  time: string;
  cashier: string;
  phone: string;
  drugLicence: string;
  fssai: string;
  billedTo: string;
  placeOfSupply: string;
  item: string;
  qty: string;
  rate: string;
  taxable: string;
  amount: string;
  inclusive: string;
  exclusive: string;
  discount: string;
  subtotal: string;
  taxableValue: string;
  totalTax: string;
  taxSummary: string;
  roundOff: string;
  grandTotal: string;
  total: string;
  paidBy: string;
  cashGiven: string;
  change: string;
  amountInWords: string;
  signatory: string;
  forBusiness: string;
  payment: Record<string, string>;
  units: Record<string, string>;
  /** A customer's udhaar statement (`03` #14). */
  statement: {
    title: string;
    period: string;
    to: string;
    customer: string;
    details: string;
    added: string;
    paid: string;
    balance: string;
    opening: string;
    totals: string;
    none: string;
    /** After a balance the shop owes the customer. */
    advance: string;
    /** The big figure's name, by which way it goes. */
    closing: { owes: string; advance: string; settled: string };
    /** Each kind of line; a bill's or credit note's number follows it. */
    kinds: Record<UdhaarEntryKind, string>;
  };
  /** A finalized month's salary slip (`05` #22, #24). Amounts and counts come in ready to print. */
  salary: {
    title: string;
    /** The title for the month someone left (`05` #4). */
    settlement: string;
    employee: string;
    month: string;
    rate: string;
    rates: Record<SalaryKind, (amount: string) => string>;
    earned: string;
    takenOff: string;
    basic: string;
    absent: string;
    offDayWork: string;
    overtime: string;
    adjustments: Record<AdjustmentKind, string>;
    recovery: string;
    payable: string;
    /** What is still to return once this month's part is off. */
    advanceLeft: string;
    days: (count: number) => string;
    ofDays: (days: number, total: number) => string;
    leaveBeyond: (count: number, quota: number) => string;
    overtimeAt: (hours: number, rate: string) => string;
    /** Overtime was marked, but this person has no overtime rate. */
    overtimeUnpaid: (hours: number) => string;
    attendance: string;
    counts: Record<
      'present' | 'halfDay' | 'absent' | 'paidLeave' | 'weeklyOff' | 'holiday' | 'late',
      string
    >;
    signature: string;
  };
}

const en: Labels = {
  documents: { tax_invoice: 'Tax Invoice', bill_of_supply: 'Bill of Supply', bill: 'Bill' },
  reprint: 'Reprint',
  cancelled: 'CANCELLED',
  creditNote: 'CREDIT NOTE',
  creditNoteNo: 'Credit note no.',
  againstBill: 'Against bill',
  billDate: 'Bill date',
  refund: 'Refund',
  refundGiven: 'Refund given',
  refundModes: {
    cash: 'Cash',
    upi: 'UPI',
    card: 'Card',
    udhaar: 'Taken off udhaar',
    advance: 'Kept as advance',
  },
  reason: 'Reason',
  returnReasons: {
    changed_mind: 'Customer changed their mind',
    faulty: 'Damaged or faulty',
    wrong_item: 'Wrong item',
    other: 'Other',
  },
  billNo: 'Bill no.',
  date: 'Date',
  time: 'Time',
  cashier: 'Cashier',
  phone: 'Phone',
  drugLicence: 'Drug licence',
  fssai: 'FSSAI',
  billedTo: 'Billed to',
  placeOfSupply: 'Place of supply',
  item: 'Item',
  qty: 'Qty',
  rate: 'Rate',
  taxable: 'Taxable value',
  amount: 'Amount',
  inclusive: 'incl. GST',
  exclusive: '+ GST',
  discount: 'Discount',
  subtotal: 'Subtotal',
  taxableValue: 'Taxable value',
  totalTax: 'Total tax',
  taxSummary: 'Tax summary',
  roundOff: 'Round off',
  grandTotal: 'Grand total',
  total: 'Total',
  paidBy: 'Paid by',
  cashGiven: 'Cash given',
  change: 'Change',
  amountInWords: 'Amount in words',
  signatory: 'Authorised signatory',
  forBusiness: 'For',
  payment: {
    cash: 'Cash',
    upi: 'UPI',
    card: 'Card',
    cheque: 'Cheque',
    udhaar: 'Udhaar',
    advance: 'From advance',
  },
  units: {
    kg: 'kg',
    g: 'g',
    litre: 'litre',
    ml: 'ml',
    piece: 'piece',
    box: 'box',
    dozen: 'dozen',
    pack: 'pack',
    bag: 'bag',
    metre: 'metre',
    foot: 'foot',
    pair: 'pair',
  },
  statement: {
    title: 'Udhaar statement',
    period: 'Period',
    to: 'to',
    customer: 'Customer',
    details: 'Details',
    added: 'Udhaar',
    paid: 'Paid',
    balance: 'Balance',
    opening: 'Balance before',
    totals: 'Total',
    none: 'No bills or payments in this period.',
    advance: 'advance',
    closing: { owes: 'To pay', advance: 'Advance with the shop', settled: 'Nothing to pay' },
    kinds: {
      opening: 'Balance from the old notebook',
      bill: 'Bill',
      advance_used: 'Advance used on bill',
      payment: 'Payment',
      payment_reversal: 'Payment taken back',
      bill_cancelled: 'Cancelled bill',
      credit_note: 'Credit note',
    },
  },
  salary: {
    title: 'Salary slip',
    settlement: 'Final settlement',
    employee: 'Employee',
    month: 'Month',
    rate: 'Salary',
    rates: { monthly: (amount) => `${amount} a month`, daily: (amount) => `${amount} a day` },
    earned: 'Earned',
    takenOff: 'Taken off',
    basic: 'Basic',
    absent: 'Less days absent',
    offDayWork: 'Work on days off',
    overtime: 'Overtime',
    adjustments: { addition: 'Bonus or extra pay', deduction: 'Deduction', fine: 'Fine' },
    recovery: 'Advance taken off',
    payable: 'To pay',
    advanceLeft: 'Advance still to return',
    days: (count) => (count === 1 ? '1 day' : `${String(count)} days`),
    ofDays: (days, total) => `${String(days)} of ${String(total)} days`,
    leaveBeyond: (count, quota) =>
      `includes ${String(count)} paid ${count === 1 ? 'leave' : 'leaves'} beyond the ${String(quota)} allowed`,
    overtimeAt: (hours, rate) =>
      `${String(hours)} ${hours === 1 ? 'hour' : 'hours'} at ${rate} an hour`,
    overtimeUnpaid: (hours) =>
      `${String(hours)} ${hours === 1 ? 'hour' : 'hours'}, no overtime rate set`,
    attendance: 'Days this month',
    counts: {
      present: 'Present',
      halfDay: 'Half days',
      absent: 'Absent',
      paidLeave: 'Paid leave',
      weeklyOff: 'Weekly offs',
      holiday: 'Shop holidays',
      late: 'Late',
    },
    signature: "Employee's signature",
  },
};

const hi: Labels = {
  documents: { tax_invoice: 'टैक्स इनवॉइस', bill_of_supply: 'बिल ऑफ सप्लाई', bill: 'बिल' },
  reprint: 'दोबारा छपा',
  cancelled: 'रद्द किया गया',
  creditNote: 'क्रेडिट नोट',
  creditNoteNo: 'क्रेडिट नोट नं.',
  againstBill: 'किस बिल पर',
  billDate: 'बिल की तारीख',
  refund: 'वापसी की रकम',
  refundGiven: 'वापसी कैसे दी',
  refundModes: {
    cash: 'नकद',
    upi: 'यूपीआई',
    card: 'कार्ड',
    udhaar: 'उधार से घटाया',
    advance: 'एडवांस में रखा',
  },
  reason: 'कारण',
  returnReasons: {
    changed_mind: 'ग्राहक ने मन बदल लिया',
    faulty: 'ख़राब या टूटा हुआ',
    wrong_item: 'ग़लत सामान',
    other: 'अन्य',
  },
  billNo: 'बिल नं.',
  date: 'तारीख',
  time: 'समय',
  cashier: 'कैशियर',
  phone: 'फ़ोन',
  drugLicence: 'ड्रग लाइसेंस',
  fssai: 'FSSAI',
  billedTo: 'ग्राहक',
  placeOfSupply: 'आपूर्ति का स्थान',
  item: 'सामान',
  qty: 'मात्रा',
  rate: 'दर',
  taxable: 'कर योग्य मूल्य',
  amount: 'रकम',
  inclusive: 'GST सहित',
  exclusive: '+ GST',
  discount: 'छूट',
  subtotal: 'उप-जोड़',
  taxableValue: 'कर योग्य मूल्य',
  totalTax: 'कुल कर',
  taxSummary: 'कर का सार',
  roundOff: 'पूर्णांक',
  grandTotal: 'कुल देय',
  total: 'कुल',
  paidBy: 'भुगतान',
  cashGiven: 'नकद मिला',
  change: 'लौटाया',
  amountInWords: 'शब्दों में रकम',
  signatory: 'अधिकृत हस्ताक्षरकर्ता',
  forBusiness: 'के लिए',
  payment: {
    cash: 'नकद',
    upi: 'यूपीआई',
    card: 'कार्ड',
    cheque: 'चेक',
    udhaar: 'उधार',
    advance: 'एडवांस से',
  },
  units: {
    kg: 'किलो',
    g: 'ग्राम',
    litre: 'लीटर',
    ml: 'मिली',
    piece: 'पीस',
    box: 'डिब्बा',
    dozen: 'दर्जन',
    pack: 'पैकेट',
    bag: 'बोरी',
    metre: 'मीटर',
    foot: 'फ़ुट',
    pair: 'जोड़ी',
  },
  statement: {
    title: 'उधार का हिसाब',
    period: 'अवधि',
    to: 'से',
    customer: 'ग्राहक',
    details: 'विवरण',
    added: 'उधार',
    paid: 'जमा',
    balance: 'बाकी',
    opening: 'पहले का बाकी',
    totals: 'कुल',
    none: 'इस अवधि में कोई बिल या भुगतान नहीं है।',
    advance: 'एडवांस',
    closing: { owes: 'देना बाकी है', advance: 'दुकान के पास एडवांस', settled: 'कुछ बाकी नहीं' },
    kinds: {
      opening: 'पुरानी कॉपी का बाकी',
      bill: 'बिल',
      advance_used: 'एडवांस से चुकाया, बिल',
      payment: 'भुगतान',
      payment_reversal: 'भुगतान वापस लिया',
      bill_cancelled: 'रद्द बिल',
      credit_note: 'क्रेडिट नोट',
    },
  },
  salary: {
    title: 'वेतन पर्ची',
    settlement: 'आख़िरी हिसाब',
    employee: 'कर्मचारी',
    month: 'महीना',
    rate: 'वेतन',
    rates: { monthly: (amount) => `${amount} प्रति माह`, daily: (amount) => `${amount} प्रति दिन` },
    earned: 'कमाई',
    takenOff: 'कटौती',
    basic: 'मूल वेतन',
    absent: 'ग़ैरहाज़िर दिनों की कटौती',
    offDayWork: 'छुट्टी के दिन काम',
    overtime: 'ओवरटाइम',
    adjustments: { addition: 'बोनस या अतिरिक्त पैसा', deduction: 'कटौती', fine: 'जुर्माना' },
    recovery: 'एडवांस की कटौती',
    payable: 'कुल देना',
    advanceLeft: 'एडवांस अभी लौटाना बाकी',
    days: (count) => `${String(count)} दिन`,
    ofDays: (days, total) => `${String(total)} में से ${String(days)} दिन`,
    leaveBeyond: (count, quota) =>
      `${String(quota)} से ऊपर की ${String(count)} सवेतन ${count === 1 ? 'छुट्टी' : 'छुट्टियाँ'} शामिल`,
    overtimeAt: (hours, rate) => `${String(hours)} ${hours === 1 ? 'घंटा' : 'घंटे'}, ${rate} प्रति घंटा`,
    overtimeUnpaid: (hours) => `${String(hours)} ${hours === 1 ? 'घंटा' : 'घंटे'}, ओवरटाइम रेट तय नहीं`,
    attendance: 'इस महीने के दिन',
    counts: {
      present: 'मौजूद',
      halfDay: 'आधे दिन',
      absent: 'अनुपस्थित',
      paidLeave: 'सवेतन छुट्टी',
      weeklyOff: 'साप्ताहिक छुट्टियाँ',
      holiday: 'दुकान की छुट्टियाँ',
      late: 'देर से',
    },
    signature: 'कर्मचारी के हस्ताक्षर',
  },
};

export const LABELS: Record<BillLanguage, Labels> = { en, hi };

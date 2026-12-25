// What a bill says, in each bill language (`02` #17). GSTIN, HSN, CGST, SGST and IGST are the
// names the law and the GST portal use, so they stay in Latin letters in every language.
import type {
  BillDocument,
  BillLanguage,
  RefundMode,
  ReturnReason,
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
};

export const LABELS: Record<BillLanguage, Labels> = { en, hi };

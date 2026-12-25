// What the buttons and keys of a saved bill do (P1.15 design section 4): print it, or open a
// WhatsApp chat about it. Both read the bill from the server, so the Bills page and the
// counter's "Bill saved" panel print exactly the same thing.
import {
  formatPaise,
  whatsAppLink,
  type BillDetailView,
  type CreditNoteView,
  type PrintSize,
  type ReceiptSize,
  type ReprintView,
} from '@business-software/shared';
import { apiRequest } from '../api/client';
import { i18n } from '../i18n';
import { printBill, printCreditNote } from './print-bill';

/**
 * `02` #31: a bill with the buyer's GSTIN prints on A4 by default, even at a receipt counter
 * (the buyer files it for their input tax credit); every other bill uses the counter's paper.
 */
export function defaultSize(
  bill: Pick<BillDetailView, 'buyer'>,
  receiptSize: ReceiptSize,
): PrintSize {
  if (bill.buyer !== null && bill.buyer.gstin !== null) return 'a4';
  return receiptSize === 80 ? '80' : '58';
}

/**
 * Prints a saved bill. `size` is a paper size, or `auto` for the bill's own default (`02` #31).
 * A reprint is logged first, and its date goes on the paper (`02` #32, #33); the first print of
 * a bill is not a reprint.
 */
export async function printSavedBill(input: PrintInput): Promise<void> {
  const bill = await apiRequest<BillDetailView>('GET', `/api/bills/${input.id}`);
  await printBill(bill, sizeFor(bill, input), await logReprint('bills', input));
}

/** The same for a credit note (P1.16), with its own reprint log. */
export async function printSavedCreditNote(input: PrintInput): Promise<void> {
  const note = await apiRequest<CreditNoteView>('GET', `/api/credit-notes/${input.id}`);
  await printCreditNote(note, sizeFor(note, input), await logReprint('credit-notes', input));
}

interface PrintInput {
  id: string;
  size: PrintSize | 'auto';
  receiptSize: ReceiptSize;
  reprint: boolean;
}

const sizeFor = (doc: Pick<BillDetailView, 'buyer'>, { size, receiptSize }: PrintInput) =>
  size === 'auto' ? defaultSize(doc, receiptSize) : size;

/** The moment to print as "Reprint", once the server has logged it; null for a first print. */
async function logReprint(
  route: 'bills' | 'credit-notes',
  { id, reprint }: PrintInput,
): Promise<string | null> {
  if (!reprint) return null;
  return (await apiRequest<ReprintView>('POST', `/api/${route}/${id}/reprints`)).reprintedAt;
}

/**
 * Opens WhatsApp with the customer's number and a short message in the bill language (`02` #27,
 * ADR 0049); the owner presses send there. Answers false when the bill has no customer phone.
 */
export async function sendOnWhatsApp(id: string): Promise<boolean> {
  const bill = await apiRequest<BillDetailView>('GET', `/api/bills/${id}`);
  if (bill.customerPhone === null) return false;
  const text = i18n.getFixedT(bill.language)('printing.whatsapp', {
    shop: bill.seller.businessName,
    number: bill.number,
    total: formatPaise(bill.grandTotalPaise),
  });
  window.open(whatsAppLink(bill.customerPhone, text), '_blank', 'noopener');
  return true;
}

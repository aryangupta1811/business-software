// Cancelling a bill (P1.16, design `docs/plans/2026-12-25-p1.16-cancel-and-returns-design.md`;
// `02` #13, #35, #36; ADR 0051). The bill itself never changes: a cancellation is its own record.
import { z } from 'zod';
import type { MoneyPaymentMode } from './billing.js';
import { text, uuid } from './fields.js';
import type { Paise } from './money.js';

/** `POST /api/bills/:id/cancel`: one key per attempt, sent again on a retry (ADR 0007 rule 7). */
export const cancelBillSchema = z.strictObject({ requestKey: uuid(), reason: text(200) });
export type CancelBillInput = z.infer<typeof cancelBillSchema>;

/** Why a bill can't be cancelled: already done, goods already returned, another day or branch. */
export type CancelBlock = 'already_cancelled' | 'has_credit_notes' | 'not_today' | 'other_branch';

export function cancelBlock(bill: {
  cancelled: boolean;
  /** A credit note already gave part of it back: the rest is returned the same way. */
  hasCreditNotes: boolean;
  billDate: string;
  today: string;
  sameBranch: boolean;
}): CancelBlock | null {
  if (bill.cancelled) return 'already_cancelled';
  if (!bill.sameBranch) return 'other_branch';
  if (bill.hasCreditNotes) return 'has_credit_notes';
  return bill.billDate === bill.today ? null : 'not_today';
}

/** What a cancellation did, for the screen, the reprint and the route's answer. */
export interface BillCancellationView {
  businessDate: string;
  /** ISO 8601. */
  cancelledAt: string;
  /** The name or username of the login; null if it has neither (never an email). */
  cancelledBy: string | null;
  reason: string;
  /** The money to give back, one row per mode the bill was paid in; change isn't counted. */
  handBack: { mode: MoneyPaymentMode; amountPaise: Paise }[];
  /** Taken off the customer's udhaar, and given back to their advance; 0 when the bill had none. */
  udhaarPaise: Paise;
  advancePaise: Paise;
}

// The only way rows get into the entry log (ADRs 0007, 0028). It takes a transaction, never the
// database, so a log row commits or rolls back with the action it describes.
import { sql } from 'drizzle-orm';
import type { Transaction } from './tenancy.js';

/** Every action the log knows. Each module adds its own names. */
export const ENTRY_ACTIONS = {
  'business.created': { reasonRequired: false }, // Module 00 #7, at signup
  'business.updated': { reasonRequired: false }, // Module 00 #10, settings
  'settings.alerts_changed': { reasonRequired: false }, // Module 07 #3, the app switches
  'stock.adjusted': { reasonRequired: true }, // Module 01 #11
  'stock.opening_set': { reasonRequired: false }, // Module 01 #9, P1.8
  'bill.created': { reasonRequired: false }, // Module 02 #12, #14: with its discounts (P1.14)
  // Logins (sitting 2, 06 L2; Module 00 #20). Failed logins stay with the rate limit.
  'user.logged_in': { reasonRequired: false },
  'user.logged_out': { reasonRequired: false }, // after.cause: logout, idle, replaced
  'session.locked': { reasonRequired: false }, // Module 00 #21, #38
  'session.unlocked': { reasonRequired: false },
  'device.registered': { reasonRequired: false }, // Module 00 #28, #37
  // P1.4 PR 2: account recovery and remembered computers (Module 00 #30-32, #44, #46).
  'user.email_confirmed': { reasonRequired: false },
  'user.password_changed': { reasonRequired: false },
  'user.password_reset': { reasonRequired: false }, // after.via: email, recovery_key, owner
  'recovery_key.replaced': { reasonRequired: false },
  'device.renamed': { reasonRequired: false },
  'device.revoked': { reasonRequired: false },
  // P1.7 (Module 01 #1-3, #8, #16): items, their barcodes, categories and own units.
  'item.created': { reasonRequired: false },
  'item.updated': { reasonRequired: false },
  'item.archived': { reasonRequired: false },
  'item.restored': { reasonRequired: false },
  'item.barcode_added': { reasonRequired: false },
  'item.barcode_removed': { reasonRequired: false },
  'category.created': { reasonRequired: false },
  'category.updated': { reasonRequired: false },
  'category.archived': { reasonRequired: false },
  'category.restored': { reasonRequired: false },
  'unit.created': { reasonRequired: false },
  'unit.updated': { reasonRequired: false },
  'unit.archived': { reasonRequired: false },
  'unit.restored': { reasonRequired: false },
  // P1.13 (`02` #2, #7): customers at the billing counter.
  'customer.created': { reasonRequired: false },
  'customer.updated': { reasonRequired: false },
  // P1.13 (`02` #8, #12; questions 5 and 7): an owner's OK, and a bill thrown away unsaved.
  'discount.approved': { reasonRequired: false },
  'bill.draft_discarded': { reasonRequired: false },
  // P1.5 (`00` #17, #33–#35, #44; `06` #3): staff logins and their permissions.
  'staff.created': { reasonRequired: false },
  'staff.updated': { reasonRequired: false },
  'staff.permissions_changed': { reasonRequired: false },
  'staff.deactivated': { reasonRequired: false }, // an optional reason
  'staff.reactivated': { reasonRequired: false },
  // P1.6 (`00` #35, #54–#60): branches, which branch a computer is in, a login's extra branches.
  'branch.created': { reasonRequired: false },
  'branch.updated': { reasonRequired: false }, // changed fields only
  'branch.archived': { reasonRequired: false },
  'branch.restored': { reasonRequired: false },
  'device.moved': { reasonRequired: false }, // before and after: the branch
  'staff.branches_changed': { reasonRequired: false }, // before and after: the extra branches
  // P2.3 (`05` #3, #6-#8, #27, #31; `00` #19): attendance, salary rates, holidays, a record's login.
  'attendance.marked': { reasonRequired: false }, // today's day, saved from the register
  'attendance.changed': { reasonRequired: true }, // a day before today (`05` #8)
  'staff.salary_set': { reasonRequired: false }, // after: the new rate
  'staff.login_added': { reasonRequired: false }, // a record without a login was given one
  'holiday.added': { reasonRequired: false },
  'holiday.removed': { reasonRequired: false },
  // P1.15 (`02` #29, #32, #33): the bill language and footer, a computer's printer, a reprint.
  'settings.printing_changed': { reasonRequired: false },
  'device.printing_changed': { reasonRequired: false },
  'bill.reprinted': { reasonRequired: false },
  // P1.16 (`02` #13; ADR 0051): the bill stays, this says who cancelled it and why.
  'bill.cancelled': { reasonRequired: true },
  // P1.16 PR 2 (`02` #15, #42): goods that came back; the reason is one of `RETURN_REASONS`.
  'credit_note.created': { reasonRequired: true },
  'credit_note.reprinted': { reasonRequired: false },
  // P2.1 (`04` #1, #3, #11): suppliers, their bills, and a bill entered by mistake.
  'supplier.created': { reasonRequired: false },
  'supplier.updated': { reasonRequired: false },
  'supplier.archived': { reasonRequired: false },
  'supplier.restored': { reasonRequired: false },
  'purchase.created': { reasonRequired: false },
  'purchase.cancelled': { reasonRequired: true },
  // P1.17 (`02` #18): the accountant's file was downloaded; after: the period and the GSTIN.
  'gst.exported': { reasonRequired: false },
  // P2.4 (`05` #4, #16, #19-#23, #27; ADR 0054): a month's pay, advances and payments.
  'salary.adjustment_added': { reasonRequired: true }, // a bonus, deduction or fine
  'salary.adjustment_removed': { reasonRequired: false },
  'salary.month_finalized': { reasonRequired: false },
  'salary.paid': { reasonRequired: false },
  'salary.advance_given': { reasonRequired: false },
  'salary.advance_repaid': { reasonRequired: false },
  'salary.advance_written_off': { reasonRequired: true },
  'salary.recovery_changed': { reasonRequired: false },
  'salary.entry_reversed': { reasonRequired: true },
  // P1.18 (`03` #9, #11, #20, #21): the owner's OK past a credit limit, payments, the old notebook.
  'credit_limit.approved': { reasonRequired: false },
  'udhaar.payment_recorded': { reasonRequired: false },
  'udhaar.payment_reversed': { reasonRequired: true },
  'udhaar.opening_set': { reasonRequired: true },
  // P1.19 (`03` #15, ADR 0049): the owner opened WhatsApp with a reminder. Prepared, not delivered.
  'udhaar.reminder_prepared': { reasonRequired: false },
  // P1.15 PR 2 (`02` #30, `03` #14; ADR 0055): somebody asked for the PDF to keep or send.
  'bill.pdf_requested': { reasonRequired: false },
  'credit_note.pdf_requested': { reasonRequired: false },
  'udhaar.statement_requested': { reasonRequired: false }, // after: the period
  'salary.slip_requested': { reasonRequired: false }, // P2.5 (`05` #24); after: the month
  // P3.3 (`09` #18): a lookup said no. after: which lookups, never the question (chats are private).
  'assistant.refused': { reasonRequired: false },
} as const satisfies Record<string, { reasonRequired: boolean }>;

export type EntryAction = keyof typeof ENTRY_ACTIONS;

export interface EntryInput {
  /** The logged-in person; `null` only for the system (e.g. the worker). */
  actorId: string | null;
  action: EntryAction;
  entityType: string;
  entityId: string;
  branchId?: string;
  reason?: string;
  /** Plain JSON; money as integer paise (ADR 0008). */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export async function recordEntry(tx: Transaction, entry: EntryInput): Promise<void> {
  // Untyped code could pass undefined, which Drizzle would store as NULL: "the system".
  if ((entry.actorId as string | null | undefined) === undefined) {
    throw new Error('recordEntry needs actorId (null for the system)');
  }
  // Untyped callers can pass a name the list doesn't have: stored, it would stay for good and
  // skip the reason rule. Object.hasOwn, so 'toString' and friends aren't actions.
  if (!Object.hasOwn(ENTRY_ACTIONS, entry.action)) {
    throw new Error(`Unknown entry action "${entry.action}"`);
  }
  const trimmed = entry.reason?.trim();
  const reason = trimmed === undefined || trimmed === '' ? null : trimmed;
  if (reason === null && ENTRY_ACTIONS[entry.action].reasonRequired) {
    throw new Error(`Entry action "${entry.action}" needs a reason`);
  }
  // Fails here, before the insert, on anything JSON can't hold (a BigInt, a cycle).
  const before = entry.before === undefined ? null : JSON.stringify(entry.before);
  const after = entry.after === undefined ? null : JSON.stringify(entry.after);
  // D4 (ADR 0028 note): app_runtime may not name id, business_id or created_at, so their
  // defaults always apply. Drizzle's insert names every column (sending `default` for the ones
  // left out), which PostgreSQL refuses here, so the column list is written out.
  await tx.execute(sql`
    insert into entry_log
      (branch_id, actor_id, action, entity_type, entity_id, reason, before, after)
    values (${entry.branchId ?? null}, ${entry.actorId}, ${entry.action}, ${entry.entityType},
            ${entry.entityId}, ${reason}, ${before}::jsonb, ${after}::jsonb)`);
}

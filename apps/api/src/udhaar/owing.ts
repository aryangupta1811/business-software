// Who owes the shop, with their ledgers: what is unpaid and since when is worked out from these
// by `unpaidEntries` (ADR 0050).
import {
  asc,
  customers,
  eq,
  gt,
  inArray,
  udhaarAccounts,
  udhaarEntries,
  type Transaction,
} from '@business-software/db';
import type { LedgerEntry, UdhaarEntryKind } from '@business-software/shared';

export type EntryRow = typeof udhaarEntries.$inferSelect;

/** A stored entry as `unpaidEntries` reads it, keeping the row for the answer. */
export const asLedgerEntry = (row: EntryRow): LedgerEntry & EntryRow => ({
  ...row,
  kind: row.kind as UdhaarEntryKind,
});

export interface OwingLedger {
  id: string;
  name: string;
  phone: string | null;
  balancePaise: number;
  /** Every entry of theirs, oldest first. */
  entries: EntryRow[];
}

/** Every customer with a balance above 0. */
export async function owingLedgers(tx: Transaction): Promise<OwingLedger[]> {
  const owing = await tx
    .select({
      id: customers.id,
      name: customers.name,
      phone: customers.phone,
      balancePaise: udhaarAccounts.balancePaise,
    })
    .from(udhaarAccounts)
    .innerJoin(customers, eq(customers.id, udhaarAccounts.customerId))
    .where(gt(udhaarAccounts.balancePaise, 0));
  if (owing.length === 0) return [];
  const ids = owing.map((row) => row.id);
  const rows = await tx
    .select()
    .from(udhaarEntries)
    .where(inArray(udhaarEntries.customerId, ids))
    .orderBy(asc(udhaarEntries.id));
  const byCustomer = new Map<string, EntryRow[]>(ids.map((id) => [id, []]));
  for (const row of rows) byCustomer.get(row.customerId)?.push(row);
  return owing.map((row) => ({ ...row, entries: byCustomer.get(row.id) ?? [] }));
}

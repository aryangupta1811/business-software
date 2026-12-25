// Correcting a saved bill (P1.16; ADR 0051): the lock every correction takes first.
import { sql } from 'drizzle-orm';
import type { Transaction } from './tenancy.js';

/**
 * Makes everyone else who corrects this bill wait until the transaction ends, so two counters
 * can't undo the same bill twice. The app's role may not lock the bill's row: PostgreSQL asks
 * for the UPDATE right even for `FOR UPDATE`, and ADR 0047 took it away. So this is an advisory
 * lock on the bill's id, which protects only code that calls it. Take it before anything else
 * (ADR 0051's order), and read what was already done to the bill after it, not before.
 */
export async function lockBill(tx: Transaction, billId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${billId}::uuid::text, 0))`);
}

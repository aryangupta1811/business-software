// The month's AI money (P3.5; `09` #19, #20; ADR 0056): set aside before a call to Claude, put
// right after it. The totals live in schema auth, behind one database function.
import { sql } from 'drizzle-orm';
import { APP_CAP_MICRO_USD, BUSINESS_CAP_MICRO_USD } from '@business-software/shared';
import type { Transaction } from './tenancy.js';

export interface AssistantSpend {
  /** What this business used this month; all demo shops count as one. */
  used: number;
  /** What it may still spend: the smaller of its own rest and the whole app's. */
  left: number;
}

async function spend(
  tx: Transaction,
  month: string,
  amount: number,
  capped: boolean,
): Promise<AssistantSpend & { allowed: boolean }> {
  const { rows } = await tx.execute<{ allowed: boolean; used: string; left_over: string }>(
    sql`select * from app_assistant_spend(${month}::date, ${amount}::bigint,
          ${capped ? BUSINESS_CAP_MICRO_USD : null}::bigint,
          ${capped ? APP_CAP_MICRO_USD : null}::bigint)`,
  );
  const [row] = rows;
  if (row === undefined) throw new Error('app_assistant_spend answered nothing');
  return { allowed: row.allowed, used: Number(row.used), left: Number(row.left_over) };
}

/** `month` is its first day, `2026-12-01`, in Indian time. */
export async function readAssistantSpend(tx: Transaction, month: string): Promise<AssistantSpend> {
  const { used, left } = await spend(tx, month, 0, true);
  return { used, left };
}

/** Sets `amount` aside if both caps allow it, and says whether they did. */
export async function reserveAssistantSpend(
  tx: Transaction,
  month: string,
  amount: number,
): Promise<boolean> {
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('Reserve a whole, positive amount');
  return (await spend(tx, month, amount, true)).allowed;
}

/** Changes `reserved` into what the call really cost. Never refused: the money is spent. */
export async function settleAssistantSpend(
  tx: Transaction,
  month: string,
  reserved: number,
  cost: number,
): Promise<void> {
  if (cost !== reserved) await spend(tx, month, cost - reserved, false);
}

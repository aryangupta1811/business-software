import { ConflictException } from '@nestjs/common';
import { withBusiness, type Database, type Transaction } from '@business-software/db';
import type { Caller } from '../http/session.js';

/** Unique indexes whose refusal is the visitor's to fix, and the code the screen translates. */
const CONFLICTS: Record<string, string> = {
  items_live_name_unique: 'name_taken',
  items_live_code_unique: 'code_taken',
  item_barcodes_live_code_unique: 'barcode_taken',
  item_units_live_unit_unique: 'duplicate_pack',
  categories_live_name_unique: 'name_taken',
  units_live_name_unique: 'name_taken',
  // Branch codes: unique per business, archived branches keep theirs (P1.6).
  branches_business_id_code_unique: 'code_taken',
  customers_live_phone_unique: 'phone_taken',
  customers_live_gstin_unique: 'gstin_taken',
  suppliers_live_gstin_unique: 'gstin_taken',
  // Staff usernames: stored lower case, deactivated logins keep theirs (Module 00 #34, #43).
  users_business_id_username_unique: 'username_taken',
  // Shop holidays: one live holiday per branch (or for every branch) per date (P2.3).
  shop_holidays_live_all_unique: 'holiday_exists',
  shop_holidays_live_branch_unique: 'holiday_exists',
  // A safety net: the branch and prefix guards keep two branches off one label in a year, so
  // this answers 409 rather than 500 if a number is still taken (invoice-labels.ts).
  bills_number_unique: 'invoice_number_taken',
  credit_notes_number_unique: 'invoice_number_taken',
};

/** The unique index a database error broke, if that is what it was. */
export function brokenUniqueKey(error: unknown): string | undefined {
  // Drizzle wraps driver errors; PostgreSQL's code and constraint are on `cause`.
  const cause =
    error instanceof Error ? (error.cause as Record<string, unknown> | undefined) : undefined;
  return cause?.code === '23505' && typeof cause.constraint === 'string'
    ? cause.constraint
    : undefined;
}

/**
 * Runs `work` and turns a unique-index refusal from the list above into `409 { code }`. Any
 * other database error stays an error (a 500): it means a bug, not a choice to make again.
 */
export async function answerConflicts<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const constraint = brokenUniqueKey(error);
    if (constraint !== undefined && Object.hasOwn(CONFLICTS, constraint)) {
      throw new ConflictException({ code: CONFLICTS[constraint] });
    }
    throw error;
  }
}

/** `work` in one transaction as the caller's business, with unique-index refusals as 409s. */
export function inBusiness<T>(
  database: Database,
  caller: Caller,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return answerConflicts(withBusiness(database.db, caller.businessId, work));
}

/** The keys whose values differ, as `before` and `after` objects (compared as JSON). */
export function changes(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const keys = Object.keys(after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  if (keys.length === 0) return null;
  return {
    before: Object.fromEntries(keys.map((key) => [key, before[key]])),
    after: Object.fromEntries(keys.map((key) => [key, after[key]])),
  };
}

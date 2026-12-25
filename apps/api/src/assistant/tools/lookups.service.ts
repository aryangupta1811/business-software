// The assistant's lookups (P3.2; design section 2; ADRs 0015, 0056): what the model is told it can
// ask, and the one place its questions come in. Whatever it sends, it gets an answer or a text to
// correct itself with; only a real fault throws.
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@business-software/db';
import { z } from 'zod';
import { AttendanceService } from '../../attendance/attendance.service.js';
import { DATABASE } from '../../database.module.js';
import type { Caller } from '../../http/session.js';
import { SalaryService } from '../../salary/salary.service.js';
import { StockService } from '../../stock/stock.service.js';
import { activityLookup } from './activity.js';
import { attendanceLookup } from './attendance.js';
import { customersLookup } from './customers.js';
import { festivalDatesLookup } from './festival-dates.js';
import type { Lookup, LookupAnswer } from './lookup.js';
import { profitLookup } from './profit.js';
import { purchasesLookup } from './purchases.js';
import { salariesLookup } from './salaries.js';
import { salesLookup } from './sales.js';
import { stockLookup } from './stock.js';
import { topItemsLookup } from './top-items.js';
import { udhaarLookup } from './udhaar.js';

export interface LookupDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

@Injectable()
export class LookupsService {
  /** In the order of `ASSISTANT_TOOLS`, always: the model's cache depends on it. */
  private readonly lookups: readonly Lookup[];
  private readonly described: readonly LookupDefinition[];

  constructor(
    @Inject(DATABASE) database: Database,
    @Inject(AttendanceService) attendance: AttendanceService,
    @Inject(SalaryService) salaries: SalaryService,
    @Inject(StockService) stock: StockService,
  ) {
    this.lookups = [
      salesLookup(database),
      topItemsLookup(database),
      profitLookup(database),
      customersLookup(database),
      udhaarLookup(database),
      attendanceLookup(database, attendance),
      salariesLookup(database, salaries),
      stockLookup(database, stock),
      purchasesLookup(database),
      activityLookup(database),
      festivalDatesLookup(),
    ];
    this.described = this.lookups.map(describe);
  }

  /** The same list for everyone: what a person may not see is refused when it is asked for. */
  definitions(): LookupDefinition[] {
    return [...this.described];
  }

  async run(
    caller: Caller,
    name: string,
    input: unknown,
    now: Date,
  ): Promise<{ answer: LookupAnswer } | { invalid: string }> {
    const lookup = this.lookups.find((candidate) => candidate.name === name);
    if (lookup === undefined) {
      const names = this.lookups.map((candidate) => candidate.name).join(', ');
      return { invalid: `There is no lookup with this name. Use one of: ${names}.` };
    }
    const parsed = lookup.input.safeParse(input);
    if (!parsed.success) return { invalid: `Wrong input. ${z.prettifyError(parsed.error)}` };
    return { answer: withoutPhones(await lookup.run(caller, parsed.data, now)) };
  }
}

function describe({ name, description, input }: Lookup): LookupDefinition {
  const schema = z.toJSONSchema(input, { io: 'input' });
  delete schema.$schema;
  return { name, description, input_schema: { ...schema } };
}

/**
 * An Indian mobile number as people write it: 9876543210, 98765 43210, 987-654-3210, with or
 * without +91. Not any ten digits: a supplier's bill number (8-2026-12345) has to stay readable.
 */
const PHONE =
  /(?<![\d,.])(?:(?:\+?91|0)[\s-]?)?[6-9](?:\d{9}|\d{4}[\s-]\d{5}|\d{2}[\s-]\d{3}[\s-]\d{4}|\d{3}[\s-]\d{3}[\s-]\d{3})(?!\d)/g;

/**
 * No lookup reads a phone number, but people type them into names and notes, and they must not
 * reach the model (design section 2).
 */
function withoutPhones<T>(value: T): T {
  if (typeof value === 'string') return value.replace(PHONE, '(number hidden)') as T;
  if (Array.isArray(value)) return value.map(withoutPhones) as T;
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value).map(([key, own]) => [key, withoutPhones(own as unknown)]);
    return Object.fromEntries(fields) as T;
  }
  return value;
}

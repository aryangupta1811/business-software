// What the lookups share (design section 2): the read-only transaction, whose branch it is, names
// matched by us and not by the model, periods, and amounts written out so that the model copies
// numbers and never works one out (`09` #12).
import {
  branches,
  categories,
  customers,
  eq,
  items,
  sql,
  suppliers,
  users,
  withBusinessSnapshot,
  type Database,
  type Transaction,
} from '@business-software/db';
import {
  basisPointsToPercent,
  businessDate,
  changeBasisPoints,
  daysBetween,
  formatPaise,
  isCalendarDate,
  MAX_CUSTOM_DAYS,
  sameTimeYesterday,
  type LookupScope,
  type Permission,
} from '@business-software/shared';
import { z } from 'zod';
import type { Span } from '../../dashboard/figures.js';
import type { Caller } from '../../http/session.js';
import type { LookupAnswer, LookupData } from './lookup.js';

/** `09` #10: never says why. */
export const REFUSED: LookupAnswer = { refused: true };

/**
 * Only `data` reaches the model, so what was really looked at goes in there too: the days counted
 * (not the ones to come), the branch, the full name that was found.
 */
export function say(scope: LookupScope, data: LookupData): LookupAnswer {
  const covers = { ...scope };
  delete covers.by;
  delete covers.days;
  const named = Object.keys(covers).length > 0;
  return { refused: false, scope, data: { ...(named && { covers }), ...data } };
}

export function may(caller: Caller, ...permissions: Permission[]): boolean {
  return permissions.every((permission) => caller.permissions.includes(permission));
}

/** One snapshot of the caller's business that can't write (`09` #9). */
export function inReadOnly<T>(
  database: Database,
  caller: Caller,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return withBusinessSnapshot(database.db, caller.businessId, work);
}

// ---- Amounts, ready to read ----

export const money = formatPaise;

/** 12500 of a kg is "12.5 kg". */
export const amountOf = (thousandths: number, unit: string) =>
  `${String(thousandths / 1000)} ${unit}`;

/** 2530 basis points is "25.3%". */
export function percent(basisPoints: number): string {
  return `${basisPoints < 0 ? '-' : ''}${basisPointsToPercent(Math.abs(basisPoints))}%`;
}

/** How far `current` is up or down on `previous`: "+25%". */
export function change(current: number, previous: number): string {
  const basisPoints = changeBasisPoints(current, previous);
  if (basisPoints === null) return 'no earlier figure to compare with';
  return `${basisPoints > 0 ? '+' : ''}${percent(basisPoints)}`;
}

/** `part` of `whole` in basis points; `whole` is above 0. */
export const share = (part: number, whole: number) => Math.round((part * 10_000) / whole);

export const average = (total: number, count: number) =>
  count === 0 ? 0 : Math.round(total / count);

export const sumOf = <T>(rows: readonly T[], amount: (row: T) => number) =>
  rows.reduce((sum, row) => sum + amount(row), 0);

/** The design's limit; the rest is counted, not hidden. */
export const MAX_ROWS = 20;

export function top<T, Row>(all: readonly T[], write: (row: T) => Row) {
  const more = all.length - MAX_ROWS;
  return {
    rows: all.slice(0, MAX_ROWS).map(write),
    // Said out loud, so "not in the top 20" isn't taken for an invented number.
    ...(more > 0 && { rowsShown: MAX_ROWS, moreRows: more }),
  };
}

/** Notes are for what the answer has to mention; left out when there is nothing to say. */
export const withNotes = (notes: readonly string[]) => (notes.length === 0 ? {} : { notes });

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const IST_OFFSET_MS = 330 * 60_000;

/** The time in India, "18:05". */
export const istTime = (instant: Date) =>
  new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);

// ---- Periods ----

const day = (which: string) =>
  z
    .string()
    .refine(isCalendarDate, { error: 'Write a real date as YYYY-MM-DD' })
    .describe(`${which} day, YYYY-MM-DD, included`);

export interface Dates {
  from: string;
  to: string;
}

export const periodInput = (description: string) =>
  z
    .strictObject({ from: day('First'), to: day('Last') })
    .refine(({ from, to }) => from <= to && daysBetween(from, to) < MAX_CUSTOM_DAYS, {
      error: `"to" can't be before "from", and a period is at most ${String(MAX_CUSTOM_DAYS)} days`,
    })
    .describe(description);

/** The days of a period up to today: a day to come must not count in an average. */
export function untilToday(dates: Dates, today: string): Dates | null {
  if (dates.from > today) return null;
  return { from: dates.from, to: dates.to > today ? today : dates.to };
}

export const NOT_STARTED = { notes: ['This period has not started yet.'] };

export interface Periods {
  current: Span;
  previous: Span | null;
  scope: LookupScope;
  notes: string[];
}

/** What to add up and what to compare it with; null when the period is still to come. */
export function periodsOf(asked: Dates, compare: Dates | undefined, now: Date): Periods | null {
  const today = businessDate(now);
  const current = untilToday(asked, today);
  if (current === null) return null;
  const notes: string[] = [];
  if (compare === undefined) return { current, previous: null, scope: { ...current }, notes };
  const earlier = untilToday(compare, today);
  if (earlier === null) {
    notes.push('The period to compare with has not started yet.');
    return { current, previous: null, scope: { ...current }, notes };
  }
  const scope = { ...current, compareFrom: earlier.from, compareTo: earlier.to };
  const cut = sameTimeYesterday(now);
  const yesterday = businessDate(cut);
  if (current.from === today && earlier.from === yesterday && earlier.to === yesterday) {
    // The dashboard's own rule (08 #2), so the assistant says the same "up by".
    notes.push(`Yesterday is counted up to the same time as now, ${istTime(now)}.`);
    return { current, previous: { ...earlier, until: cut }, scope, notes };
  }
  if (current.to === today) notes.push('Today is not over yet.');
  const [length, earlierLength] = [lengthOf(current), lengthOf(earlier)];
  if (length !== earlierLength) {
    notes.push(
      `The periods are not equally long: ${String(length)} and ${String(earlierLength)} days.`,
    );
  }
  return { current, previous: earlier, scope, notes };
}

/** Before any bill: the start of a period that takes in all of them. */
export const EVER = '0001-01-01';

export const lengthOf = ({ from, to }: Dates) => daysBetween(from, to) + 1;

// ---- Names (`09` #13) ----

export const nameInput = (description: string) =>
  z.string().trim().min(1).max(100).describe(description);

export interface Named {
  name: string;
  hindiName?: string | null;
  archived?: boolean;
}

/** What was looked for, or the answer that says why there isn't one. */
export type Picked<T> = { one: T } | { answer: LookupAnswer };

const MAX_AMBIGUOUS = 10;

const plain = (text: string) => text.normalize('NFKC').toLowerCase();
const squeezed = (text: string) => plain(text).replace(/\s+/g, '');

/** Exact matches if there are any, else names that hold every word asked; live ones first. */
export function matching<T extends Named>(candidates: readonly T[], asked: string): T[] {
  const whole = squeezed(asked);
  const words = plain(asked).split(/\s+/).filter(Boolean);
  const names = ({ name, hindiName }: T) => [name, ...(hindiName == null ? [] : [hindiName])];
  const exact = candidates.filter((row) => names(row).some((name) => squeezed(name) === whole));
  const found =
    exact.length > 0
      ? exact
      : candidates.filter((row) =>
          names(row).some(
            (name) =>
              squeezed(name).includes(whole) || words.every((word) => plain(name).includes(word)),
          ),
        );
  const live = found.filter((row) => row.archived !== true);
  return live.length > 0 ? live : found;
}

export function pick<T extends Named>(candidates: readonly T[], asked: string): Picked<T> {
  const found = matching(candidates, asked);
  const [one] = found;
  if (one === undefined) return { answer: say({}, { notFound: asked }) };
  if (found.length === 1) return { one };
  const names = found.map((row) => row.name).sort((a, b) => a.localeCompare(b));
  const more = names.length - MAX_AMBIGUOUS;
  return {
    answer: say(
      {},
      { ambiguous: names.slice(0, MAX_AMBIGUOUS), ...(more > 0 && { moreNames: more }) },
    ),
  };
}

export const branchInput = nameInput(
  'Name of one branch. Leave out for all branches together (a staff login always gets its own).',
);

export interface Place {
  /** One branch's id, or `all`. */
  id: string;
  /** Null for all branches. */
  name: string | null;
}

/** The owner: all branches, or one by name. Staff: the branch they are logged in at (ADR 0045). */
export async function pickBranch(
  tx: Transaction,
  caller: Caller,
  asked: string | undefined,
): Promise<Picked<Place>> {
  const rows = await tx
    .select({
      id: branches.id,
      name: branches.name,
      archived: sql<boolean>`${branches.archivedAt} is not null`,
    })
    .from(branches);
  if (caller.role !== 'owner') {
    const own = rows.find((row) => row.id === caller.branchId);
    if (own === undefined) throw new Error("The caller's branch is missing");
    const elsewhere = asked !== undefined && !matching(rows, asked).includes(own);
    return elsewhere ? { answer: REFUSED } : { one: { id: own.id, name: own.name } };
  }
  return asked === undefined ? { one: { id: 'all', name: null } } : pick(rows, asked);
}

/** For the scope: nothing when it is every branch. */
export const at = ({ name }: Place) => (name === null ? {} : { branch: name });

export const readItems = (tx: Transaction) =>
  tx
    .select({
      id: items.id,
      name: items.name,
      hindiName: items.hindiName,
      kind: items.kind,
      unit: items.stockUnit,
      categoryId: items.categoryId,
      archived: sql<boolean>`${items.archivedAt} is not null`,
    })
    .from(items);

export type ItemName = Awaited<ReturnType<typeof readItems>>[number];

/** An item's names as the answer shows them. */
export const itemNames = (item: Pick<ItemName, 'name' | 'hindiName'>) => ({
  item: item.name,
  ...(item.hindiName !== null && { hindiName: item.hindiName }),
});

export const readCategories = (tx: Transaction) =>
  tx
    .select({
      id: categories.id,
      name: categories.name,
      archived: sql<boolean>`${categories.archivedAt} is not null`,
    })
    .from(categories);

export const readCustomers = (tx: Transaction) =>
  tx
    .select({
      id: customers.id,
      name: customers.name,
      archived: sql<boolean>`${customers.archivedAt} is not null`,
    })
    .from(customers);

export const readSuppliers = (tx: Transaction) =>
  tx
    .select({
      id: suppliers.id,
      name: suppliers.name,
      archived: sql<boolean>`${suppliers.archivedAt} is not null`,
    })
    .from(suppliers);

/** The name a person goes by: the owner may not have set one. */
export const personName = sql<string>`coalesce(${users.name}, ${users.username}, 'Owner')`;

/** Everybody's name by id. */
export async function readPeople(tx: Transaction): Promise<Map<string, string>> {
  const rows = await tx.select({ id: users.id, name: personName }).from(users);
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** How the model writes the person asking. */
export const isMe = (asked: string) => asked.toLowerCase() === 'me';

export const OWNER_IS_NOT_STAFF = say(
  {},
  { notes: ['The owner has no attendance or salary here: only staff do.'] },
);

/**
 * The person asking, if `asked` means them and they are staff. With the switch to see others a
 * name can mean somebody else too, so then only "me" is them for sure.
 */
export function readSelf(
  database: Database,
  caller: Caller,
  asked: string,
  seesOthers: boolean,
): Promise<{ id: string; name: string } | null> {
  if (caller.role === 'owner' || (seesOthers && !isMe(asked))) return Promise.resolve(null);
  return inReadOnly(database, caller, async (tx) => {
    const [own] = await tx
      .select({ id: users.id, name: personName })
      .from(users)
      .where(eq(users.id, caller.userId));
    if (own === undefined) throw new Error("The caller's own record is missing");
    return isMe(asked) || matching([own], asked).length > 0 ? own : null;
  });
}

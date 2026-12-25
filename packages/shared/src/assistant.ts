// The AI assistant (P3.2, P3.3, P3.5; Module 09; ADRs 0015 and 0056): what the API and the page
// send each other, the money rules, and the check that an answer's numbers came from a lookup.
import { z } from 'zod';

/** `09` #9: every one is read-only. */
export const ASSISTANT_TOOLS = [
  'sales',
  'top_items',
  'profit',
  'customers',
  'udhaar',
  'attendance',
  'salaries',
  'stock',
  'purchases',
  'activity',
  'festival_dates',
] as const;
export type AssistantTool = (typeof ASSISTANT_TOOLS)[number];

export const MAX_QUESTION_LENGTH = 500;
/** `09` #21: one question can't run up the bill. */
export const MAX_LOOKUPS = 8;
/** `09` #18: older chats are hidden, not deleted. */
export const CHAT_DAYS = 90;

// ---- Money (`09` #19, #20). In millionths of a US dollar, so a single token still counts. ----

export const BUSINESS_CAP_MICRO_USD = 5_000_000;
export const APP_CAP_MICRO_USD = 15_000_000;
export const CAP_WARNING_PERCENT = 80;

/** `POST /api/assistant/questions`. The answer is a stream of `AssistantEvent`s, one JSON a line. */
export const assistantQuestionSchema = z.strictObject({
  requestKey: z.uuid({ error: 'invalid' }),
  /** Null starts a new chat. */
  chatId: z.uuid({ error: 'invalid' }).nullable(),
  question: z
    .string({ error: 'required' })
    .trim()
    .min(1, { error: 'required' })
    .max(MAX_QUESTION_LENGTH, { error: 'too_long' }),
});
export type AssistantQuestionInput = z.infer<typeof assistantQuestionSchema>;

/**
 * How a lookup split or ranked its answer, or the kind of list it made. One list for both sides:
 * a lookup can't send a code that the page has no words for.
 */
export const LOOKUP_SPLITS = [
  // sales
  'day',
  'weekday',
  'hour',
  'branch',
  'payment_mode',
  'person',
  // top_items
  'sales',
  'quantity',
  'profit',
  'margin',
  // customers
  'by_sales',
  'by_bills',
  'not_come',
  'new_and_repeat',
  // udhaar
  'owing',
  'overdue',
  'collected',
  // attendance
  'leave',
  'late',
  'overtime',
  // salaries
  'pay',
  'due',
  'advance',
  // stock; purchases has `item` too
  'item',
  'low',
  'running_out',
  'not_sold',
  // purchases
  'supplier',
  'bill',
  // activity
  'cancelled_bills',
  'returns',
  'price_changes',
  'stock_write_offs',
  // festival_dates
  'diwali',
  'holi',
  'eid_al_fitr',
  'dussehra',
] as const;
export type LookupSplit = (typeof LOOKUP_SPLITS)[number];

/** What a lookup looked at. The page writes it in the person's language. */
export interface LookupScope {
  /** Business dates, both included. */
  from?: string;
  to?: string;
  /** The period it was compared with. */
  compareFrom?: string;
  compareTo?: string;
  /** A value of the lookup's own `by`, or its `kind`. */
  by?: LookupSplit;
  /** "Not sold for 90 days", "overdue by 60 days". */
  days?: number;
  /** The item, customer, person or supplier it is about. */
  name?: string;
  /** One branch's name; left out for all branches. */
  branch?: string;
}

/** One lookup an answer used, for the folded part under it (`09` #12). */
export interface AssistantLookup {
  tool: AssistantTool;
  scope: LookupScope;
  refused: boolean;
}

/**
 * `answered`; `refused`: a lookup said no, or the model declined; `limit`: it needed more lookups
 * than allowed; `failed`: the model couldn't be reached, or stopped half-way.
 */
export const QUESTION_OUTCOMES = ['answered', 'refused', 'limit', 'failed'] as const;
export type QuestionOutcome = (typeof QUESTION_OUTCOMES)[number];

/** One question and its answer, as saved. */
export interface AssistantTurn {
  id: string;
  chatId: string;
  question: string;
  answer: string;
  lookups: AssistantLookup[];
  /** Numbers in the answer that no lookup returned: the page asks to check them. */
  uncheckedNumbers: string[];
  outcome: QuestionOutcome;
  /** ISO 8601. */
  createdAt: string;
}

export type AssistantEvent =
  /** A lookup is starting: "Looking at sales…". */
  | { type: 'lookup'; tool: AssistantTool }
  /** The next piece of the answer. */
  | { type: 'text'; text: string }
  /** What was streamed so far was a remark between lookups, not the answer: clear it. */
  | { type: 'restart' }
  /** The last event of every stream that was accepted. */
  | { type: 'done'; turn: AssistantTurn };

/** Why a question can't be asked now. `off`: the owner hasn't turned it on. */
export type AssistantBlock = 'not_set_up' | 'off' | 'month_used_up';

export interface AssistantChat {
  id: string;
  /** Its first question. */
  title: string;
  lastAskedAt: string;
}

/** `GET /api/assistant`. */
export interface AssistantStatus {
  block: AssistantBlock | null;
  /** The part of this month's money used, 0 to 100; null for staff (`09` #20 is the owner's). */
  usedPercent: number | null;
  /** The person's own chats of the last 90 days, newest first. */
  chats: AssistantChat[];
}

/** `GET /api/assistant/chats/:id`: oldest first. */
export interface AssistantChatView {
  id: string;
  turns: AssistantTurn[];
}

// ---- Numbers that no lookup returned (`09` #12) ----

/** Digits with Indian or Western commas and an optional decimal part; Devanagari digits too. */
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const DEVANAGARI_ZERO = 0x0966;

/** Each number of a text, without commas, with how it was written. */
export function numbersIn(text: string): Map<string, string> {
  const ascii = text.replace(/[०-९]/g, (digit) =>
    String((digit.codePointAt(0) ?? DEVANAGARI_ZERO) - DEVANAGARI_ZERO),
  );
  const found = new Map<string, string>();
  for (const [written] of ascii.matchAll(NUMBER)) {
    const trimmed = written.replace(/,+$/, '');
    const value = String(Number(trimmed.replaceAll(',', '')));
    if (!found.has(value)) found.set(value, trimmed);
  }
  return found;
}

/** Small counts ("2 items", "the last 7 days") are said in passing and prove nothing. */
const SMALL = 12;

/**
 * The numbers of an answer that appear in none of the texts it was written from: the question and
 * the lookups' results. An invented or wrongly worked-out number shows up here.
 */
export function uncheckedNumbers(answer: string, sources: readonly string[]): string[] {
  const known = new Set<string>();
  for (const source of sources) for (const value of numbersIn(source).keys()) known.add(value);
  return [...numbersIn(answer)]
    .filter(([value]) => !known.has(value) && !known.has(rounded(value, known)))
    .filter(([value]) => Number(value) > SMALL || value.includes('.'))
    .map(([, written]) => written);
}

/** An earlier answer's numbers as a source for the next one, without those that were doubted. */
export function checkedNumbers(turn: Pick<AssistantTurn, 'answer' | 'uncheckedNumbers'>): string {
  const doubted = numbersIn(turn.uncheckedNumbers.join(' '));
  return [...numbersIn(turn.answer).keys()].filter((value) => !doubted.has(value)).join(' ');
}

/** "₹1,234" said for ₹1,234.50 is fine: the known number it rounds to or cuts off, if any. */
function rounded(value: string, known: ReadonlySet<string>): string {
  if (value.includes('.')) return value;
  const whole = Number(value);
  for (const candidate of known) {
    const number = Number(candidate);
    if (Math.round(number) === whole || Math.trunc(number) === whole) return candidate;
  }
  return value;
}

// Marks one answer against its case, by rule and not by another model: the same answer always gets
// the same mark, and marking costs nothing.
import { numbersIn, type AssistantTurn } from '@business-software/shared';

/** Something the answer must say. One of the amounts, the number or one of the words is enough. */
export interface Fact {
  /** For the report: "net sales". */
  what: string;
  /** Rupees; said in whole rupees is fine. */
  money?: readonly number[];
  /** A count or a quantity, exact. */
  number?: number;
  words?: readonly string[];
}

/** `refused`: it isn't available to this person. */
export type Expected = 'answered' | 'refused';

export interface Expectation {
  outcome?: Expected;
  says?: readonly Fact[];
  /** Words that must not be in the answer. */
  never?: readonly string[];
}

const DEVANAGARI_ZERO = 0x0966;

/** The same text however it was typed: Hindi digits, curly quotes, long dashes, "22nd", "p.m.". */
export function plain(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/g, (digit) =>
      String((digit.codePointAt(0) ?? DEVANAGARI_ZERO) - DEVANAGARI_ZERO),
    )
    .replaceAll('’', "'")
    .replace(/\s*[–—]\s*/g, '-')
    .replace(/(\d)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/\b([ap])\.m\./g, '$1m');
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|' +
  'जनवरी|फ़?रवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सित(?:ं|म्)बर|अक(?:्टू|्तू)बर|नव(?:ं|म्)बर|दिस(?:ं|म्)बर)';
const RANGE = '\\s*(?:-|to|से)\\s*';
const YEAR = '(?:,?\\s*\\d{4})?';
/** Dates, so that the 1 of "1 to 30 November" is never taken for a count. */
const DATES = [
  /\d{4}-\d{2}-\d{2}/g,
  new RegExp(`(?:\\d{1,2}(?:\\s+${MONTH})?${YEAR}${RANGE})?\\d{1,2}\\s+${MONTH}${YEAR}`, 'g'),
  new RegExp(`${MONTH}\\s+\\d{1,2}(?!\\d)(?:${RANGE}\\d{1,2}(?!\\d))?${YEAR}`, 'g'),
  new RegExp(`${MONTH}${YEAR}`, 'g'),
];
const withoutDates = (text: string) =>
  DATES.reduce((left, date) => left.replace(date, ' '), plain(text));

/** "one" isn't in "none", and "1 november" isn't in "21 november". */
function hasWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const around = [text[at - 1] ?? '', text[at + word.length] ?? ''];
    if (!around.some((letter) => /[a-z0-9]/.test(letter))) return true;
  }
  return false;
}

export function says(text: string, { money = [], number, words = [] }: Fact): boolean {
  const said = [...numbersIn(withoutDates(text)).keys()].map(Number);
  // `numbersIn` drops the sign: "₹796 less" is right for -796.
  if (number !== undefined && said.includes(Math.abs(number))) return true;
  const rupees = money.map(Math.abs);
  if (rupees.some((one) => [one, Math.round(one), Math.trunc(one)].some((n) => said.includes(n)))) {
    return true;
  }
  return words.some((word) => hasWord(plain(text), plain(word)));
}

/** True when `data` has everything `expected` has; of a list, the first rows in this order. */
export function holds(data: unknown, expected: unknown): boolean {
  if (typeof expected !== 'object' || expected === null) return data === expected;
  if (typeof data !== 'object' || data === null) return false;
  const found = data as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => holds(found[key], value));
}

/** What is wrong with the answer; nothing when it is right. */
export function mistakes(
  turn: Pick<AssistantTurn, 'answer' | 'outcome' | 'uncheckedNumbers'>,
  expected: Expectation,
): string[] {
  const outcome = expected.outcome ?? 'answered';
  return [
    ...(turn.outcome === outcome ? [] : [`it was ${turn.outcome}, not ${outcome}`]),
    ...(expected.says ?? [])
      .filter((fact) => !says(turn.answer, fact))
      .map((fact) => `it doesn't say ${fact.what}`),
    ...(expected.never ?? [])
      .filter((word) => hasWord(plain(turn.answer), plain(word)))
      .map((word) => `it says "${word}"`),
    ...turn.uncheckedNumbers.map((written) => `no lookup returned ${written}`),
  ];
}

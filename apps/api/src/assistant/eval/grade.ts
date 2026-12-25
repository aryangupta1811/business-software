// Marks one answer against its case, by rule and not by another model: the same answer always gets
// the same mark, and marking costs nothing.
import { numbersIn, type AssistantTurn } from '@business-software/shared';

/** Something the answer must say. Either a number or any of the words is enough. */
export interface Fact {
  /** For the report: "net sales". */
  what: string;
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

const plain = (text: string) => text.normalize('NFC').toLowerCase();

/** True for the number itself, or for it rounded or cut to a whole one. */
function hasNumber(found: Iterable<string>, wanted: number): boolean {
  for (const value of found) {
    const number = Number(value);
    if (number === wanted) return true;
    if (!Number.isInteger(number)) continue;
    if (Math.round(wanted) === number || Math.trunc(wanted) === number) return true;
  }
  return false;
}

/** "one" isn't in "none", and "1 November" isn't in "21 November". */
function hasWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const around = [text[at - 1] ?? '', text[at + word.length] ?? ''];
    if (!around.some((letter) => /[a-z0-9]/.test(letter))) return true;
  }
  return false;
}

export function says(text: string, fact: Fact): boolean {
  const { number, words = [] } = fact;
  if (number !== undefined && hasNumber(numbersIn(text).keys(), Math.abs(number))) return true;
  return words.some((word) => hasWord(plain(text), plain(word)));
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
      .filter((word) => plain(turn.answer).includes(plain(word)))
      .map((word) => `it says "${word}"`),
    ...turn.uncheckedNumbers.map((written) => `no lookup returned ${written}`),
  ];
}

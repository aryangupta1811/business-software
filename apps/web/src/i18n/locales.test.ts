import { STAFF_SWITCHES } from '@business-software/shared';
import { describe, expect, test } from 'vitest';
import en from './locales/en.json';
import hi from './locales/hi.json';

const DEVANAGARI = /\p{Script=Devanagari}/u;

/** Every leaf as [dotted key, value], so files can be compared key by key. */
function leaves(tree: object, prefix = ''): [string, unknown][] {
  return Object.entries(tree as Record<string, unknown>).flatMap(
    ([key, value]): [string, unknown][] =>
      typeof value === 'object' && value !== null
        ? leaves(value, `${prefix}${key}.`)
        : [[`${prefix}${key}`, value]],
  );
}

const keysOf = (tree: object) => leaves(tree).map(([key]) => key);

describe.each([['hi', hi]])('%s', (_code, locale) => {
  test('has exactly the keys of English', () => {
    expect(keysOf(locale).sort()).toEqual(keysOf(en).sort());
  });

  test('has no empty or non-string values', () => {
    for (const [key, value] of leaves(locale)) {
      expect(typeof value === 'string' && value.trim() !== '', key).toBe(true);
    }
  });
});

// Their keys are built at run time (staff/access-card.tsx), so the compiler can't notice a missing one.
test.each([
  ['en', en],
  ['hi', hi],
])('every staff switch has a label and a hint in %s', (_code, locale) => {
  const keys = keysOf(locale.staff.switches);
  for (const { permission } of STAFF_SWITCHES) {
    expect(keys).toContain(`${permission}.label`);
    expect(keys).toContain(`${permission}.hint`);
  }
});

test('English has no empty values', () => {
  for (const [key, value] of leaves(en)) {
    expect(typeof value === 'string' && value.trim() !== '', key).toBe(true);
  }
});

test('Hindi is written in Devanagari', () => {
  for (const [key, value] of leaves(hi)) {
    expect(DEVANAGARI.test(String(value)), key).toBe(true);
  }
});

import { describe, expect, test, vi } from 'vitest';
import { changeLanguage, i18n, readSavedLanguage } from '.';

const storageWith = (value: string | null) => ({ getItem: () => value });

describe('readSavedLanguage', () => {
  test.each(['en', 'hi'])('returns the saved %s', (code) => {
    expect(readSavedLanguage(storageWith(code))).toBe(code);
  });

  // 'hi-Latn': a computer that chose Hinglish before it was removed starts in English.
  test.each([null, 'fr', 'HI', 'hi-Latn', 'hi-latn', ''])(
    'falls back to English for %j',
    (value) => {
      expect(readSavedLanguage(storageWith(value))).toBe('en');
    },
  );

  test('falls back to English when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new DOMException('Access denied', 'SecurityError');
      },
    };
    expect(readSavedLanguage(blocked)).toBe('en');
  });
});

describe('changeLanguage', () => {
  test('switches the text, the page language and the saved choice', async () => {
    await changeLanguage('hi');
    expect(i18n.t('home.title')).toBe('स्वागत है');
    expect(document.documentElement.lang).toBe('hi');
    expect(localStorage.getItem('language')).toBe('hi');
  });

  test('still switches when the choice cannot be saved', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    await changeLanguage('en');
    expect(i18n.t('home.title')).toBe('Welcome');
    expect(document.documentElement.lang).toBe('en');
  });
});

test('a string missing from Hindi shows English', async () => {
  i18n.addResource('en', 'translation', 'test.onlyEnglish', 'In English');
  await changeLanguage('hi');
  const t = i18n.t as unknown as (key: string) => string;
  expect(t('test.onlyEnglish')).toBe('In English');
});

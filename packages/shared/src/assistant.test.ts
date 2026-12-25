import { describe, expect, it } from 'vitest';
import { assistantQuestionSchema, checkedNumbers, uncheckedNumbers } from './assistant.js';

const KEY = '0190f0f0-0000-7000-8000-000000000001';

describe('assistantQuestionSchema', () => {
  it('trims the question, and needs one of at most 500 characters', () => {
    const ask = (question: string) =>
      assistantQuestionSchema.safeParse({ requestKey: KEY, chatId: null, question });
    expect(ask('  Top item?  ').data?.question).toBe('Top item?');
    expect(ask('   ').success).toBe(false);
    expect(ask('x'.repeat(501)).success).toBe(false);
  });
});

describe('uncheckedNumbers', () => {
  const results = ['{"net":"₹1,23,456.78","bills":"340","weekday":"Sunday"}'];

  it('accepts numbers a lookup returned, however they are written', () => {
    expect(uncheckedNumbers('₹1,23,456.78 from 340 bills', results)).toEqual([]);
    expect(uncheckedNumbers('₹123456.78', results)).toEqual([]);
    expect(uncheckedNumbers('340 बिलों से ₹१,२३,४५६.७८', results)).toEqual([]);
  });

  it('accepts a number rounded or cut to whole rupees', () => {
    expect(uncheckedNumbers('about ₹1,23,457', results)).toEqual([]);
    expect(uncheckedNumbers('₹1,23,456', results)).toEqual([]);
  });

  it('accepts numbers of the question', () => {
    expect(uncheckedNumbers('Nobody for 60 days', [...results, 'overdue 60 days?'])).toEqual([]);
  });

  it('names a number that came from nowhere', () => {
    expect(uncheckedNumbers('₹1,24,000 from 340 bills, up 15.5%', results)).toEqual([
      '1,24,000',
      '15.5',
    ]);
  });

  it('takes an earlier answer as a source, but not its doubted numbers', () => {
    const turn = { answer: '₹१,२३४.५० from 340 bills, ₹99,999 soon', uncheckedNumbers: ['99,999'] };
    const answer = '₹1,234.50, 340 bills, ₹99,999';
    expect(uncheckedNumbers(answer, [checkedNumbers(turn)])).toEqual(['99,999']);
  });

  it('leaves small counts alone', () => {
    expect(uncheckedNumbers('Here are the top 3 of the last 7 days', results)).toEqual([]);
  });
});

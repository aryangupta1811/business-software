import { changeBasisPoints } from '@business-software/shared';
import { describe, expect, it } from 'vitest';
import { percentText, rupees, trendOf } from './format';

describe('percentText', () => {
  it('writes basis points as a percentage, at most one decimal', () => {
    expect(percentText(2_500)).toBe('25');
    expect(percentText(3_333)).toBe('33.3');
    expect(percentText(1_250)).toBe('12.5');
    expect(percentText(5)).toBe('0.1');
    expect(percentText(-10_000)).toBe('100');
  });
});

describe('trendOf', () => {
  it('says up, down, the same, or that there is nothing to compare', () => {
    expect(trendOf(changeBasisPoints(12_500, 10_000))).toEqual({ kind: 'up', percent: '25' });
    expect(trendOf(changeBasisPoints(7_500, 10_000))).toEqual({ kind: 'down', percent: '25' });
    expect(trendOf(changeBasisPoints(10_000, 10_000))).toEqual({ kind: 'same' });
    expect(trendOf(changeBasisPoints(10_000, 0))).toEqual({ kind: 'none' });
  });
});

describe('rupees', () => {
  it('drops .00 and keeps real paise, with Indian digit grouping', () => {
    expect(rupees(120_000)).toBe('₹1,200');
    expect(rupees(12_345_650)).toBe('₹1,23,456.50');
    expect(rupees(0)).toBe('₹0');
  });
});

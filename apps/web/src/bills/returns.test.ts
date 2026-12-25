import type { ReturnableLine, ReturnOptionsView } from '@business-software/shared';
import { describe, expect, test } from 'vitest';
import {
  changedLines,
  everythingLeft,
  keepWithinLeft,
  moneyBack,
  readQuantity,
  returnDraft,
  stepQuantity,
  type ReturnForm,
} from './returns';

const line = (extra: Partial<ReturnableLine> = {}): ReturnableLine => ({
  lineNo: 1,
  itemName: 'Notebook',
  itemHindiName: null,
  unit: 'piece',
  quantityThousandths: 3_000,
  returnedThousandths: 0,
  stockQuantity: 3_000,
  taxablePaise: 10_000,
  cgstPaise: 0,
  sgstPaise: 0,
  igstPaise: 0,
  ...extra,
});
const RICE = line({
  lineNo: 2,
  itemName: 'Rice',
  unit: 'kg',
  quantityThousandths: 2_500,
  returnedThousandths: 500,
  taxablePaise: 25_000,
});
const options = (extra: Partial<ReturnOptionsView> = {}): ReturnOptionsView => ({
  billId: 'b1',
  billNumber: 'ABC/26-27/42',
  block: null,
  lines: [line(), RICE],
  billUdhaarPaise: 0,
  creditedUdhaarPaise: 0,
  balancePaise: 0,
  hasCustomer: true,
  ...extra,
});
const KEY = '00000000-0000-4000-8000-0000000000aa';
const form = (extra: Partial<ReturnForm> = {}): ReturnForm => ({
  quantities: { 1: '1' },
  damaged: [],
  reason: 'changed_mind',
  note: '',
  mode: 'cash',
  reference: '',
  ...extra,
});

describe('a typed quantity', () => {
  test.each([
    ['', 0],
    ['  ', 0],
    ['0', 0],
    ['2', 2_000],
    ['3', 3_000],
  ])('"%s" of 3 pieces is %d thousandths', (typed, quantity) => {
    expect(readQuantity(line(), typed)).toBe(quantity);
  });

  test('loose goods come back in thousandths, whole units only whole', () => {
    expect(readQuantity(RICE, '1.255')).toBe(1_255);
    expect(readQuantity(line(), '1.5')).toBe('whole_units_only');
    // The owner's own pack ("Tray") counts whole too, as it does when it is sold.
    expect(readQuantity(line({ unit: 'Tray' }), '1.5')).toBe('whole_units_only');
  });

  test('no more than what is left, whatever a scanner types', () => {
    expect(readQuantity(RICE, '2')).toBe(2_000);
    expect(readQuantity(RICE, '2.001')).toBe('too_many');
    expect(readQuantity(line(), '8901234567890')).toBe('too_many');
    expect(readQuantity(line(), 'ABC')).toBe('invalid');
    expect(readQuantity(line(), '-1')).toBe('invalid');
  });

  test('steps by one, between nothing and what is left', () => {
    expect(stepQuantity(line(), '', 1)).toBe('1');
    expect(stepQuantity(line(), '3', 1)).toBe('3');
    expect(stepQuantity(line(), '1', -1)).toBe('');
    expect(stepQuantity(line(), '', -1)).toBe('');
    expect(stepQuantity(RICE, '1.5', 1)).toBe('2');
    expect(stepQuantity(RICE, '0.5', -1)).toBe('');
    // Something unreadable starts again from nothing.
    expect(stepQuantity(line(), 'abc', 1)).toBe('1');
  });

  test('"Return everything" is what is left of every line', () => {
    const gone = line({ lineNo: 3, returnedThousandths: 3_000 });
    expect(everythingLeft([line(), RICE, gone])).toEqual({ 1: '3', 2: '2' });
  });
});

describe('the money', () => {
  test('nothing typed is ₹0; a quantity that cannot be read is no amount at all', () => {
    expect(moneyBack(options(), {})).toEqual({
      refundPaise: 0,
      udhaarPaise: 0,
      restPaise: 0,
      lines: new Map(),
    });
    expect(moneyBack(options(), { 1: '1', 2: '9' })).toBeNull();
  });

  test('is the shared refund, off the udhaar first', () => {
    const back = moneyBack(
      options({ billUdhaarPaise: 5_000, creditedUdhaarPaise: 2_000, balancePaise: 90_000 }),
      { 1: '1', 2: '1' },
    );
    // ₹33.33 + ₹100 is ₹133.33; with the ₹50 of rice already back the rounding gives ₹133.
    expect(back?.lines).toEqual(
      new Map([
        [1, 3_333],
        [2, 10_000],
      ]),
    );
    expect(back).toMatchObject({ refundPaise: 13_300, udhaarPaise: 3_000, restPaise: 10_300 });
  });
});

describe('the request', () => {
  test('has the lines coming back, the refund shown, and only what applies', () => {
    const asked = returnDraft(
      options(),
      form({ quantities: { 1: '2', 2: '0' }, damaged: [1], note: 'left over', reference: 'X' }),
      KEY,
    );
    expect(asked).toEqual({
      draft: {
        requestKey: KEY,
        lines: [{ lineNo: 1, quantityThousandths: 2_000, toShelf: false }],
        reason: 'changed_mind',
        // The note belongs to "other", and the reference to UPI and card.
        note: null,
        restMode: 'cash',
        reference: null,
        shownRefundPaise: 6_700,
      },
    });
  });

  test('names no way to give money when all of it comes off the udhaar', () => {
    const all = options({ billUdhaarPaise: 50_000, balancePaise: 50_000 });
    expect(returnDraft(all, form({ mode: 'upi', reference: 'X' }), KEY)).toMatchObject({
      draft: { restMode: null, reference: null, shownRefundPaise: 3_300 },
    });
  });

  test('says what is missing', () => {
    expect(returnDraft(options(), form({ quantities: {} }), KEY)).toEqual({
      errors: { lines: 'required' },
    });
    expect(returnDraft(options(), form({ quantities: { 1: '7' } }), KEY)).toEqual({
      errors: { lines: 'invalid' },
    });
    expect(returnDraft(options(), form({ reason: '' }), KEY)).toEqual({
      errors: { reason: 'choose' },
    });
    expect(returnDraft(options(), form({ reason: 'other', note: '  ' }), KEY)).toEqual({
      errors: { note: 'required' },
    });
  });
});

describe('when the numbers were loaded again', () => {
  const before = [line(), RICE];
  const after = [line({ returnedThousandths: 2_000 }), { ...RICE, returnedThousandths: 2_500 }];

  test('quantities come down to what is left, and the rest stays as typed', () => {
    expect(keepWithinLeft(after, { 1: '3', 2: '1.5' })).toEqual({ 1: '1', 2: '' });
    expect(keepWithinLeft(before, { 1: '2', 2: 'abc' })).toEqual({ 1: '2', 2: 'abc' });
  });

  test('says which lines have less left', () => {
    expect(changedLines(before, after).map(({ lineNo }) => lineNo)).toEqual([1, 2]);
    expect(changedLines(before, before)).toEqual([]);
  });
});

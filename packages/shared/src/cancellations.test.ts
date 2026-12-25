import { describe, expect, it } from 'vitest';
import { cancelBillSchema, cancelBlock } from './cancellations.js';

const bill = {
  cancelled: false,
  hasCreditNotes: false,
  billDate: '2026-12-25',
  today: '2026-12-25',
  sameBranch: true,
};

describe('cancelBlock', () => {
  it('lets a bill be cancelled on its own day at its own branch (`02` #35)', () => {
    expect(cancelBlock(bill)).toBeNull();
  });

  it('refuses another day, another branch, and a second cancellation', () => {
    expect(cancelBlock({ ...bill, today: '2026-12-26' })).toBe('not_today');
    expect(cancelBlock({ ...bill, sameBranch: false })).toBe('other_branch');
    expect(cancelBlock({ ...bill, hasCreditNotes: true })).toBe('has_credit_notes');
    expect(cancelBlock({ ...bill, cancelled: true, today: '2026-12-26' })).toBe(
      'already_cancelled',
    );
  });
});

describe('cancelBillSchema', () => {
  const requestKey = '0190f0f0-0000-7000-8000-00000000a001';

  it('needs a reason', () => {
    expect(cancelBillSchema.safeParse({ requestKey, reason: '  ' }).success).toBe(false);
    expect(cancelBillSchema.safeParse({ requestKey }).success).toBe(false);
    expect(cancelBillSchema.parse({ requestKey, reason: ' Wrong item ' }).reason).toBe(
      'Wrong item',
    );
  });
});

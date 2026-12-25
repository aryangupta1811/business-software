import { describe, expect, test, vi } from 'vitest';
import { ApiError } from '../api/client';
import { fakeApi, OWNER_SESSION } from '../test/fake-api';
import { GUPTA, PURCHASE, SOAP } from '../test/fake-purchases';
import { addItem, entrySupplier, startEntry } from './entry';
import { refusalOf, savePurchase } from './save-entry';

const { entry, line } = addItem(
  { ...startEntry('2026-12-24'), supplier: entrySupplier(GUPTA) },
  SOAP,
  null,
  null,
);
const refused = (status: number, code: string, detail: Record<string, unknown> = {}) =>
  refusalOf(new ApiError(status, code, {}, undefined, detail), entry);

const body = { requestKey: entry.requestKey } as Parameters<typeof savePurchase>[0];

describe('savePurchase', () => {
  test('a lost answer is asked again with the same request', async () => {
    let tries = 0;
    const api = fakeApi(OWNER_SESSION, {
      'POST /api/purchases': () => {
        tries += 1;
        return tries < 3 ? { fail: true } : { status: 201, body: PURCHASE };
      },
    });
    await expect(savePurchase(body, 0)).resolves.toEqual(PURCHASE);
    expect(api.sent('POST', '/api/purchases').map((sent) => sent.body)).toEqual([body, body, body]);
  });

  test('a busy item is asked again, and a refusal is final', async () => {
    const answers = [
      { status: 503, body: { code: 'busy' } },
      { status: 409, body: { code: 'duplicate_bill' } },
    ];
    const post = vi.fn(() => answers.shift() ?? { status: 500, body: {} });
    fakeApi(OWNER_SESSION, { 'POST /api/purchases': post });
    await expect(savePurchase(body, 0)).rejects.toMatchObject({ code: 'duplicate_bill' });
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('refusalOf: every refusal of design §11 names its field', () => {
  test('the bill number, the total, the supplier and the item', () => {
    expect(refused(409, 'duplicate_bill')).toEqual({
      kind: 'duplicate_bill',
      errors: { billNumber: 'duplicate_bill' },
    });
    // The code the udhaar and attendance routes answer for a day that hasn't come.
    expect(refused(422, 'future_date')).toEqual({
      kind: 'fields',
      errors: { billDate: 'future_date' },
    });
    expect(refused(409, 'total_mismatch', { calculatedPaise: 135_700 })).toEqual({
      kind: 'total_mismatch',
      calculatedPaise: 135_700,
      errors: { billTotal: 'total_mismatch' },
    });
    expect(refused(409, 'archived', { supplierId: GUPTA.id })).toEqual({
      kind: 'supplier_archived',
      errors: { supplier: 'archived' },
    });
    expect(refused(409, 'archived', { itemId: SOAP.id })).toEqual({
      kind: 'item_archived',
      errors: { [`${line}.item`]: 'archived' },
    });
    expect(refused(404, 'not_found', { itemId: SOAP.id })).toEqual({
      kind: 'not_found',
      errors: { [`${line}.item`]: 'gone' },
    });
    expect(refused(404, 'not_found')).toEqual({ kind: 'not_found', errors: {} });
  });

  test('new prices point at the lines that change prices', () => {
    const priced = {
      ...entry,
      lines: entry.lines.map((row) => ({ ...row, prices: { mrp: '170', sellingPrice: '160' } })),
    };
    const of = (status: number, code: string, detail = {}) =>
      refusalOf(new ApiError(status, code, {}, undefined, detail), priced);
    expect(of(409, 'item_changed', { itemId: SOAP.id })).toEqual({
      kind: 'item_changed',
      itemId: SOAP.id,
      errors: { [`${line}.sellingPrice`]: 'item_changed' },
    });
    expect(of(403, 'forbidden')).toEqual({
      kind: 'prices_forbidden',
      errors: { [`${line}.sellingPrice`]: 'forbidden' },
    });
    expect(refused(403, 'forbidden')).toEqual({ kind: 'forbidden', errors: {} });
  });

  test('field errors land on their fields; one with no field still says something', () => {
    const fields = (codes: Record<string, string>) =>
      refusalOf(new ApiError(400, 'invalid_body', codes), entry);
    expect(fields({ 'lines.0.itemId': 'service_has_no_stock' })).toEqual({
      kind: 'fields',
      errors: { [`${line}.item`]: 'service_has_no_stock' },
    });
    expect(fields({ odd: 'invalid' })).toEqual({ kind: 'failed', errors: {} });
  });

  test('a used key, no connection, and anything unknown', () => {
    expect(refused(422, 'key_reused').kind).toBe('key_reused');
    expect(refused(0, 'network').kind).toBe('network');
    expect(refused(503, 'busy').kind).toBe('busy');
    expect(refused(500, 'server').kind).toBe('failed');
    expect(refusalOf(new Error('odd'), entry).kind).toBe('failed');
  });
});

import { QueryClient } from '@tanstack/react-query';
import { describe, expect, test } from 'vitest';
import { ALERTS_KEY } from '../alerts/api';
import { dashboardKey } from '../dashboard/api';
import { itemKeys } from '../items/api';
import { udhaarKeys } from '../udhaar/api';
import { cancelEffects, refreshAfterCorrection } from './cancellation';
import { billKeys } from './use-bills';

const row = (mode: 'cash' | 'upi' | 'udhaar' | 'advance' | 'cheque', amountPaise: number) => ({
  mode,
  amountPaise,
  tenderedPaise: null,
  reference: null,
});

describe('what a cancellation will do', () => {
  test('money goes back by mode, one line each; udhaar and advance are not money', () => {
    expect(
      cancelEffects([
        row('upi', 5_000),
        row('cash', 10_000),
        row('upi', 2_500),
        row('udhaar', 3_000),
        row('advance', 1_000),
      ]),
    ).toEqual({
      handBack: [
        { mode: 'cash', amountPaise: 10_000 },
        { mode: 'upi', amountPaise: 7_500 },
      ],
      udhaarPaise: 3_000,
      advancePaise: 1_000,
    });
  });

  test('change is not counted: the cash row already holds only what stayed in the drawer', () => {
    expect(cancelEffects([{ ...row('cash', 10_000), tenderedPaise: 50_000 }]).handBack).toEqual([
      { mode: 'cash', amountPaise: 10_000 },
    ]);
  });
});

test('refreshes every kind of page a cancellation or a return changes, and nothing else', () => {
  const client = new QueryClient();
  const changed = [
    billKeys.list({ q: '', from: '', to: '', branch: undefined, mine: false }),
    billKeys.one('b1'),
    udhaarKeys.ledger('c1'),
    udhaarKeys.standing('c1'),
    udhaarKeys.customers({}),
    udhaarKeys.summary,
    // The counter's customer search (billing/customer-box.tsx).
    ['customers', 'meena'],
    itemKeys.list({}),
    itemKeys.stock('i1'),
    itemKeys.movements('i1', 'br1'),
    dashboardKey('sales'),
    dashboardKey('top-items'),
    ALERTS_KEY,
  ];
  const same = [['session'], ['staff'], itemKeys.units];
  for (const key of [...changed, ...same]) client.setQueryData(key, {});
  refreshAfterCorrection(client);
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  for (const key of changed) expect(stale(key), JSON.stringify(key)).toBe(true);
  for (const key of same) expect(stale(key), JSON.stringify(key)).toBe(false);
});

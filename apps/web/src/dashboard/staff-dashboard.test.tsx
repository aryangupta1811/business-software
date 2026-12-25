// A staff login's home page (P2.10; 08 #10, #11): their own day, and only the shop numbers the
// owner switched on. What the server refuses is never asked for.
import {
  effectivePermissions,
  type HeldBillView,
  type MonthView,
  type MySalesWidget,
  type PaymentsWidget,
  type Permission,
  type StockWidget,
} from '@business-software/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeApi, renderAt, STAFF_SESSION, type FakeAnswer } from '../test/fake-api';

afterEach(() => {
  vi.unstubAllGlobals();
});

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const MINE: MySalesWidget = {
  date: '2026-11-18',
  bills: 2,
  billedPaise: 168_000,
  returnedPaise: 0,
  netPaise: 168_000,
  recent: [
    { id: 'b2', number: '26-27/42', createdAt: '2026-11-18T06:10:00Z', totalPaise: 50_000 },
    { id: 'b1', number: '26-27/41', createdAt: '2026-11-18T05:30:00Z', totalPaise: 118_000 },
  ],
};

const HELD: HeldBillView[] = [
  {
    id: 'h1',
    label: 'Blue shirt',
    lineCount: 3,
    totalPaise: 45_050,
    heldBy: { id: 'u2', name: 'Ravi' },
    heldAt: '2026-11-18T06:00:00Z',
  },
];

const STOCK: StockWidget = {
  lowCount: 1,
  outCount: 0,
  rows: [
    {
      itemId: '00000000-0000-4000-8000-0000000000a1',
      branchId: STAFF_SESSION.branch.id,
      branchName: 'Main shop',
      name: 'Paneer 200 g',
      hindiName: null,
      stockUnit: 'piece',
      quantity: 3_000,
      lowStockLevel: 12_000,
    },
  ],
};

const MONTH: MonthView = {
  userId: STAFF_SESSION.user.id,
  name: 'Meena',
  month: TODAY.slice(0, 7),
  paidLeavesPerMonth: 2,
  days: [
    { date: TODAY, state: { status: 'half_day', late: false, overtimeMinutes: 0, marked: true } },
  ],
  counts: {
    present: 12,
    halfDay: 1,
    absent: 3,
    paidLeave: 1,
    weeklyOff: 4,
    holiday: 5,
    late: 6,
    overtimeMinutes: 0,
    holidaysTaken: 4,
  },
  locked: false,
};

const PAYMENTS: PaymentsWidget = {
  range: {
    from: '2026-11-18',
    to: '2026-11-18',
    compareFrom: '2026-11-17',
    compareTo: '2026-11-17',
    untilSameTime: true,
  },
  sales: [{ mode: 'cash', amountPaise: 100_000 }],
  collections: null,
  refunds: [],
};

function staffApi(
  switches: { added?: Permission[]; removed?: Permission[] } = {},
  overrides: Record<string, FakeAnswer> = {},
) {
  const { added = [], removed = [] } = switches;
  return fakeApi(
    { ...STAFF_SESSION, permissions: effectivePermissions({ added, removed }) },
    {
      'GET /api/dashboard/my-sales': { body: MINE },
      'GET /api/held-bills': { body: HELD },
      'GET /api/dashboard/stock': { body: STOCK },
      'GET /api/attendance/month': { body: MONTH },
      'GET /api/dashboard/payments': { body: PAYMENTS },
      ...overrides,
    },
  );
}

const card = async (title: string) => {
  const found = (await screen.findByRole('heading', { name: title })).closest('div.rounded-lg');
  if (!(found instanceof HTMLElement)) throw new Error('Card not found');
  return within(found);
};

const headings = () =>
  screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

/** The dashboard routes asked for, without their query. */
const asked = (api: ReturnType<typeof fakeApi>) =>
  new Set(
    api.fetchMock.mock.calls
      .map(([url]) => url.split('?')[0] ?? '')
      .filter((url) => url.startsWith('/api/dashboard/')),
  );

test('shows a cashier their own day and nothing of the shop, and asks for nothing more', async () => {
  const api = staffApi();
  renderAt('/');
  await card('Your sales today');
  expect(headings()).toEqual([
    'Welcome',
    'Your sales today',
    'Held bills',
    'Low stock',
    'Your attendance this month',
  ]);
  expect(asked(api)).toEqual(new Set(['/api/dashboard/my-sales', '/api/dashboard/stock']));
  expect(screen.queryByRole('group', { name: 'Period' })).toBeNull();
  expect(screen.queryByText('Widgets')).toBeNull();
});

test('lists their last bills and opens the Bills page on them', async () => {
  staffApi();
  renderAt('/');
  const mine = await card('Your sales today');
  expect(await mine.findByText('₹1,680')).toBeInTheDocument();
  expect(mine.getByText('2 bills')).toBeInTheDocument();
  expect(
    within(mine.getByRole('region', { name: 'Your last bills' }))
      .getAllByRole('listitem')
      .map((row) => row.textContent),
  ).toEqual([
    expect.stringMatching(/^26-27\/42.*₹500$/),
    expect.stringMatching(/^26-27\/41.*₹1,180$/),
  ]);
  expect(mine.getByRole('link', { name: 'See your bills' })).toHaveAttribute(
    'href',
    '/bills?from=2026-11-18&to=2026-11-18&mine=true',
  );
});

test('says what a return took off, even before the first bill of the day', async () => {
  staffApi(
    {},
    {
      'GET /api/dashboard/my-sales': {
        body: {
          ...MINE,
          bills: 0,
          billedPaise: 0,
          returnedPaise: 5_000,
          netPaise: -5_000,
          recent: [],
        },
      },
    },
  );
  renderAt('/');
  const mine = await card('Your sales today');
  expect(await mine.findByText('-₹50')).toBeInTheDocument();
  expect(mine.getByText('0 bills · ₹0 billed, ₹50 returned')).toBeInTheDocument();
});

test('before the first bill it offers Billing, not zeros', async () => {
  staffApi(
    {},
    {
      'GET /api/dashboard/my-sales': {
        body: { ...MINE, bills: 0, billedPaise: 0, netPaise: 0, recent: [] },
      },
      'GET /api/held-bills': { body: [] },
    },
  );
  renderAt('/');
  const mine = await card('Your sales today');
  expect(await mine.findByText('You haven’t saved a bill today.')).toBeInTheDocument();
  expect(mine.getByRole('link', { name: 'Start billing' })).toHaveAttribute('href', '/bill');
  const held = await card('Held bills');
  expect(await held.findByText('No bills are held at this branch.')).toBeInTheDocument();
});

test('shows held bills with who holds them, low stock, and their own month', async () => {
  staffApi();
  renderAt('/');
  const held = await card('Held bills');
  expect(await held.findByText('Blue shirt')).toBeInTheDocument();
  expect(held.getByText(/^3 items · Ravi · 18 Nov/)).toBeInTheDocument();
  expect(held.getByText('₹450.50')).toBeInTheDocument();
  expect(held.getByRole('link', { name: 'Open the held bills' })).toHaveAttribute(
    'href',
    '/bill?held=true',
  );
  const stock = await card('Low stock');
  expect(await stock.findByText('Paneer 200 g')).toBeInTheDocument();
  // The big number is not said twice.
  expect(stock.getByText('item low')).toBeInTheDocument();
  const month = await card('Your attendance this month');
  expect(await month.findByText('Half-day')).toBeInTheDocument();
  expect(month.getByText('Present').parentElement).toHaveTextContent('12');
  expect(month.getByText('Paid leave').parentElement).toHaveTextContent('1 / 2');
  expect(month.getByRole('link', { name: 'See every day' })).toHaveAttribute(
    'href',
    `/attendance/month?userId=${STAFF_SESSION.user.id}`,
  );
});

test('adds the shop numbers the owner switched on, with the period, and no others', async () => {
  const api = staffApi({ added: ['dashboard.sales'] });
  renderAt('/');
  const shop = within(await screen.findByRole('region', { name: 'Shop numbers' }));
  expect(shop.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
    'Shop numbers',
    'Net sales',
    'Payments',
    'Top sellers',
  ]);
  const payments = await card('Payments');
  expect(await payments.findByText('Bills paid by')).toBeInTheDocument();
  // Udhaar totals need their own switch, so the server left them out.
  expect(payments.queryByText('Udhaar collected')).toBeNull();
  await userEvent.click(shop.getByRole('button', { name: 'This month' }));
  await vi.waitFor(() => {
    expect(api.sent('GET', '/api/dashboard/payments?range=month')).toHaveLength(1);
  });
  expect(asked(api)).toEqual(
    new Set(
      ['my-sales', 'stock', 'sales', 'payments', 'top-items'].map(
        (name) => `/api/dashboard/${name}`,
      ),
    ),
  );
});

test('has no period for numbers that are always "now"', async () => {
  staffApi(
    { added: ['attendance.view_all'] },
    {
      'GET /api/dashboard/attendance': {
        body: { date: TODAY, present: 2, absent: 0, onLeave: 0, off: 0, people: 2 },
      },
    },
  );
  renderAt('/');
  const attendance = await card('Attendance today');
  // Without "Mark attendance" there is no register to open.
  expect(await attendance.findByRole('link', { name: 'See everyone’s month' })).toHaveAttribute(
    'href',
    '/attendance/month',
  );
  expect(screen.queryByRole('group', { name: 'Period' })).toBeNull();
});

test('someone who neither sells nor sees stock still has their own attendance', async () => {
  const api = staffApi({ removed: ['billing.sell', 'stock.view'] });
  renderAt('/');
  await card('Your attendance this month');
  expect(headings()).toEqual(['Welcome', 'Your attendance this month']);
  expect(asked(api)).toEqual(new Set());
});

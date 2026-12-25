// The owner's home page (P2.9, P2.10; Module 08): what each widget shows, its empty and failed
// states, the pages it opens, the period and branch choices, the branches next to each other, and
// hiding a widget. A staff login's page: staff-dashboard.test.tsx.
import type {
  AttendanceWidget,
  BranchesWidget,
  PaymentsWidget,
  ProfitWidget,
  SalaryWidget,
  SalesWidget,
  StockWidget,
  TopItemsWidget,
  UdhaarWidget,
} from '@business-software/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeApi, OWNER_SESSION, renderAt, type FakeAnswer } from '../test/fake-api';

afterEach(() => {
  vi.unstubAllGlobals();
});

const RANGE = {
  from: '2026-11-18',
  to: '2026-11-18',
  compareFrom: '2026-11-17',
  compareTo: '2026-11-17',
  untilSameTime: true,
};

const SALES: SalesWidget = {
  range: RANGE,
  inclusivePaise: { current: 2_570_000, previous: 1_180_000 },
  exclusivePaise: { current: 2_300_000, previous: 1_000_000 },
  bills: { current: 2, previous: 1 },
  returnedPaise: 0,
};

const PROFIT: ProfitWidget = {
  range: RANGE,
  profit: {
    current: {
      salesPaise: 1_500_000,
      costPaise: 1_100_000,
      profitPaise: 400_000,
      uncostedSalesPaise: 320_000,
    },
    previous: {
      salesPaise: 1_000_000,
      costPaise: 700_000,
      profitPaise: 300_000,
      uncostedSalesPaise: 0,
    },
  },
};

const PAYMENTS: PaymentsWidget = {
  range: RANGE,
  sales: [
    { mode: 'cash', amountPaise: 1_000_000 },
    { mode: 'upi', amountPaise: 680_000 },
  ],
  collections: [{ mode: 'upi', amountPaise: 200_000 }],
  refunds: [],
};

const UDHAAR: UdhaarWidget = {
  duePaise: 2_400_000,
  customersOwing: 2,
  overduePaise: 1_500_000,
  customersOverdue: 1,
  collectedThisWeekPaise: 300_000,
  topDebtors: [
    { customerId: 'c1', name: 'Ravi', balancePaise: 1_500_000, overduePaise: 1_500_000 },
    { customerId: 'c2', name: 'Meena', balancePaise: 900_000, overduePaise: 0 },
  ],
};

const STOCK: StockWidget = {
  lowCount: 2,
  outCount: 1,
  rows: [
    {
      itemId: '00000000-0000-4000-8000-0000000000a1',
      branchId: 'b1',
      branchName: 'Main shop',
      name: 'Paneer 200 g',
      hindiName: null,
      stockUnit: 'piece',
      quantity: 0,
      lowStockLevel: 12_000,
    },
    {
      itemId: '00000000-0000-4000-8000-0000000000a2',
      branchId: 'b1',
      branchName: 'Main shop',
      name: 'Basmati Rice',
      hindiName: null,
      stockUnit: 'kg',
      quantity: 53_750,
      lowStockLevel: 60_000,
    },
  ],
};

const ATTENDANCE: AttendanceWidget = {
  date: '2026-11-18',
  present: 2,
  absent: 1,
  onLeave: 1,
  off: 1,
  people: 5,
};

const SALARY: SalaryWidget = {
  month: '2026-10',
  duePaise: 1_100_000,
  peopleDue: 2,
  advancePaise: 500_000,
  peopleWithAdvance: 1,
  toFinalize: 1,
  topDue: [
    { userId: 'u2', name: 'Bala', duePaise: 900_000 },
    { userId: 'u1', name: 'Asha', duePaise: 200_000 },
  ],
};

const TOP: TopItemsWidget = {
  range: RANGE,
  byMoney: [
    {
      itemId: '00000000-0000-4000-8000-0000000000b1',
      name: 'Detergent',
      hindiName: null,
      stockUnit: 'piece',
      salesPaise: 23_600,
      quantity: 2_000,
    },
    {
      itemId: '00000000-0000-4000-8000-0000000000b2',
      name: 'Atta',
      hindiName: null,
      stockUnit: 'piece',
      salesPaise: 15_000,
      quantity: 3_000,
    },
  ],
  byQuantity: [
    {
      itemId: '00000000-0000-4000-8000-0000000000b2',
      name: 'Atta',
      hindiName: null,
      stockUnit: 'piece',
      salesPaise: 15_000,
      quantity: 3_000,
    },
    {
      itemId: '00000000-0000-4000-8000-0000000000b1',
      name: 'Detergent',
      hindiName: null,
      stockUnit: 'piece',
      salesPaise: 23_600,
      quantity: 2_000,
    },
  ],
};

function dashboardApi(
  overrides: Record<string, FakeAnswer | ((body: unknown, url: string) => FakeAnswer)> = {},
) {
  return fakeApi(OWNER_SESSION, {
    'GET /api/dashboard/sales': { body: SALES },
    'GET /api/dashboard/profit': { body: PROFIT },
    'GET /api/dashboard/payments': { body: PAYMENTS },
    'GET /api/dashboard/udhaar': { body: UDHAAR },
    'GET /api/dashboard/stock': { body: STOCK },
    'GET /api/dashboard/attendance': { body: ATTENDANCE },
    'GET /api/dashboard/salary': { body: SALARY },
    'GET /api/dashboard/top-items': { body: TOP },
    'GET /api/dashboard/layout': { body: { hidden: [] } },
    ...overrides,
  });
}

/** The element a test looked for, or a clear failure. */
function element(found: Element | null): HTMLElement {
  if (!(found instanceof HTMLElement)) throw new Error('Element not found');
  return found;
}

const card = async (title: string) =>
  within(element((await screen.findByRole('heading', { name: title })).closest('div.rounded-lg')));

test('shows today against yesterday, with and without GST, and a trend in words', async () => {
  dashboardApi();
  renderAt('/');
  const sales = await card('Net sales');
  expect(await sales.findByText('₹25,700')).toBeInTheDocument();
  expect(sales.getByText('with GST')).toBeInTheDocument();
  expect(sales.getByText('₹23,000 without GST · 2 bills')).toBeInTheDocument();
  expect(sales.getByText('Up 117.8%')).toBeInTheDocument();
  expect(sales.getByText('Yesterday by this time: ₹11,800')).toBeInTheDocument();
});

test('says what gross profit leaves out: unknown costs and other expenses', async () => {
  dashboardApi();
  renderAt('/');
  const profit = await card('Gross profit');
  expect(await profit.findByText('₹4,000')).toBeInTheDocument();
  expect(profit.getByText('Sales ₹15,000 minus cost ₹11,000')).toBeInTheDocument();
  expect(profit.getByText('₹3,200 of sales not counted: cost not set.')).toBeInTheDocument();
  expect(profit.getByText('Other expenses aren’t included.')).toBeInTheDocument();
});

test('lists what bills were paid with and what udhaar money was taken, apart', async () => {
  dashboardApi();
  renderAt('/');
  const payments = await card('Payments');
  const billed = within(await payments.findByRole('region', { name: 'Bills paid by' }));
  expect(billed.getByText('Cash')).toBeInTheDocument();
  expect(billed.getByText('₹10,000')).toBeInTheDocument();
  const collected = within(payments.getByRole('region', { name: 'Udhaar collected' }));
  expect(collected.getByText('UPI')).toBeInTheDocument();
  expect(collected.getByText('₹2,000')).toBeInTheDocument();
});

test('shows what was given back on returns as its own list, only when there was any', async () => {
  dashboardApi({
    'GET /api/dashboard/payments': {
      body: {
        ...PAYMENTS,
        refunds: [
          { mode: 'cash', amountPaise: 30_000 },
          { mode: 'udhaar', amountPaise: 12_000 },
          { mode: 'advance', amountPaise: 5_000 },
        ],
      },
    },
  });
  renderAt('/');
  const payments = await card('Payments');
  const back = within(await payments.findByRole('region', { name: 'Given back on returns' }));
  expect(back.getByText('Cash').parentElement).toHaveTextContent('₹300');
  // Not "From advance": this money went into the advance.
  expect(back.getByText('Kept as advance').parentElement).toHaveTextContent('₹50');
  expect(back.getByText('Taken off udhaar').parentElement).toHaveTextContent('₹120');
  // The bills' own payments stay as they were.
  expect(
    within(payments.getByRole('region', { name: 'Bills paid by' })).getByText('₹10,000'),
  ).toBeInTheDocument();
});

test('has no refunds list when nothing was given back', async () => {
  dashboardApi();
  renderAt('/');
  const payments = await card('Payments');
  await payments.findByRole('region', { name: 'Bills paid by' });
  expect(payments.queryByRole('region', { name: 'Given back on returns' })).toBeNull();
});

test('a day with a return but no bill yet shows its sales below zero, not "nothing sold"', async () => {
  dashboardApi({
    'GET /api/dashboard/sales': {
      body: {
        ...SALES,
        bills: { ...SALES.bills, current: 0 },
        inclusivePaise: { ...SALES.inclusivePaise, current: -30_000 },
        exclusivePaise: { ...SALES.exclusivePaise, current: -28_000 },
        returnedPaise: 30_000,
      },
    },
  });
  renderAt('/');
  const sales = await card('Net sales');
  expect(await sales.findByText('-₹300')).toBeInTheDocument();
  // And says why.
  expect(sales.getByText(/0 bills · ₹300 of returns taken off/)).toBeInTheDocument();
});

test('shows what customers owe, what is late and who owes the most', async () => {
  dashboardApi();
  renderAt('/');
  const udhaar = await card('Udhaar');
  expect(await udhaar.findByText('₹24,000')).toBeInTheDocument();
  expect(udhaar.getByText(/owed now · 2 customers/)).toBeInTheDocument();
  expect(udhaar.getByText('₹15,000 overdue (1 customer)')).toBeInTheDocument();
  expect(udhaar.getByText('₹3,000')).toBeInTheDocument();
  const top = within(udhaar.getByRole('region', { name: 'Who owes the most' }));
  expect(top.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'RaviOverdue₹15,000',
    'Meena₹9,000',
  ]);
  expect(top.getByRole('link', { name: 'Ravi' })).toHaveAttribute('href', '/customers/c1');
  expect(udhaar.getByRole('link', { name: 'See customers' })).toHaveAttribute('href', '/customers');
});

test('lists low stock with badges that have words, and links each item to its page', async () => {
  dashboardApi();
  renderAt('/');
  const stock = await card('Low stock');
  const paneer = await stock.findByRole('link', { name: /Paneer 200 g/ });
  expect(paneer).toHaveAttribute('href', '/items/00000000-0000-4000-8000-0000000000a1');
  expect(within(paneer).getByText('Out of stock')).toBeInTheDocument();
  expect(within(paneer).getByText('0 piece left, low at 12 piece')).toBeInTheDocument();
  // A name cut short at 1024 px still shows in full on hover.
  expect(within(paneer).getByText('Paneer 200 g')).toHaveAttribute('title', 'Paneer 200 g');
  const rice = stock.getByRole('link', { name: /Basmati Rice/ });
  expect(within(rice).getByText('Low')).toBeInTheDocument();
  expect(within(rice).getByText('53.75 kg left, low at 60 kg')).toBeInTheDocument();
  expect(stock.getByRole('link', { name: 'See every low item' })).toHaveAttribute(
    'href',
    '/items?low=true',
  );
});

test('counts the staff in, out and off today, and links to the register', async () => {
  dashboardApi();
  renderAt('/');
  const attendance = await card('Attendance today');
  const present = element((await attendance.findByText('Present')).parentElement);
  expect(within(present).getByText('2')).toBeInTheDocument();
  expect(attendance.getByText('On leave').parentElement).toHaveTextContent('1');
  expect(attendance.getByRole('link', { name: 'Open the register' })).toHaveAttribute(
    'href',
    '/attendance',
  );
});

test('shows salaries still to pay, months to finalize and advances, and opens each page', async () => {
  dashboardApi();
  renderAt('/');
  const salary = await card('Salaries and advances');
  expect(await salary.findByText('₹11,000')).toBeInTheDocument();
  expect(salary.getByText('still to pay · 2 people')).toBeInTheDocument();
  expect(salary.getByText('1 salary for October 2026 not finalized yet')).toBeInTheDocument();
  expect(salary.getByText('Advances to come back').parentElement).toHaveTextContent('₹5,000');
  expect(salary.getByRole('link', { name: 'Bala' })).toHaveAttribute('href', '/salary/u2');
  expect(salary.getByRole('link', { name: 'Open salaries' })).toHaveAttribute('href', '/salary');
});

test('ranks the best sellers by money, and by quantity on a click', async () => {
  dashboardApi();
  renderAt('/');
  const top = await card('Top sellers');
  const names = async () => (await top.findAllByRole('link')).map((link) => link.textContent);
  expect(await names()).toEqual(['1Detergent₹236', '2Atta₹150']);
  await userEvent.click(top.getByRole('button', { name: 'By quantity' }));
  expect(await names()).toEqual(['1Atta3 piece', '2Detergent2 piece']);
});

test('a new shop sees a sentence and a link to Billing, not zeros', async () => {
  dashboardApi({
    'GET /api/dashboard/sales': {
      body: {
        ...SALES,
        inclusivePaise: { current: 0, previous: 0 },
        exclusivePaise: { current: 0, previous: 0 },
        bills: { current: 0, previous: 0 },
      },
    },
    'GET /api/dashboard/udhaar': {
      body: {
        ...UDHAAR,
        duePaise: 0,
        customersOwing: 0,
        collectedThisWeekPaise: 0,
        topDebtors: [],
      },
    },
    'GET /api/dashboard/stock': { body: { lowCount: 0, outCount: 0, rows: [] } },
    'GET /api/dashboard/attendance': { body: { ...ATTENDANCE, people: 0 } },
    'GET /api/dashboard/salary': {
      body: {
        ...SALARY,
        duePaise: 0,
        peopleDue: 0,
        advancePaise: 0,
        peopleWithAdvance: 0,
        toFinalize: 0,
        topDue: [],
      },
    },
  });
  renderAt('/');
  const sales = await card('Net sales');
  expect(await sales.findByText('No sales yet today')).toBeInTheDocument();
  expect(sales.getByRole('link', { name: 'Start billing' })).toHaveAttribute('href', '/bill');
  expect(sales.queryByText('₹0')).not.toBeInTheDocument();
  expect(await (await card('Udhaar')).findByText('Nobody owes you anything.')).toBeInTheDocument();
  expect(
    await (await card('Low stock')).findByText(/above its low-stock level/),
  ).toBeInTheDocument();
  const attendance = await card('Attendance today');
  expect(await attendance.findByText('No staff added yet.')).toBeInTheDocument();
  expect(attendance.getByRole('link', { name: 'Add staff' })).toHaveAttribute('href', '/staff');
  const salary = await card('Salaries and advances');
  expect(await salary.findByText('No salary or advance is pending.')).toBeInTheDocument();
});

test('a widget that fails shows its own error and Try again; the others keep working', async () => {
  let attempts = 0;
  dashboardApi({
    'GET /api/dashboard/profit': () => {
      attempts += 1;
      return attempts === 1 ? { status: 500, body: { code: 'server' } } : { body: PROFIT };
    },
  });
  renderAt('/');
  const profit = await card('Gross profit');
  expect(await profit.findByRole('alert')).toHaveTextContent('Couldn’t load this.');
  // Sales loaded in spite of it.
  expect(await (await card('Net sales')).findByText('₹25,700')).toBeInTheDocument();
  await userEvent.click(profit.getByRole('button', { name: 'Try again' }));
  expect(await (await card('Gross profit')).findByText('₹4,000')).toBeInTheDocument();
});

test('a widget that gets an answer it cannot read fails alone', async () => {
  dashboardApi({ 'GET /api/dashboard/payments': { body: { status: 'ok' } } });
  renderAt('/');
  expect(await (await card('Payments')).findByRole('alert')).toHaveTextContent(
    'Couldn’t load this.',
  );
  expect(await (await card('Net sales')).findByText('₹25,700')).toBeInTheDocument();
});

test('asks for the period that is picked, and not a custom one until both dates are set', async () => {
  const api = dashboardApi();
  renderAt('/');
  await card('Net sales');
  await userEvent.click(screen.getByRole('button', { name: 'This week' }));
  await vi.waitFor(() => {
    expect(api.fetchMock.mock.calls.map(([url]) => url)).toContain(
      '/api/dashboard/sales?range=week',
    );
  });
  const before = api.fetchMock.mock.calls.length;
  await userEvent.click(screen.getByRole('button', { name: 'Custom' }));
  expect(api.fetchMock.mock.calls.length).toBe(before);
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-10' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-12' } });
  await vi.waitFor(() => {
    expect(api.fetchMock.mock.calls.map(([url]) => url)).toContain(
      '/api/dashboard/sales?range=custom&from=2026-11-10&to=2026-11-12',
    );
  });
});

test('a custom period that ends before it starts says so and asks for nothing', async () => {
  const api = dashboardApi();
  renderAt('/');
  await card('Net sales');
  await userEvent.click(screen.getByRole('button', { name: 'Custom' }));
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-12' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-10' } });
  expect(await screen.findByRole('alert')).toHaveTextContent('start date can’t be after');
  expect(api.fetchMock.mock.calls.some(([url]) => url.includes('range=custom'))).toBe(false);
});

test('hides a widget, saves that for the person, and stops asking for it', async () => {
  const api = dashboardApi({
    'PUT /api/dashboard/layout': (body) => ({ body }),
  });
  renderAt('/');
  await card('Gross profit');
  await userEvent.click(screen.getByText('Widgets'));
  await userEvent.click(screen.getByRole('checkbox', { name: 'Gross profit' }));
  expect(api.sent('PUT', '/api/dashboard/layout').map(({ body }) => body)).toEqual([
    { hidden: ['profit'] },
  ]);
  expect(screen.queryByRole('heading', { name: 'Gross profit' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Net sales' })).toBeInTheDocument();
});

test('does not draw or ask for a widget the owner hid before', async () => {
  const api = dashboardApi({
    'GET /api/dashboard/layout': { body: { hidden: ['profit', 'top_items'] } },
  });
  renderAt('/');
  await card('Net sales');
  await vi.waitFor(() => {
    expect(screen.queryByRole('heading', { name: 'Gross profit' })).not.toBeInTheDocument();
  });
  expect(screen.queryByRole('heading', { name: 'Top sellers' })).not.toBeInTheDocument();
  expect(api.sent('GET', '/api/dashboard/top-items?range=today')).toHaveLength(0);
});

const SECOND = '00000000-0000-4000-8000-0000000000c1';

const BRANCHES: BranchesWidget = {
  range: RANGE,
  rows: [
    {
      branchId: SECOND,
      name: 'Second shop',
      archived: false,
      inclusivePaise: { current: 2_000_000, previous: 1_000_000 },
      bills: 14,
      profitPaise: 300_000,
    },
    {
      branchId: OWNER_SESSION.branch.id,
      name: 'Main shop',
      archived: false,
      inclusivePaise: { current: 600_000, previous: 180_000 },
      bills: 5,
      profitPaise: 100_000,
    },
    {
      branchId: '00000000-0000-4000-8000-0000000000c2',
      name: 'Old shop',
      archived: true,
      inclusivePaise: { current: -30_000, previous: 0 },
      bills: 0,
      profitPaise: -10_000,
    },
  ],
};

function twoBranches(overrides: Record<string, FakeAnswer> = {}) {
  return fakeApi(
    { ...OWNER_SESSION, branchCount: 2 },
    {
      'GET /api/branches/picker': {
        body: [
          { id: OWNER_SESSION.branch.id, code: 'HO', name: 'Main shop' },
          { id: SECOND, code: 'S2', name: 'Second shop' },
        ],
      },
      'GET /api/dashboard/sales': { body: SALES },
      'GET /api/dashboard/branches': { body: BRANCHES },
      'GET /api/dashboard/layout': { body: { hidden: [] } },
      'GET /api/bills': { body: { bills: [], next: null } },
      ...overrides,
    },
  );
}

const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

test('shows every branch added up to begin with, when there are several', async () => {
  const api = twoBranches();
  renderAt('/');
  await card('Net sales');
  expect(
    api.fetchMock.mock.calls.some(([url]) => url === '/api/dashboard/sales?range=today&branch=all'),
  ).toBe(true);
  expect(await screen.findByRole('combobox', { name: 'Branch shown' })).toHaveValue('all');
});

test('puts the branches next to each other, and a press on one shows only that branch', async () => {
  const api = twoBranches();
  renderAt('/');
  const branches = await card('Branches');
  const second = await branches.findByRole('row', { name: /Second shop/ });
  expect(cellsOf(second)).toEqual(['₹20,000', 'Up 100%', '14', '₹3,000']);
  // An archived branch is in the sum, but there is nothing to switch to.
  const old = branches.getByRole('row', { name: /Old shop/ });
  expect(within(old).getByText('Archived')).toBeInTheDocument();
  expect(within(old).queryByRole('button')).toBeNull();

  await userEvent.click(within(second).getByRole('button', { name: 'Second shop' }));
  expect(screen.getByRole('combobox', { name: 'Branch shown' })).toHaveValue(SECOND);
  // One branch has nothing to stand next to.
  expect(screen.queryByRole('heading', { name: 'Branches' })).toBeNull();
  expect(api.sent('GET', `/api/dashboard/sales?range=today&branch=${SECOND}`)).toHaveLength(1);
});

test('leaves profit out of the branches too when the owner hid it', async () => {
  twoBranches({ 'GET /api/dashboard/layout': { body: { hidden: ['profit'] } } });
  renderAt('/');
  const second = await (await card('Branches')).findByRole('row', { name: /Second shop/ });
  expect(cellsOf(second)).toEqual(['₹20,000', 'Up 100%', '14']);
  expect(screen.queryByRole('columnheader', { name: 'Gross profit' })).toBeNull();
});

test('a shop with one branch hears nothing about branches', async () => {
  const api = dashboardApi();
  renderAt('/');
  await card('Net sales');
  await userEvent.click(screen.getByText('Widgets'));
  expect(screen.queryByText('Branches')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Branch shown' })).toBeNull();
  expect(api.fetchMock.mock.calls.some(([url]) => url.includes('/branches'))).toBe(false);
});

test('opens the bills behind the figure: the same days, at the same branches', async () => {
  const api = twoBranches();
  renderAt('/');
  const sales = await card('Net sales');
  await userEvent.click(await sales.findByRole('link', { name: 'See the bills' }));
  await vi.waitFor(() => {
    // The Bills page on its own would start at this counter's branch, and show another number.
    expect(api.fetchMock.mock.calls.map(([url]) => url)).toContain(
      '/api/bills?from=2026-11-18&to=2026-11-18&branch=all',
    );
  });
});

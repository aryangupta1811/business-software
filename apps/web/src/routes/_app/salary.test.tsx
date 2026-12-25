// The month's salaries and one person's salary (P2.4 design section 8; Module 05 #4, #16–#26).
import { formatPaise, type ActiveSession } from '@business-software/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { changeLanguage } from '../../i18n';
import { focusLikeABrowser } from '../../test/dialog-focus';
import { fakeApi, OWNER_SESSION, renderAt, STAFF_SESSION } from '../../test/fake-api';
import { LAST_MONTH, salaryRoutes, type FakeSalaryPerson } from '../../test/fake-salary';
import { OWNER_PASSWORD } from '../../test/fake-staff';

beforeEach(() => {
  focusLikeABrowser();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// Made-up ids, names and amounts. Rupee sums that hold for any length of month are used.
const MEENA: FakeSalaryPerson = {
  userId: '00000000-0000-4000-8000-0000000000a1',
  name: 'Meena Devi',
  monthly: 12_000,
  advancePaise: 200_000,
};
const RAJU: FakeSalaryPerson = {
  userId: '00000000-0000-4000-8000-0000000000a3',
  name: 'Raju Singh',
  monthly: null,
};
const SURESH: FakeSalaryPerson = {
  userId: '00000000-0000-4000-8000-0000000000a5',
  name: 'Suresh Kumar',
  monthly: 9_000,
  leftOn: `${LAST_MONTH}-28`,
  duePaise: 150_000,
};
const base = `/api/salary/people/${MEENA.userId}`;
const page = `/salary/${MEENA.userId}`;

const staffWith = (...permissions: ActiveSession['permissions']): ActiveSession => ({
  ...STAFF_SESSION,
  permissions: ['session.own', ...permissions],
});

function open(
  path: string,
  people: FakeSalaryPerson[] = [MEENA, RAJU, SURESH],
  session: ActiveSession = OWNER_SESSION,
) {
  const salary = salaryRoutes(people);
  const api = fakeApi(session, salary.routes);
  const history = renderAt(path);
  return { api, history, ...salary };
}

const nav = () => screen.getByRole('navigation', { name: 'Main' });
const slip = async () => within(await screen.findByRole('region', { name: /^Pay for/ }));
const dialog = async (name: RegExp) => within(await screen.findByRole('dialog', { name }));

// --- The month ----------------------------------------------------------------------------------

test('the month opens on last month with everyone, the three totals and what each one waits for', async () => {
  open('/salary');
  const meena = within(await screen.findByRole('row', { name: /Meena Devi/ }));
  // 12,000 less the 2,000 advance.
  expect(meena.getByText('₹10,000.00')).toBeInTheDocument();
  expect(meena.getByText('Ready to finalize')).toBeInTheDocument();
  const raju = within(screen.getByRole('row', { name: /Raju Singh/ }));
  expect(raju.getByText('Salary not set')).toBeInTheDocument();
  // Someone who left stays in the list with what is still to pay (05 #4).
  const suresh = within(screen.getByRole('row', { name: /Suresh Kumar/ }));
  expect(suresh.getByText(/^Left/)).toBeInTheDocument();
  expect(suresh.getByText('₹1,500.00')).toBeInTheDocument();

  const totals = within(screen.getByLabelText('This month in short'));
  expect(totals.getAllByRole('definition').map((one) => one.textContent)).toEqual([
    '₹1,500',
    '₹2,000',
    '3',
  ]);
});

test('the next month stops at this one, and a person opens on the month shown', async () => {
  const { history } = open('/salary');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('link', { name: 'Meena Devi' }));
  expect(history.location.pathname).toBe(page);
  expect(history.location.search).toContain(LAST_MONTH);
  await user.click(await screen.findByRole('link', { name: 'All salaries' }));
  await user.click(await screen.findByRole('button', { name: 'Next month' }));
  expect(await screen.findByRole('button', { name: 'Next month' })).toBeDisabled();
});

// --- One person ---------------------------------------------------------------------------------

test('a slip adds up line by line, and finalizing sends the amount that was shown', async () => {
  const { api } = open(page);
  const user = userEvent.setup();
  const card = await slip();
  expect(card.getByRole('row', { name: /Basic/ })).toHaveTextContent('₹12,000.00');
  expect(card.getByRole('row', { name: /Advance taken off/ })).toHaveTextContent('−₹2,000.00');
  expect(card.getByTestId('payable')).toHaveTextContent('₹10,000.00');

  await user.click(card.getByRole('button', { name: /^Finalize/ }));
  const box = await dialog(/^Finalize/);
  expect(box.getByText('₹10,000 will be owed to Meena Devi.')).toBeInTheDocument();
  await user.click(box.getByRole('button', { name: 'Finalize' }));

  expect(await screen.findByText(/is finalized\.$/)).toBeInTheDocument();
  expect(api.sent('POST', `${base}/months/${LAST_MONTH}/finalize`)[0]?.body).toMatchObject({
    payablePaise: 1_000_000,
  });
  const after = await slip();
  expect(await after.findByText('₹10,000 of this is still to be paid.')).toBeInTheDocument();
  // A finalized month has nothing left to change: only its slip to download.
  expect(after.getAllByRole('button').map((one) => one.textContent)).toEqual([
    expect.stringMatching(/^Download PDF/),
  ]);
});

test('a month that changed meanwhile is refused with the reason, and the page shows it again', async () => {
  const { state } = open(page);
  const user = userEvent.setup();
  const card = await slip();
  await user.click(card.getByRole('button', { name: /^Finalize/ }));
  const box = await dialog(/^Finalize/);
  const meena = state[0];
  if (meena !== undefined) meena.absent = 28;
  await user.click(box.getByRole('button', { name: 'Finalize' }));
  expect(await box.findByRole('alert')).toHaveTextContent('The figures changed');
  await user.click(box.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('row', { name: /Less days absent/ })).toBeInTheDocument();
});

test('Alt+P pays all that is due from the keyboard; part of it leaves the rest', async () => {
  const { api } = open(page, [{ ...MEENA, advancePaise: 0, duePaise: 1_000_000 }]);
  const user = userEvent.setup();
  await slip();
  await user.keyboard('{Alt>}p{/Alt}');
  const box = await dialog(/^Pay Meena Devi/);
  const amount = box.getByLabelText('Amount (₹)');
  expect(amount).toHaveValue('10000');
  expect(amount).toHaveFocus();
  await user.keyboard('4000{Enter}');
  expect(await screen.findByText('Payment of ₹4,000 saved.')).toBeInTheDocument();
  expect(api.sent('POST', `${base}/payments`)[0]?.body).toMatchObject({
    amountPaise: 400_000,
    mode: 'cash',
  });
  expect(await screen.findByRole('row', { name: /Salary paid, Cash/ })).toHaveTextContent(
    '−₹4,000.00',
  );
});

test('paying more than is due is refused with what is left', async () => {
  open(page, [{ ...MEENA, duePaise: 50_000 }]);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Pay salary/ }));
  const box = await dialog(/^Pay/);
  await user.keyboard('600{Enter}');
  expect(await box.findByRole('alert')).toHaveTextContent('Only ₹500 is still to be paid.');
});

test('a retry after a lost answer keeps its request key; another amount gets a new one', async () => {
  const { api, routes } = open(page);
  const user = userEvent.setup();
  const advances = `POST ${base}/advances`;
  const real = routes[advances];
  routes[advances] = { fail: true };
  await slip();
  await user.keyboard('{Alt>}a{/Alt}');
  const box = await dialog(/^Advance for/);
  await user.keyboard('500{Enter}');
  expect(await box.findByRole('alert')).toHaveTextContent('No connection.');
  await user.click(box.getByRole('button', { name: 'Save advance' }));
  await waitFor(() => {
    expect(api.sent('POST', `${base}/advances`)).toHaveLength(2);
  });
  if (real !== undefined) routes[advances] = real;
  const amount = box.getByLabelText('Amount (₹)');
  await user.clear(amount);
  await user.type(amount, '5000');
  await user.click(box.getByRole('button', { name: 'Save advance' }));
  expect(await screen.findByText(/^Advance of ₹5,000 saved/)).toBeInTheDocument();
  const keys = api
    .sent('POST', `${base}/advances`)
    .map(({ body }) => (body as { requestKey: string }).requestKey);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

test('a deduction needs an amount and a reason, comes off the pay, and can be removed again', async () => {
  const { api } = open(page, [{ ...MEENA, advancePaise: 0 }]);
  const user = userEvent.setup();
  const card = await slip();
  await user.click(card.getByRole('button', { name: 'Add bonus or deduction' }));
  const box = await dialog(/^Bonus, deduction or fine/);
  await user.selectOptions(box.getByLabelText('What is it'), 'Deduction');
  await user.click(box.getByRole('button', { name: 'Add' }));
  expect(box.getByText('Fill this in')).toBeInTheDocument();
  expect(api.sent('POST', `${base}/adjustments`)).toHaveLength(0);
  await user.type(box.getByLabelText('Amount (₹)'), '250');
  await user.type(box.getByLabelText('Reason'), 'Broken glass{Enter}');
  const line = await screen.findByRole('row', { name: /Broken glass/ });
  expect(line).toHaveTextContent('−₹250.00');
  expect(screen.getByTestId('payable')).toHaveTextContent('₹11,750.00');
  await user.click(screen.getByRole('button', { name: 'Remove: Broken glass' }));
  await waitFor(() => {
    expect(screen.getByTestId('payable')).toHaveTextContent('₹12,000.00');
  });
});

test('the legal warnings show and do not stop the month (05 #21)', async () => {
  open(page, [
    {
      ...MEENA,
      advancePaise: 0,
      adjustments: [
        {
          id: '00000000-0000-4000-8000-0000000000e1',
          kind: 'fine',
          amountPaise: 700_000,
          reason: 'Made-up reason',
        },
      ],
    },
  ]);
  const card = await slip();
  expect(card.getByText(/^More than half of this pay/)).toBeInTheDocument();
  expect(card.getByText(/^Fines are above 3%/)).toBeInTheDocument();
  expect(card.getByRole('button', { name: /^Finalize/ })).toBeInTheDocument();
});

test('with no salary set the page says so and offers the month itself as the start', async () => {
  open(`/salary/${RAJU.userId}`);
  const user = userEvent.setup();
  expect(await screen.findByText(/^Set a salary for this month below/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Finalize/ })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Set salary' }));
  const box = await dialog(/^Salary for Raju Singh/);
  expect(box.getByLabelText('Starts from the 1st of')).toHaveValue(LAST_MONTH);
});

test('the owner sets how the advance comes back, and the pay follows (05 #21)', async () => {
  const { api } = open(page);
  const user = userEvent.setup();
  expect(await screen.findByText("All at once, at most 50% of a month's pay")).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Change' }));
  const box = await dialog(/^How the advance comes back/);
  const cap = box.getByLabelText("Most to take from a month's pay (%)");
  await user.type(box.getByLabelText('Amount a month (₹)'), '500');
  await user.clear(cap);
  await user.type(cap, '101{Enter}');
  expect(box.getByText('Enter a whole number from 1 to 100')).toBeInTheDocument();
  await user.clear(cap);
  await user.type(cap, '40{Enter}');
  expect(await screen.findByText('₹500 a month, at most 40% of the pay')).toBeInTheDocument();
  expect(api.sent('PUT', `${base}/recovery`)[0]?.body).toEqual({
    perMonthPaise: 50_000,
    capPercent: 40,
  });
  await waitFor(() => {
    expect(screen.getByTestId('payable')).toHaveTextContent('₹11,500.00');
  });
});

test('a write-off asks for a reason and the owner’s password (05 #4)', async () => {
  const { api } = open(page);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Write off' }));
  const box = await dialog(/^Write off the advance/);
  const reason = box.getByLabelText('Reason');
  await user.type(box.getByLabelText("Owner's password"), `${OWNER_PASSWORD}{Enter}`);
  expect(await box.findByText('Fill this in')).toBeInTheDocument();
  expect(api.sent('POST', `${base}/write-off`)).toHaveLength(0);
  await user.type(reason, 'Left the city');
  await user.type(box.getByLabelText("Owner's password"), `${OWNER_PASSWORD}{Enter}`);
  expect(await screen.findByText('₹2,000 of the advance written off.')).toBeInTheDocument();
  expect(await screen.findByRole('row', { name: /Advance written off/ })).toHaveTextContent(
    'Left the city',
  );
});

test('the owner reverses an advance typed by mistake; the line stays, struck through', async () => {
  open(page, [{ ...MEENA, advancePaise: 0 }]);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Give advance/ }));
  await dialog(/^Advance for/);
  await user.keyboard('300{Enter}');
  await user.click(await screen.findByRole('button', { name: /^Reverse: Advance given, Cash/ }));
  const box = await dialog(/^Reverse this entry/);
  await user.type(box.getByLabelText('Reason'), 'Typed twice');
  await user.type(box.getByLabelText("Owner's password"), `${OWNER_PASSWORD}{Enter}`);
  expect(await screen.findByText('Entry reversed.')).toBeInTheDocument();
  expect(await screen.findByText('Reversed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Reverse:/ })).toBeNull();
});

test('a refusal keeps its own words behind the owner’s password', async () => {
  const { routes } = open(page);
  const user = userEvent.setup();
  routes[`POST ${base}/write-off`] = {
    status: 422,
    body: { code: 'more_than_advance', availablePaise: 10_000 },
  };
  await user.click(await screen.findByRole('button', { name: 'Write off' }));
  const box = await dialog(/^Write off the advance/);
  await user.type(box.getByLabelText('Reason'), 'Made-up reason');
  await user.type(box.getByLabelText("Owner's password"), `${OWNER_PASSWORD}{Enter}`);
  expect(await box.findByText(`Only ₹100 of the advance is left.`)).toBeInTheDocument();
});

test('someone who left opens on their final settlement, which takes the whole advance', async () => {
  open(`/salary/${SURESH.userId}`, [{ ...SURESH, advancePaise: 700_000 }]);
  const card = await slip();
  expect(card.getByText('Final settlement')).toBeInTheDocument();
  // More than half, which a normal month never takes.
  expect(card.getByRole('row', { name: /Advance taken off/ })).toHaveTextContent('−₹7,000.00');
  expect(screen.queryByRole('button', { name: /^Give advance/ })).toBeNull();
});

// --- Who sees what (05 #25, #26) ------------------------------------------------------------------

test('a login without the switch has "My salary" only, with finalized months and nothing to press', async () => {
  const me = { ...MEENA, userId: STAFF_SESSION.user.id, name: 'Meena', duePaise: 0 };
  const { api, state } = open('/', [me, RAJU], staffWith());
  const user = userEvent.setup();
  expect(
    within(await screen.findByRole('navigation', { name: 'Main' })).queryByRole('link', {
      name: /^Salary/,
    }),
  ).toBeNull();
  await user.click(within(nav()).getByRole('link', { name: 'My salary' }));
  expect(
    await screen.findByText('Your salary shows here once the month is finalized.'),
  ).toBeInTheDocument();
  expect(state[0]?.slips).toHaveLength(0);
  for (const name of [/^Give advance/, /^Pay salary/, 'Change', 'Write off', /^Finalize/]) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  // Nothing asks for the month everyone is in, or for the salary history.
  expect(
    api.fetchMock.mock.calls.filter(([url]) => /salary\/months|salary-rates/.test(url)),
  ).toEqual([]);
});

test('the salary list is closed to a login without the switch, by address and by Alt+Y', async () => {
  const { api, history } = open('/salary', [MEENA], staffWith());
  expect(await screen.findByText("You can't open this page")).toBeInTheDocument();
  await userEvent.click(within(nav()).getByRole('link', { name: 'My salary' }));
  await userEvent.keyboard('{Alt>}y{/Alt}');
  expect(history.location.pathname).toBe(`/salary/${STAFF_SESSION.user.id}`);
  expect(api.fetchMock.mock.calls.filter(([url]) => url.includes('salary/months'))).toEqual([]);
});

test('a manager who may see but not pay gets no buttons; and none on their own salary', async () => {
  open(page, [MEENA], staffWith('salary.view'));
  await slip();
  for (const name of [
    /^Give advance/,
    /^Finalize/,
    'Add bonus or deduction',
    'Change',
    'Set salary',
    'Change salary',
  ]) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
});

test('nobody pays or raises themselves', async () => {
  const me = { ...MEENA, userId: STAFF_SESSION.user.id, duePaise: 100_000 };
  open(
    `/salary/${me.userId}`,
    [me],
    staffWith('salary.view', 'salary.set', 'salary.advance', 'salary.pay'),
  );
  await slip();
  for (const name of [
    /^Give advance/,
    /^Pay salary/,
    /^Finalize/,
    'Add bonus or deduction',
    'Change salary',
  ]) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
});

test('Alt+Y opens Salary, and the screens speak Hindi', async () => {
  const { history } = open('/');
  await screen.findByRole('navigation', { name: 'Main' });
  await userEvent.keyboard('{Alt>}y{/Alt}');
  await waitFor(() => {
    expect(history.location.pathname).toBe('/salary');
  });
  await screen.findByRole('row', { name: /Meena Devi/ });
  await changeLanguage('hi');
  try {
    expect(await screen.findByRole('button', { name: 'पिछला महीना' })).toBeInTheDocument();
    expect(screen.queryByText('Ready to finalize')).toBeNull();
    expect(screen.getByText(formatPaise(1_000_000))).toBeInTheDocument();
  } finally {
    await changeLanguage('en');
  }
});

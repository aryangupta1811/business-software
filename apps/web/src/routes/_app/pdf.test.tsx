// Download PDF where the screens have it (P1.15 PR 2, P2.5; `02` #30, `03` #14, `05` #24). How it waits, and what it
// says when it can't, is in printing/use-pdf.test.ts.
import { sampleBill } from '@business-software/print';
import { businessDate, type BillListItem, type UdhaarLedgerView } from '@business-software/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { changeLanguage } from '../../i18n';
import {
  fakeApi,
  OWNER_SESSION,
  renderAt,
  STAFF_SESSION,
  type FakeAnswer,
} from '../../test/fake-api';
import { LAST_MONTH, salaryRoutes } from '../../test/fake-salary';

beforeEach(() => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:made-up', revokeObjectURL: vi.fn() }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await changeLanguage('en');
});

// Made-up ids, names and numbers.
const today = businessDate(new Date());
const BILL = '00000000-0000-4000-8000-0000000000b2';
const NOTE = '00000000-0000-4000-8000-0000000000c7';
const MEENA = '00000000-0000-4000-8000-0000000000c1';

const row: BillListItem = {
  id: BILL,
  number: 'ABC/26-27/42',
  document: 'tax_invoice',
  businessDate: today,
  createdAt: '2026-11-24T08:35:00.000Z',
  grandTotalPaise: 46_600,
  branchId: OWNER_SESSION.branch.id,
  branchCode: 'HO',
  customerName: 'Meena Devi',
  customerPhone: '9876543210',
  paymentModes: ['cash'],
  cancelled: false,
  returned: 'part',
};

/** The two routes of a PDF that is already made. */
const pdf = (path: string): Record<string, FakeAnswer> => ({
  [`POST ${path}`]: { body: { id: 'd1', status: 'ready' } },
  [`GET ${path}/d1`]: { body: '%PDF' },
});

describe('on the Bills page', () => {
  const bills = {
    'GET /api/bills': { body: { bills: [row], next: null } },
    [`GET /api/bills/${BILL}`]: {
      body: {
        ...sampleBill(),
        id: BILL,
        creditNotes: [{ id: NOTE, number: 'ABC/26-27/C1', businessDate: today, refundPaise: 100 }],
      },
    },
  };

  test('Alt+D downloads the picked bill', async () => {
    const user = userEvent.setup();
    const path = `/api/bills/${BILL}/pdf`;
    const api = fakeApi(OWNER_SESSION, { ...bills, ...pdf(path) });
    renderAt('/bills');
    const toolbar = await screen.findByRole('toolbar');
    expect(within(toolbar).getByRole('button', { name: 'Download PDF' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+D',
    );
    await user.keyboard('{Alt>}d{/Alt}');
    expect(await within(toolbar).findByText('The PDF is in your downloads.')).toBeInTheDocument();
    expect(api.sent('POST', path)).toHaveLength(1);
  });

  test('a credit note has its own', async () => {
    const user = userEvent.setup();
    const path = `/api/credit-notes/${NOTE}/pdf`;
    const api = fakeApi(OWNER_SESSION, { ...bills, ...pdf(path) });
    renderAt('/bills');
    await user.click(
      await screen.findByRole('button', { name: 'Download PDF, credit note ABC/26-27/C1' }),
    );
    expect(await screen.findByText('The PDF is in your downloads.')).toBeInTheDocument();
    expect(api.sent('POST', path)).toHaveLength(1);
  });
});

describe("a customer's statement", () => {
  const ledger = (phone: string | null): UdhaarLedgerView => ({
    customerId: MEENA,
    customer: {
      id: MEENA,
      name: 'Meena Devi',
      phone,
      gstin: null,
      legalName: null,
      address: null,
      pinCode: null,
      stateCode: null,
      creditLimitPaise: null,
      dueDays: 30,
      version: 1,
    },
    balancePaise: 0,
    creditLimitPaise: null,
    dueDays: 30,
    entries: [],
    next: null,
    unpaid: [],
  });
  const path = `/api/udhaar/customers/${MEENA}/statement`;
  const open = async (user: ReturnType<typeof userEvent.setup>, phone: string | null) => {
    const api = fakeApi(OWNER_SESSION, {
      [`GET /api/udhaar/customers/${MEENA}`]: { body: ledger(phone) },
      ...pdf(path),
    });
    renderAt(`/customers/${MEENA}`);
    await user.click(await screen.findByRole('button', { name: 'Statement' }));
    return { api, dialog: within(await screen.findByRole('dialog')) };
  };

  test('asks for the days picked and downloads the PDF', async () => {
    const user = userEvent.setup();
    const { api, dialog } = await open(user, '9876543210');
    expect(dialog.getByLabelText('To')).toHaveValue(today);
    const from = dialog.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2026-11-01');
    await user.click(dialog.getByRole('button', { name: 'Download PDF' }));
    expect(await dialog.findByText('The PDF is in your downloads.')).toBeInTheDocument();
    expect(api.sent('POST', path)[0]?.body).toEqual({ from: '2026-11-01', to: today });
  });

  test('refuses days out of order before asking', async () => {
    const user = userEvent.setup();
    const { api, dialog } = await open(user, '9876543210');
    const to = dialog.getByLabelText('To');
    await user.clear(to);
    await user.type(to, '2020-01-01');
    await user.click(dialog.getByRole('button', { name: 'Download PDF' }));
    expect(dialog.getByText('Pick two days in order, up to today')).toBeInTheDocument();
    expect(api.sent('POST', path)).toEqual([]);
  });

  test('Send on WhatsApp opens the chat, with words that say to attach the file', async () => {
    const user = userEvent.setup();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { dialog } = await open(user, '9876543210');
    expect(dialog.getByText(/download the PDF, then open WhatsApp/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Send on WhatsApp' }));
    const [base, text] = String(opened.mock.calls[0]?.[0]).split('?text=');
    expect(base).toBe('https://wa.me/919876543210');
    expect(decodeURIComponent(text ?? '')).toMatch(
      /^Hello Meena Devi, this is Sharma Medical\. Here is your udhaar statement from 1 .* to .*\. Thank you\.$/,
    );
  });

  test('a customer with no phone gets the PDF only', async () => {
    const user = userEvent.setup();
    const { dialog } = await open(user, null);
    expect(dialog.getByRole('button', { name: 'Send on WhatsApp' })).toBeDisabled();
    expect(dialog.getByText(/no phone number/)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
  });

  test('speaks Hindi', async () => {
    fakeApi(OWNER_SESSION, {
      [`GET /api/udhaar/customers/${MEENA}`]: { body: ledger('9876543210') },
    });
    await changeLanguage('hi');
    renderAt(`/customers/${MEENA}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'उधार का हिसाब' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'PDF डाउनलोड करें' })).toBeInTheDocument();
    });
  });
});

describe('a salary slip', () => {
  const me = { userId: STAFF_SESSION.user.id, name: 'Meena', monthly: 12_000 };
  const person = `/api/salary/people/${me.userId}`;
  const finalize = async (salary: ReturnType<typeof salaryRoutes>) => {
    const route = salary.routes[`POST ${person}/months/${LAST_MONTH}/finalize`];
    if (typeof route !== 'function') throw new Error('no route to finalize with');
    const answer = await Promise.resolve(route({ payablePaise: 1_200_000 }, ''));
    return (answer.body as { id: string }).id;
  };

  test('is there once the month is finalized, for the person themselves too', async () => {
    const user = userEvent.setup();
    const salary = salaryRoutes([me]);
    const path = `/api/salary/slips/${await finalize(salary)}/pdf`;
    const api = fakeApi(
      { ...STAFF_SESSION, permissions: ['session.own'] },
      { ...salary.routes, ...pdf(path) },
    );
    renderAt(`/salary/${me.userId}`);
    const slip = within(await screen.findByRole('region', { name: /^Pay for/ }));
    expect(slip.getByRole('button', { name: 'Download PDF' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+D',
    );
    await user.keyboard('{Alt>}d{/Alt}');
    expect(await slip.findByText('The PDF is in your downloads.')).toBeInTheDocument();
    expect(api.sent('POST', path)).toHaveLength(1);
  });

  test('is not there for a month that can still change', async () => {
    fakeApi(OWNER_SESSION, salaryRoutes([me]).routes);
    renderAt(`/salary/${me.userId}`);
    const slip = within(await screen.findByRole('region', { name: /^Pay for/ }));
    expect(slip.queryByRole('button', { name: 'Download PDF' })).toBeNull();
  });
});

import type { PurchaseView } from '@business-software/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fakeApi, OWNER_SESSION, renderAt, STAFF_SESSION } from '../../test/fake-api';
import {
  GUPTA,
  ITEMS_CONTEXT,
  listItem,
  PURCHASE,
  PURCHASE_ID,
  SOAP,
} from '../../test/fake-purchases';

afterEach(() => {
  vi.unstubAllGlobals();
});

const LIST = 'GET /api/purchases';
const ONE = `GET /api/purchases/${PURCHASE_ID}`;
const CANCEL = `POST /api/purchases/${PURCHASE_ID}/cancel`;
const OTHER = '00000000-0000-4000-8000-0000000000f2';

const CANCELLED: PurchaseView = {
  ...PURCHASE,
  cancelled: true,
  cancelBlock: 'already_cancelled',
  cancellation: {
    businessDate: '2026-12-25',
    cancelledAt: '2026-12-25T09:00:00.000Z',
    cancelledBy: 'Ravi Sharma',
    reason: 'Entered twice',
    belowZero: [{ itemName: SOAP.name, unit: 'piece', balanceThousandths: -3_000 }],
  },
};

/** The addresses the list was asked at. */
const asked = (api: ReturnType<typeof fakeApi>) =>
  api.fetchMock.mock.calls.map(([url]) => url).filter((url) => /^\/api\/purchases(\?|$)/.test(url));

describe('the list', () => {
  test('shows the total, what is on credit until when, and which are cancelled', async () => {
    fakeApi(OWNER_SESSION, {
      [LIST]: {
        body: {
          purchases: [
            listItem(),
            listItem({ id: OTHER, billNumber: '77', cancelled: true, unpaidPaise: 9_900 }),
            listItem({ id: SOAP.id, billNumber: '78', unpaidPaise: 0, dueDate: null }),
          ],
          next: null,
        },
      },
    });
    renderAt('/purchases');
    const [, first, second, third] = await screen.findAllByRole('row');
    expect(first).toHaveTextContent(
      /Gupta TradersBill 1182.*24 Dec 2026.*stock in 25 Dec 2026.*₹1,357\.00.*₹857\.00.*due 23 Jan 2027/,
    );
    expect(second).toHaveTextContent('Cancelled');
    expect(second).not.toHaveTextContent('₹99.00');
    expect(third).toHaveTextContent('Paid');
    expect(screen.getAllByRole('link', { name: 'Gupta Traders' })[0]).toHaveAttribute(
      'href',
      `/purchases/${PURCHASE_ID}`,
    );
  });

  test('the search, the supplier, the dates and "show more" reach the API', async () => {
    const user = userEvent.setup();
    const api = fakeApi(OWNER_SESSION, {
      [LIST]: (_, url) => ({
        body: url.includes('after=')
          ? { purchases: [listItem({ id: OTHER, billNumber: '99' })], next: null }
          : { purchases: [listItem()], next: PURCHASE_ID },
      }),
      'GET /api/suppliers': { body: [GUPTA] },
    });
    renderAt('/purchases');
    await user.click(await screen.findByRole('button', { name: 'Show more purchases' }));
    expect(await screen.findByText('Bill 99')).toBeInTheDocument();
    expect(asked(api)).toEqual(['/api/purchases', `/api/purchases?after=${PURCHASE_ID}`]);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: ' 1182 ' },
    });
    await user.click(screen.getByRole('combobox', { name: 'Supplier' }));
    await user.click(await screen.findByRole('option', { name: /Gupta/ }));
    fireEvent.change(screen.getByLabelText('Bill date from'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-31' } });
    await waitFor(() => {
      expect(asked(api).at(-1)).toBe(
        `/api/purchases?q=1182&supplier=${GUPTA.id}&from=2026-12-01&to=2026-12-31`,
      );
    });
  });

  test('dates the wrong way round are said, and not asked for', async () => {
    const api = fakeApi(OWNER_SESSION, { [LIST]: { body: { purchases: [], next: null } } });
    renderAt('/purchases');
    fireEvent.change(await screen.findByLabelText('To'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Bill date from'), { target: { value: '2026-12-31' } });
    expect(screen.getByLabelText('To')).toHaveAccessibleDescription(
      'Must not be before the first date',
    );
    expect(asked(api).some((url) => url.includes('from=2026-12-31'))).toBe(false);
  });

  test('empty says what to do; a search without results offers to clear it', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, { [LIST]: { body: { purchases: [], next: null } } });
    renderAt('/purchases');
    expect(await screen.findByText('No purchases yet')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /New purchase/ })).toHaveLength(2);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'nothing' },
    });
    await user.click(await screen.findByRole('button', { name: 'Clear the filters' }));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('');
  });

  test('the way in: the sidebar and Alt+S, and Alt+N from the list; both need the switch', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, {
      [LIST]: { body: { purchases: [], next: null } },
      'GET /api/items/context': { body: ITEMS_CONTEXT },
      'GET /api/suppliers': { body: [] },
    });
    const history = renderAt('/');
    expect(await screen.findByRole('link', { name: 'Purchases' })).toBeInTheDocument();
    await user.keyboard('{Alt>}s{/Alt}');
    await waitFor(() => {
      expect(history.location.pathname).toBe('/purchases');
    });
    await screen.findByText('No purchases yet');
    await user.keyboard('{Alt>}n{/Alt}');
    await waitFor(() => {
      expect(history.location.pathname).toBe('/purchases/new');
    });
  });

  test('staff without purchases.enter have no entry, no shortcut and no page', async () => {
    const user = userEvent.setup();
    fakeApi(STAFF_SESSION);
    const history = renderAt('/purchases');
    expect(await screen.findByText(/You can't open this page/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Purchases' })).not.toBeInTheDocument();
    history.push('/');
    await user.keyboard('{Alt>}s{/Alt}');
    expect(history.location.pathname).toBe('/');
  });
});

describe('one purchase', () => {
  test('shows everything on the entry', async () => {
    fakeApi(OWNER_SESSION, { [ONE]: { body: PURCHASE } });
    renderAt(`/purchases/${PURCHASE_ID}`);
    const line = await screen.findByRole('row', { name: /Neem Soap/ });
    expect(line).toHaveTextContent(
      /₹100\.00 per stock unit.*10 piece.*1.*₹110\.00.*18%.*₹1,298\.00/,
    );
    expect(screen.getByRole('row', { name: /Other charges/ })).toHaveTextContent('₹59.00');
    expect(screen.getByText(GUPTA.gstin ?? '')).toBeInTheDocument();
    expect(screen.getByText('Entered by Ravi Sharma · HO')).toBeInTheDocument();
    expect(screen.getByText('due 23 Jan 2027')).toBeInTheDocument();
    expect(screen.getByText('₹857.00')).toBeInTheDocument();
    expect(screen.getAllByText('₹103.50')).toHaveLength(2);
  });

  test('one that isn’t there says so', async () => {
    fakeApi(OWNER_SESSION, { [ONE]: { status: 404, body: { code: 'not_found' } } });
    renderAt(`/purchases/${PURCHASE_ID}`);
    expect(await screen.findByText("This purchase can't be found")).toBeInTheDocument();
  });

  async function openCancel(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Cancel purchase' }));
    return within(await screen.findByRole('dialog', { name: 'Cancel this purchase?' }));
  }

  test('cancelling explains, needs a reason, and then lists what went below zero', async () => {
    const user = userEvent.setup();
    let body: PurchaseView = PURCHASE;
    const api = fakeApi(OWNER_SESSION, {
      [ONE]: () => ({ body }),
      [CANCEL]: () => {
        body = CANCELLED;
        return { status: 201, body };
      },
    });
    renderAt(`/purchases/${PURCHASE_ID}`);
    const dialog = await openCancel(user);
    expect(dialog.getByText(/stock it added goes back out/)).toBeInTheDocument();
    expect(dialog.getByText(/average cost of its items is corrected/)).toBeInTheDocument();
    expect(dialog.getByText(/Profit on bills already made doesn't change/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel purchase' }));
    const reason = dialog.getByLabelText('Why is it being cancelled?');
    expect(reason).toHaveFocus();
    expect(reason).toBeInvalid();
    expect(api.sent('POST', `/api/purchases/${PURCHASE_ID}/cancel`)).toHaveLength(0);

    fireEvent.change(reason, { target: { value: 'Entered twice' } });
    await user.click(dialog.getByRole('button', { name: 'Cancel purchase' }));
    expect(await screen.findByText('These items went below zero')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Neem Soap-3 piece');
    // Nothing is owed on a bill that never was.
    expect(screen.queryByText(/^due /)).not.toBeInTheDocument();
    expect(screen.getByText('Cancelled on 25 Dec 2026 by Ravi Sharma.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel purchase' })).not.toBeInTheDocument();
    const status = screen.getByText('These items went below zero').closest('[role="status"]');
    await waitFor(() => {
      expect(status).toHaveFocus();
    });
  });

  test('a scan while the box is open cancels nothing and leaves the reason alone', async () => {
    const user = userEvent.setup();
    const api = fakeApi(OWNER_SESSION, {
      [ONE]: { body: PURCHASE },
      [CANCEL]: { body: CANCELLED },
    });
    renderAt(`/purchases/${PURCHASE_ID}`);
    const dialog = await openCancel(user);
    const reason = dialog.getByLabelText<HTMLInputElement>('Why is it being cancelled?');
    fireEvent.change(reason, { target: { value: 'Sent back' } });
    let at = 500_000;
    for (const target of [reason, dialog.getByRole('button', { name: 'Cancel purchase' })]) {
      act(() => {
        for (const key of [...Array.from('8901234567890'), 'Enter']) {
          at += 5;
          const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
          Object.defineProperty(event, 'timeStamp', { value: at });
          const proceeds = target.dispatchEvent(event);
          // What the browser does next with a key nobody stopped.
          if (proceeds && key === 'Enter') target.click();
          if (proceeds && key !== 'Enter' && target === reason) {
            fireEvent.change(reason, { target: { value: reason.value + key } });
          }
        }
      });
      at += 10_000;
    }
    expect(reason).toHaveValue('Sent back');
    expect(api.sent('POST', `/api/purchases/${PURCHASE_ID}/cancel`)).toHaveLength(0);
  });

  test('a lost answer and a refusal are said, and trying again is the same request', async () => {
    const user = userEvent.setup();
    const answers = [
      { fail: true },
      { status: 409, body: { code: 'below_zero', itemId: SOAP.id } },
      { status: 409, body: { code: 'other_branch' } },
      { status: 404, body: { code: 'not_found' } },
    ];
    const api = fakeApi(OWNER_SESSION, {
      [ONE]: { body: PURCHASE },
      [CANCEL]: () => answers.shift() ?? { status: 500, body: {} },
    });
    renderAt(`/purchases/${PURCHASE_ID}`);
    const dialog = await openCancel(user);
    fireEvent.change(dialog.getByLabelText('Why is it being cancelled?'), {
      target: { value: 'Entered twice' },
    });
    for (const text of [
      /can't be cancelled twice/,
      /Neem Soap would go below zero/,
      /Only the branch/,
      /can't be found any more/,
    ]) {
      await user.click(dialog.getByRole('button', { name: 'Cancel purchase' }));
      expect(await dialog.findByText(text)).toBeInTheDocument();
    }
    const sent = api.sent('POST', `/api/purchases/${PURCHASE_ID}/cancel`).map(({ body }) => body);
    expect(sent).toHaveLength(4);
    for (const body of sent) expect(body).toEqual(sent[0]);
  });

  test('without the switch, or at another branch, there is no button', async () => {
    fakeApi(OWNER_SESSION, { [ONE]: { body: { ...PURCHASE, cancelBlock: 'other_branch' } } });
    renderAt(`/purchases/${PURCHASE_ID}`);
    expect(await screen.findByText(/Only the branch that entered it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel purchase' })).not.toBeInTheDocument();
  });

  test('staff who may only enter purchases can’t cancel one', async () => {
    fakeApi(
      { ...STAFF_SESSION, permissions: ['items.view', 'purchases.enter'] },
      { [ONE]: { body: PURCHASE } },
    );
    renderAt(`/purchases/${PURCHASE_ID}`);
    expect(await screen.findByRole('row', { name: /Neem Soap/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel purchase' })).not.toBeInTheDocument();
  });
});

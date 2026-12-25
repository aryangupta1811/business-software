// Cancelling a bill from the Bills page (P1.16; `02` #13, #35, #36; design section 8).
import { sampleBill } from '@business-software/print';
import {
  businessDate,
  type ActiveSession,
  type BillCancellationView,
  type BillDetailView,
  type BillListItem,
  type BillPaymentView,
} from '@business-software/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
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

vi.mock('../../printing/print-bill', () => ({ printBill: vi.fn(() => Promise.resolve()) }));

// The focus is part of this feature, and jsdom's stand-in for <dialog> (test/setup.ts) leaves it
// alone. A browser focuses the box's first field, and gives the focus back when it closes.
beforeEach(() => {
  let opener: Element | null = null;
  type Method = (this: HTMLDialogElement) => void;
  const showModal: Method = Reflect.get(HTMLDialogElement.prototype, 'showModal');
  const close: Method = Reflect.get(HTMLDialogElement.prototype, 'close');
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function show(
    this: HTMLDialogElement,
  ) {
    opener = document.activeElement;
    showModal.call(this);
    this.querySelector<HTMLElement>('input, button')?.focus();
  });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function shut(
    this: HTMLDialogElement,
  ) {
    const wasOpen = this.open;
    close.call(this);
    // Nothing in a closed box can keep the focus.
    if (!wasOpen) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (opener instanceof HTMLElement) opener.focus();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const today = businessDate(new Date());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Made-up bills.
const FIRST: BillListItem = {
  id: '00000000-0000-4000-8000-0000000000b2',
  number: 'ABC/26-27/42',
  document: 'tax_invoice',
  businessDate: today,
  createdAt: '2026-11-24T08:35:00.000Z',
  grandTotalPaise: 46_600,
  branchId: OWNER_SESSION.branch.id,
  branchCode: 'HO',
  customerName: 'Meena Devi',
  customerPhone: '9876543210',
  paymentModes: ['cash', 'upi', 'udhaar'],
  cancelled: false,
};
const SECOND: BillListItem = {
  ...FIRST,
  id: '00000000-0000-4000-8000-0000000000b1',
  number: 'ABC/26-27/41',
  customerName: null,
  customerPhone: null,
};

const paid = (mode: BillPaymentView['mode'], amountPaise: number): BillPaymentView => ({
  mode,
  amountPaise,
  tenderedPaise: null,
  reference: null,
});
const PAYMENTS = [paid('cash', 20_000), paid('upi', 10_000), paid('udhaar', 16_600)];

const CANCELLATION: BillCancellationView = {
  businessDate: '2026-12-25',
  cancelledAt: '2026-12-25T10:42:00.000Z',
  cancelledBy: 'Ravi Sharma',
  reason: 'Wrong item',
  handBack: [
    { mode: 'cash', amountPaise: 20_000 },
    { mode: 'upi', amountPaise: 10_000 },
  ],
  udhaarPaise: 16_600,
  advancePaise: 0,
};

const detailOf = (bill: BillListItem, extra: Partial<BillDetailView> = {}): BillDetailView => ({
  ...sampleBill(),
  id: bill.id,
  number: bill.number,
  businessDate: bill.businessDate,
  grandTotalPaise: bill.grandTotalPaise,
  payments: PAYMENTS,
  ...extra,
});

const CANCEL_PATH = `/api/bills/${FIRST.id}/cancel`;
const FAILS = (code: string, status = 409) => ({ status, body: { code } });

/** The page over a small pretend server: a successful cancel changes what the reads answer. */
function open(
  options: {
    session?: ActiveSession;
    detail?: Partial<BillDetailView>;
    first?: Partial<BillListItem>;
    /** What the cancel route answers, one per try; the last one repeats. */
    cancel?: FakeAnswer[];
    /** What the bill is after the first try, whatever that try answered. */
    after?: { row?: Partial<BillListItem>; detail?: Partial<BillDetailView> };
  } = {},
) {
  const answers = options.cancel ?? [{ status: 201, body: CANCELLATION }];
  let tries = 0;
  let row = { ...FIRST, ...options.first };
  let detail = detailOf(row, options.detail);
  const api = fakeApi(options.session ?? OWNER_SESSION, {
    'GET /api/bills': () => ({ body: { bills: [row, SECOND], next: null } }),
    [`GET /api/bills/${FIRST.id}`]: () => ({ body: detail }),
    [`GET /api/bills/${SECOND.id}`]: { body: detailOf(SECOND) },
    [`POST ${CANCEL_PATH}`]: () => {
      const answer = answers[Math.min(tries, answers.length - 1)] ?? {};
      tries += 1;
      const after =
        options.after ??
        (answer.status === 201
          ? {
              row: { cancelled: true },
              detail: { cancellation: CANCELLATION, cancelBlock: 'already_cancelled' as const },
            }
          : {});
      row = { ...row, ...after.row };
      detail = { ...detail, ...after.detail };
      return answer;
    },
  });
  renderAt('/bills');
  return api;
}

const cancelButton = () => screen.findByRole('button', { name: /^Cancel bill/ });
const enabledButton = async () => {
  const button = await cancelButton();
  await waitFor(() => {
    expect(button).toBeEnabled();
  });
  return button;
};
const box = () => screen.findByRole('dialog', { name: 'Cancel bill ABC/26-27/42?' });
const reasonField = () => screen.getByRole('textbox', { name: 'Why is it being cancelled?' });
const confirmButton = () => screen.getByRole('button', { name: 'Cancel this bill' });

/** The box open, with a reason typed. */
async function boxWithReason(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await enabledButton());
  await box();
  await user.type(reasonField(), 'Wrong item');
}

describe('before anything is cancelled', () => {
  test('the box names the bill and says what will happen', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await enabledButton());
    const dialog = await box();
    expect(dialog).toHaveTextContent('Meena Devi');
    expect(dialog).toHaveTextContent('Total ₹466.00');
    expect(dialog).toHaveTextContent('Any goods on the bill go back into stock.');
    expect(dialog).toHaveTextContent('You hand back ₹200.00 in cash and ₹100.00 by UPI.');
    expect(dialog).toHaveTextContent("₹166.00 comes off the customer's udhaar.");
    expect(dialog).not.toHaveTextContent('goes back to the customer');
    expect(dialog).toHaveTextContent("This can't be undone.");
    // A screen reader starts in the reason box, so what will happen is read with it.
    expect(reasonField()).toHaveFocus();
    expect(reasonField()).toHaveAccessibleDescription(/You hand back ₹200\.00 in cash/);
  });

  test('a bill all on udhaar has no money to hand back, and an advance it used goes back', async () => {
    const user = userEvent.setup();
    open({ detail: { payments: [paid('udhaar', 40_000), paid('advance', 6_600)] } });
    await user.click(await enabledButton());
    const dialog = await box();
    expect(dialog).toHaveTextContent('There is no money to hand back.');
    expect(dialog).toHaveTextContent("₹400.00 comes off the customer's udhaar.");
    expect(dialog).toHaveTextContent("₹66.00 goes back to the customer's advance.");
  });

  test('needs a reason', async () => {
    const user = userEvent.setup();
    const api = open();
    await user.click(await enabledButton());
    await box();
    await user.type(reasonField(), '   ');
    await user.click(confirmButton());
    expect(await screen.findByText('Fill this in')).toBeInTheDocument();
    expect(reasonField()).toHaveFocus();
    expect(api.sent('POST', CANCEL_PATH)).toHaveLength(0);
  });

  test("a scanner's Enter in the reason box never cancels the bill", async () => {
    const user = userEvent.setup();
    const api = open();
    await user.click(await enabledButton());
    await box();
    await user.type(reasonField(), '8901234567890{Enter}8901234567890{Enter}');
    expect(api.sent('POST', CANCEL_PATH)).toHaveLength(0);
    expect(await box()).toBeInTheDocument();
  });

  test('"Keep the bill" and Esc close it and send nothing', async () => {
    const user = userEvent.setup();
    const api = open();
    await boxWithReason(user);
    await user.click(screen.getByRole('button', { name: 'Keep the bill' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(await enabledButton());
    await box();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.sent('POST', CANCEL_PATH)).toHaveLength(0);
  });
});

describe('cancelling', () => {
  test('works from the keyboard alone, and says what to hand back', async () => {
    const user = userEvent.setup();
    const api = open();
    await enabledButton();
    await user.keyboard('{Alt>}g{/Alt}');
    await box();
    await user.keyboard('Wrong item');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Keep the bill' })).toHaveFocus();
    await user.tab();
    expect(confirmButton()).toHaveFocus();
    await user.keyboard('{Enter}');

    const notice = await screen.findByRole('status', { name: 'Bill ABC/26-27/42 is cancelled.' });
    expect(notice).toHaveTextContent('Hand back ₹200.00 in cash and ₹100.00 by UPI.');
    expect(notice).toHaveTextContent("₹166.00 is off the customer's udhaar.");
    expect(notice).not.toHaveTextContent('advance');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(notice).toHaveFocus();
    const [sent, ...more] = api.sent('POST', CANCEL_PATH);
    expect(more).toHaveLength(0);
    expect(sent?.body).toEqual({
      requestKey: expect.stringMatching(UUID) as unknown,
      reason: 'Wrong item',
    });
  });

  test('says when there is nothing to hand back', async () => {
    const user = userEvent.setup();
    open({
      cancel: [
        {
          status: 201,
          body: { ...CANCELLATION, handBack: [], udhaarPaise: 40_000, advancePaise: 6_600 },
        },
      ],
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    const notice = await screen.findByRole('status', { name: /is cancelled/ });
    expect(notice).toHaveTextContent('No money to hand back.');
    expect(notice).toHaveTextContent("₹400.00 is off the customer's udhaar.");
    expect(notice).toHaveTextContent("₹66.00 is back in the customer's advance.");
  });

  test('the list and the actions follow', async () => {
    const user = userEvent.setup();
    open();
    await boxWithReason(user);
    await user.click(confirmButton());
    const row = (await screen.findByRole('button', { name: 'ABC/26-27/42' })).closest('tr');
    if (row === null) throw new Error('The bill is in the table');
    expect(await within(row).findByText('Cancelled')).toBeInTheDocument();
    expect(within(row).getByText('₹466.00')).toHaveClass('line-through');
    expect(await cancelButton()).toBeDisabled();
    expect(screen.getByRole('button', { name: /Send on WhatsApp/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Print receipt/ })).toBeEnabled();
  });

  test('two clicks send one request', async () => {
    const user = userEvent.setup();
    let answer: () => void = () => undefined;
    const api = open({
      cancel: [
        {
          status: 201,
          body: CANCELLATION,
          wait: new Promise<void>((resolve) => {
            answer = resolve;
          }),
        },
      ],
    });
    await boxWithReason(user);
    const button = confirmButton();
    // Both in one go, before React draws the box again.
    act(() => {
      button.click();
      button.click();
    });
    const busy = await screen.findByRole('button', { name: 'Cancelling…' });
    fireEvent.click(busy);
    expect(screen.getByRole('button', { name: 'Keep the bill' })).toBeDisabled();
    answer();
    await screen.findByRole('status', { name: /is cancelled/ });
    expect(api.sent('POST', CANCEL_PATH)).toHaveLength(1);
  });

  test('still says what to hand back when Esc closed the box before the answer came', async () => {
    const user = userEvent.setup();
    let answer: () => void = () => undefined;
    open({
      cancel: [
        {
          status: 201,
          body: CANCELLATION,
          wait: new Promise<void>((resolve) => {
            answer = resolve;
          }),
        },
      ],
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    answer();
    expect(await screen.findByRole('status', { name: /is cancelled/ })).toHaveTextContent(
      'Hand back ₹200.00 in cash',
    );
  });
});

describe('when it fails', () => {
  test('a lost answer is asked again with the same key, and the reason is still there', async () => {
    const user = userEvent.setup();
    const api = open({ cancel: [{ fail: true }, { status: 201, body: CANCELLATION }] });
    await boxWithReason(user);
    await user.click(confirmButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No connection. The bill may already be cancelled',
    );
    expect(reasonField()).toHaveValue('Wrong item');
    expect(confirmButton()).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('status', { name: /is cancelled/ });
    const keys = api
      .sent('POST', CANCEL_PATH)
      .map(({ body }) => (body as { requestKey: string }).requestKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  test('closing the box after a lost answer reads the page again', async () => {
    const user = userEvent.setup();
    open({
      cancel: [{ fail: true }],
      after: {
        row: { cancelled: true },
        detail: { cancellation: CANCELLATION, cancelBlock: 'already_cancelled' },
      },
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Keep the bill' }));
    // It had gone through: the page now says so, with the money it meant.
    expect(await screen.findByText(/by Ravi Sharma\. Reason: Wrong item/)).toBeInTheDocument();
    expect(screen.getByText(/Refund: ₹200\.00 in cash and ₹100\.00 by UPI\./)).toBeInTheDocument();
  });

  test('so does an answer lost after Esc had already closed the box', async () => {
    const user = userEvent.setup();
    let lose: () => void = () => undefined;
    open({
      cancel: [
        {
          body: null,
          wait: new Promise<void>((_resolve, reject) => {
            lose = () => {
              reject(new TypeError('fetch failed'));
            };
          }),
        },
      ],
      after: {
        row: { cancelled: true },
        detail: { cancellation: CANCELLATION, cancelBlock: 'already_cancelled' },
      },
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    await user.keyboard('{Escape}');
    lose();
    expect(await screen.findByText(/by Ravi Sharma\. Reason: Wrong item/)).toBeInTheDocument();
  });

  test('every opening of the box has its own key', async () => {
    const user = userEvent.setup();
    const api = open({ cancel: [FAILS('server', 500)] });
    for (let opening = 0; opening < 2; opening += 1) {
      await boxWithReason(user);
      await user.click(confirmButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
      await user.click(screen.getByRole('button', { name: 'Keep the bill' }));
    }
    const keys = api
      .sent('POST', CANCEL_PATH)
      .map(({ body }) => (body as { requestKey: string }).requestKey);
    expect(new Set(keys).size).toBe(2);
  });

  test('a key the server knows from another bill is changed for the next try', async () => {
    const user = userEvent.setup();
    const api = open({ cancel: [FAILS('key_reused', 422), { status: 201, body: CANCELLATION }] });
    await boxWithReason(user);
    await user.click(confirmButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('mixed up with another bill');
    await user.click(confirmButton());
    await screen.findByRole('status', { name: /is cancelled/ });
    const keys = api
      .sent('POST', CANCEL_PATH)
      .map(({ body }) => (body as { requestKey: string }).requestKey);
    expect(keys[1]).not.toBe(keys[0]);
  });

  test.each([
    ['already_cancelled', 409, 'already cancelled, so nothing changed', 'पहले ही रद्द हो चुका था'],
    ['not_today', 409, 'The day has changed since this bill was made', 'दिन बदल गया है'],
    ['other_branch', 409, 'belongs to another branch, so it was not', 'दूसरी शाखा का है, इसलिए'],
    ['forbidden', 403, "This login can't cancel bills", 'यह लॉगिन बिल रद्द नहीं कर सकता'],
    ['not_found', 404, "can't be found from this login", 'इस लॉगिन से यह बिल नहीं मिला'],
  ])('%s says so in both languages and offers no second try', async (code, status, en, hi) => {
    const user = userEvent.setup();
    open({ cancel: [FAILS(code, status)] });
    await boxWithReason(user);
    await user.click(confirmButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(en);
    expect(reasonField()).toHaveValue('Wrong item');
    expect(screen.queryByRole('button', { name: 'Cancel this bill' })).not.toBeInTheDocument();
    expect(within(await box()).getByRole('button', { name: 'Close' })).toHaveFocus();
    await act(() => changeLanguage('hi'));
    expect(screen.getByRole('alert')).toHaveTextContent(hi);
  });

  test('after not_today the page is still there, with the button off and the reason beside it', async () => {
    const user = userEvent.setup();
    open({
      first: { businessDate: '2026-12-24' },
      cancel: [FAILS('not_today')],
      after: { detail: { cancelBlock: 'not_today' } },
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await cancelButton()).toBeDisabled();
    expect(
      screen.getByText(
        'This bill is from 24 Dec 2026. A bill can be cancelled only on the day it was made.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('toolbar')).toHaveFocus();
  });

  test('after already_cancelled the page shows who did it', async () => {
    const user = userEvent.setup();
    open({
      cancel: [FAILS('already_cancelled')],
      after: {
        row: { cancelled: true },
        detail: { cancellation: CANCELLATION, cancelBlock: 'already_cancelled' },
      },
    });
    await boxWithReason(user);
    await user.click(confirmButton());
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(
      await screen.findByText(/Cancelled on 25 Dec 2026 by Ravi Sharma\. Reason: Wrong item/),
    ).toBeInTheDocument();
    expect(await cancelButton()).toBeDisabled();
  });
});

describe('who and when', () => {
  test('staff without the switch see no button, and the key does nothing', async () => {
    const user = userEvent.setup();
    open({ session: STAFF_SESSION });
    await screen.findByText('ABC/26-27/42');
    await user.keyboard('{Alt>}g{/Alt}');
    expect(screen.queryByRole('button', { name: /^Cancel bill/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('staff with the switch can', async () => {
    open({
      session: { ...STAFF_SESSION, permissions: [...STAFF_SESSION.permissions, 'billing.cancel'] },
    });
    expect(await enabledButton()).toHaveAttribute('aria-keyshortcuts', 'Alt+G');
  });

  test.each([
    ['not_today', 'A bill can be cancelled only on the day it was made.'],
    ['other_branch', 'Only the branch that made it can cancel it.'],
  ] as const)('%s: the button and its key are off, and it says why', async (block, why) => {
    const user = userEvent.setup();
    open({ detail: { cancelBlock: block } });
    expect(await screen.findByText(new RegExp(why.replaceAll('.', String.raw`\.`)))).toBeVisible();
    const button = await cancelButton();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(new RegExp(why.replaceAll('.', String.raw`\.`)));
    await user.keyboard('{Alt>}g{/Alt}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a cancelled bill has a badge, no WhatsApp, and says who cancelled it, to staff too', async () => {
    const user = userEvent.setup();
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(null);
    open({
      session: STAFF_SESSION,
      first: { cancelled: true },
      detail: {
        cancellation: { ...CANCELLATION, cancelledBy: null },
        cancelBlock: 'already_cancelled',
      },
    });
    expect(
      await screen.findByText(/Cancelled on 25 Dec 2026\. Reason: Wrong item/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send on WhatsApp/ })).toBeDisabled();
    await user.keyboard('{Alt>}w{/Alt}');
    expect(openWindow).not.toHaveBeenCalled();
  });

  test('the key does nothing while another box is open', async () => {
    const user = userEvent.setup();
    open();
    await enabledButton();
    await user.keyboard('?');
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await user.keyboard('{Alt>}g{/Alt}');
    expect(screen.queryByText('What will happen')).not.toBeInTheDocument();
  });

  test('says so, and offers to try again, when it could not ask about the bill', async () => {
    const user = userEvent.setup();
    let working = false;
    fakeApi(OWNER_SESSION, {
      'GET /api/bills': { body: { bills: [FIRST], next: null } },
      [`GET /api/bills/${FIRST.id}`]: () =>
        working ? { body: detailOf(FIRST) } : FAILS('server', 500),
    });
    renderAt('/bills');
    expect(
      await screen.findByText("Couldn't check whether this bill can be cancelled."),
    ).toBeInTheDocument();
    expect(await cancelButton()).toBeDisabled();
    working = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await enabledButton();
  });

  test('picking another bill puts the last hand-back line away', async () => {
    const user = userEvent.setup();
    open();
    await boxWithReason(user);
    await user.click(confirmButton());
    await screen.findByRole('status', { name: /is cancelled/ });
    await user.click(screen.getByRole('button', { name: 'ABC/26-27/41' }));
    expect(screen.queryByRole('status', { name: /is cancelled/ })).not.toBeInTheDocument();
  });
});

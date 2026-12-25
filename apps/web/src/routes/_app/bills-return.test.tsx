// Taking goods back from the Bills page (P1.16; `02` #15, #37-#42; design section 8).
import { sampleBill, sampleCreditNote } from '@business-software/print';
import {
  businessDate,
  type ActiveSession,
  type BillDetailView,
  type BillListItem,
  type CreditNoteDraft,
  type CreditNoteView,
  type ReturnableLine,
  type ReturnOptionsView,
} from '@business-software/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { changeLanguage } from '../../i18n';
import { printCreditNote } from '../../printing/print-bill';
import { focusLikeABrowser } from '../../test/dialog-focus';
import {
  fakeApi,
  OWNER_SESSION,
  renderAt,
  STAFF_SESSION,
  type FakeAnswer,
} from '../../test/fake-api';

vi.mock('../../printing/print-bill', () => ({
  printBill: vi.fn(() => Promise.resolve()),
  printCreditNote: vi.fn(() => Promise.resolve()),
}));

beforeEach(focusLikeABrowser);

afterEach(() => {
  vi.mocked(printCreditNote).mockClear();
  vi.unstubAllGlobals();
});

const today = businessDate(new Date());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** No auto-print, so a test sees only the prints it asks for. */
const OWNER: ActiveSession = {
  ...OWNER_SESSION,
  printing: { receiptSize: 80, autoPrint: false },
};
const staffWith = (...added: ('billing.cancel' | 'billing.return')[]): ActiveSession => ({
  ...STAFF_SESSION,
  printing: OWNER.printing,
  permissions: [...STAFF_SESSION.permissions, ...added],
});

// Made-up bills.
const FIRST: BillListItem = {
  id: '00000000-0000-4000-8000-0000000000b2',
  number: 'ABC/26-27/42',
  document: 'tax_invoice',
  businessDate: today,
  createdAt: '2026-11-24T08:35:00.000Z',
  grandTotalPaise: 47_000,
  branchId: OWNER_SESSION.branch.id,
  branchCode: 'HO',
  customerName: 'Meena Devi',
  customerPhone: '9876543210',
  paymentModes: ['cash', 'udhaar'],
  cancelled: false,
  returned: 'none',
};
const SECOND: BillListItem = {
  ...FIRST,
  id: '00000000-0000-4000-8000-0000000000b1',
  number: 'ABC/26-27/41',
  customerName: null,
  customerPhone: null,
};

const line = (extra: Partial<ReturnableLine>): ReturnableLine => ({
  lineNo: 1,
  itemName: 'Notebook',
  itemHindiName: 'नोटबुक',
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
const NOTEBOOK = line({});
const RICE = line({
  lineNo: 2,
  itemName: 'Basmati rice',
  itemHindiName: null,
  unit: 'kg',
  quantityThousandths: 2_500,
  stockQuantity: 2_500,
  taxablePaise: 25_000,
});
const DELIVERY = line({
  lineNo: 3,
  itemName: 'Home delivery',
  itemHindiName: null,
  quantityThousandths: 1_000,
  stockQuantity: null,
  taxablePaise: 12_000,
});
const GONE = line({
  lineNo: 4,
  itemName: 'Pen',
  itemHindiName: null,
  quantityThousandths: 2_000,
  returnedThousandths: 2_000,
  taxablePaise: 0,
});

const OPTIONS: ReturnOptionsView = {
  billId: FIRST.id,
  billNumber: FIRST.number,
  block: null,
  lines: [NOTEBOOK, RICE, DELIVERY, GONE],
  billUdhaarPaise: 5_000,
  creditedUdhaarPaise: 0,
  balancePaise: 90_000,
  hasCustomer: true,
};

const NOTE: CreditNoteView = {
  ...sampleCreditNote(),
  id: '00000000-0000-4000-8000-0000000000c1',
  number: 'ABC/26-27/C1',
  billId: FIRST.id,
  billNumber: FIRST.number,
  refundPaise: 10_000,
  refunds: [
    { mode: 'udhaar', amountPaise: 5_000, reference: null },
    { mode: 'cash', amountPaise: 5_000, reference: null },
  ],
};
const SUMMARY = {
  id: NOTE.id,
  number: NOTE.number,
  businessDate: '2026-12-25',
  refundPaise: 10_000,
};

const detailOf = (bill: BillListItem, extra: Partial<BillDetailView> = {}): BillDetailView => ({
  ...sampleBill(),
  id: bill.id,
  number: bill.number,
  businessDate: bill.businessDate,
  ...extra,
});

const OPTIONS_PATH = `/api/bills/${FIRST.id}/return-options`;
const SAVE_PATH = `/api/bills/${FIRST.id}/credit-notes`;
const SAVED: FakeAnswer = { status: 201, body: NOTE };
const FAILS = (code: string, status = 409, more = {}): FakeAnswer => ({
  status,
  body: { code, ...more },
});

/** The page over a small pretend server: a saved return changes what the reads answer. */
function open(
  setup: {
    session?: ActiveSession;
    first?: Partial<BillListItem>;
    detail?: Partial<BillDetailView>;
    /** What `return-options` answers, one per reading; the last one repeats. */
    options?: (Partial<ReturnOptionsView> | FakeAnswer)[];
    /** What saving answers, one per try; the last one repeats. */
    save?: FakeAnswer[];
    /** What `GET /api/credit-notes/:id` has besides. */
    note?: Partial<CreditNoteView>;
  } = {},
) {
  const options = setup.options ?? [{}];
  const saves = setup.save ?? [SAVED];
  let reads = 0;
  let tries = 0;
  let row = { ...FIRST, ...setup.first };
  let detail = detailOf(row, setup.detail);
  const api = fakeApi(setup.session ?? OWNER, {
    'GET /api/bills': () => ({ body: { bills: [row, SECOND], next: null } }),
    [`GET /api/bills/${FIRST.id}`]: () => ({ body: detail }),
    [`GET /api/bills/${SECOND.id}`]: { body: detailOf(SECOND) },
    [`GET ${OPTIONS_PATH}`]: () => {
      const answer = options[Math.min(reads, options.length - 1)] ?? {};
      reads += 1;
      return 'status' in answer || 'wait' in answer ? answer : { body: { ...OPTIONS, ...answer } };
    },
    [`POST ${SAVE_PATH}`]: () => {
      const answer = saves[Math.min(tries, saves.length - 1)] ?? {};
      tries += 1;
      if (answer.status === 201) {
        row = { ...row, returned: 'part' };
        detail = { ...detail, creditNotes: [SUMMARY], cancelBlock: 'has_credit_notes' };
      }
      return answer;
    },
    [`GET /api/credit-notes/${NOTE.id}`]: { body: { ...NOTE, ...setup.note } },
    [`POST /api/credit-notes/${NOTE.id}/reprints`]: {
      status: 201,
      body: { reprintedAt: '2026-12-25T11:00:00.000Z' },
    },
  });
  renderAt('/bills');
  return api;
}

type User = ReturnType<typeof userEvent.setup>;
const returnButton = () => screen.findByRole('button', { name: /^Return items/ });
const box = () => screen.findByRole('dialog', { name: 'Return items from bill ABC/26-27/42' });
const quantity = (name: string) =>
  screen.findByRole('spinbutton', { name: `How much ${name} is coming back` });
const reasonBox = () => screen.getByRole('combobox', { name: 'Why is it coming back?' });
const saveButton = () => screen.getByRole('button', { name: 'Save return' });
const drafts = (api: ReturnType<typeof open>) =>
  api.sent('POST', SAVE_PATH).map(({ body }) => body as CreditNoteDraft);
/** The three figures under the lines. */
const refund = async () => {
  const total = within(await box()).getByText('Refund', { selector: 'dt' });
  const figures = total.closest('dl');
  if (figures === null) throw new Error('The refund is a list of figures');
  return figures;
};

async function openBox(user: User) {
  await user.click(await returnButton());
  return quantity('Notebook');
}
/** The box open with one notebook and a reason: ready to save. */
async function ready(user: User, typed = '1') {
  await user.type(await openBox(user), typed);
  await user.selectOptions(reasonBox(), 'Wrong item');
}
const doneNotice = () => screen.findByRole('status', { name: /The goods from bill/ });

describe('the box', () => {
  test('says what was sold, what already came back and what is left', async () => {
    const user = userEvent.setup();
    open({
      options: [{ lines: [NOTEBOOK, { ...RICE, returnedThousandths: 500 }, DELIVERY, GONE] }],
    });
    expect(await openBox(user)).toHaveFocus();
    const lines = within(screen.getByRole('list', { name: 'What is coming back' })).getAllByRole(
      'listitem',
    );
    expect(lines.map((item) => item.querySelector('p + p')?.textContent)).toEqual([
      'Sold 3 piece',
      'Sold 2.5 kg · 0.5 kg already came back · 2 kg left',
      'Sold 1 piece',
      'Sold 2 piece · All of it has already come back',
    ]);
    expect(await box()).toHaveTextContent('Meena Devi');
    // Nothing left: that line is off.
    expect(await quantity('Pen')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'One more Pen' })).toBeDisabled();
  });

  test('works out the refund while the quantity is typed, off the udhaar first', async () => {
    const user = userEvent.setup();
    open();
    const pieces = await openBox(user);
    expect(await refund()).toHaveTextContent('Refund₹0.00Comes off udhaar₹0.00To hand back₹0.00');
    await user.type(pieces, '1');
    // ₹100 for three: one of them is ₹33.33, a refund of ₹33.
    expect(pieces.closest('li')).toHaveTextContent('₹33.33');
    expect(await refund()).toHaveTextContent('Refund₹33.00Comes off udhaar₹33.00To hand back₹0.00');
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    await user.type(await quantity('Basmati rice'), '0.5');
    expect(await refund()).toHaveTextContent(
      'Refund₹83.00Comes off udhaar₹50.00To hand back · Cash₹33.00',
    );
    expect(screen.getByRole('radiogroup', { name: 'How will you give ₹33.00?' })).toBeVisible();
  });

  test('steps with the arrow keys and with + and −, within what is left', async () => {
    const user = userEvent.setup();
    open();
    const pieces = await openBox(user);
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(pieces).toHaveValue('2');
    await user.click(screen.getByRole('button', { name: 'One more Notebook' }));
    expect(pieces).toHaveValue('3');
    expect(screen.getByRole('button', { name: 'One more Notebook' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'One less Notebook' }));
    expect(pieces).toHaveValue('2');
    pieces.focus();
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(pieces).toHaveValue('');
  });

  test.each([
    ['1.5', 'This unit is counted in whole numbers'],
    ['4', 'Only 3 piece left to return'],
    ['two', 'Enter a number like 5 or 2.5'],
  ])('refuses "%s" of a counted item, and shows no refund it cannot know', async (typed, why) => {
    const user = userEvent.setup();
    const api = open();
    const pieces = await openBox(user);
    await user.type(pieces, typed);
    expect(pieces).toBeInvalid();
    expect(pieces).toHaveAccessibleDescription(new RegExp(why.replaceAll('.', String.raw`\.`)));
    expect(await box()).toHaveTextContent('Correct the marked quantity to see the refund.');
    expect(pieces.closest('li')).toHaveTextContent('—');
    await user.selectOptions(reasonBox(), 'Wrong item');
    await user.click(saveButton());
    expect(pieces).toHaveFocus();
    expect(drafts(api)).toHaveLength(0);
  });

  test('"Return everything" is one press, by key too, and goes on to the reason', async () => {
    const user = userEvent.setup();
    open();
    await openBox(user);
    await user.keyboard('{Alt>}a{/Alt}');
    expect(await quantity('Notebook')).toHaveValue('3');
    expect(await quantity('Basmati rice')).toHaveValue('2.5');
    expect(await quantity('Home delivery')).toHaveValue('1');
    expect(await quantity('Pen')).toHaveValue('');
    expect(await refund()).toHaveTextContent('Refund₹470.00');
    expect(reasonBox()).toHaveFocus();
  });

  test('the shelf tick is on by default, and a service has none', async () => {
    const user = userEvent.setup();
    const api = open();
    await openBox(user);
    await user.click(screen.getByRole('button', { name: /^Return everything/ }));
    const shelf = screen.getAllByRole('checkbox', { name: /Put back on the shelf/ });
    expect(shelf).toHaveLength(2);
    for (const tick of shelf) expect(tick).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /shelf .*Basmati rice/ }));
    await user.selectOptions(reasonBox(), 'Damaged or faulty');
    await user.click(saveButton());
    await doneNotice();
    expect(drafts(api)[0]?.lines).toEqual([
      { lineNo: 1, quantityThousandths: 3_000, toShelf: true },
      { lineNo: 2, quantityThousandths: 2_500, toShelf: false },
      { lineNo: 3, quantityThousandths: 1_000, toShelf: true },
    ]);
  });

  test('"Keep as advance" is only for a customer', async () => {
    const user = userEvent.setup();
    open({
      options: [{ hasCustomer: false, billUdhaarPaise: 0, balancePaise: 0 }, {}],
    });
    await user.type(await openBox(user), '3');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.queryByRole('radio', { name: 'Keep as advance' })).not.toBeInTheDocument();
    expect(await refund()).not.toHaveTextContent('udhaar');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.type(await openBox(user), '3');
    await user.click(screen.getByRole('radio', { name: 'Keep as advance' }));
    expect(await refund()).toHaveTextContent('Kept as advance₹50.00');
  });

  test('says so when the bill cannot be loaded, and tries again', async () => {
    const user = userEvent.setup();
    open({ options: [FAILS('server', 500), {}] });
    await user.click(await returnButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't load what can be returned.",
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await quantity('Notebook')).toHaveFocus();
  });

  test('says why when the server knows better than the list', async () => {
    const user = userEvent.setup();
    open({ options: [{ block: 'all_returned' }] });
    await user.click(await returnButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('nothing left to return');
    expect(screen.queryByRole('button', { name: 'Save return' })).not.toBeInTheDocument();
  });
});

describe('saving', () => {
  test('works from the keyboard alone, and says what to hand back', async () => {
    const user = userEvent.setup();
    const api = open();
    await returnButton();
    await user.keyboard('{Alt>}r{/Alt}');
    expect(await quantity('Notebook')).toHaveFocus();
    await user.keyboard('3');
    // The shelf tick, the other quantities, then the reason. − and + are no stops.
    await user.tab();
    expect(screen.getByRole('checkbox', { name: /Notebook/ })).toHaveFocus();
    await user.tab();
    expect(await quantity('Basmati rice')).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(reasonBox()).toHaveFocus();
    await user.selectOptions(reasonBox(), 'Customer changed their mind');
    await user.tab();
    expect(screen.getByRole('radio', { name: 'Cash' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(saveButton()).toHaveFocus();
    await user.keyboard('{Enter}');

    const notice = await doneNotice();
    expect(notice).toHaveAccessibleName(
      'The goods from bill ABC/26-27/42 are back. Credit note ABC/26-27/C1.',
    );
    expect(notice).toHaveTextContent('Hand back ₹50.00 in cash.');
    expect(notice).toHaveTextContent("₹50.00 is off the customer's udhaar.");
    expect(notice).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(drafts(api)).toEqual([
      {
        requestKey: expect.stringMatching(UUID) as unknown,
        lines: [{ lineNo: 1, quantityThousandths: 3_000, toShelf: true }],
        reason: 'changed_mind',
        note: null,
        restMode: 'cash',
        reference: null,
        shownRefundPaise: 10_000,
      },
    ]);
  });

  test('says what the answer says, not what the box had worked out', async () => {
    const user = userEvent.setup();
    // The customer paid in the meantime: the whole refund is handed back now.
    const refunds = [{ mode: 'upi', amountPaise: 10_000, reference: null }];
    open({ save: [{ status: 201, body: { ...NOTE, refunds } }] });
    await ready(user, '3');
    await user.click(saveButton());
    const notice = await doneNotice();
    expect(notice).toHaveTextContent('Hand back ₹100.00 by UPI.');
    expect(notice).not.toHaveTextContent('udhaar');
  });

  test('an advance is kept, not handed back, and a return worth nothing hands back nothing', async () => {
    const user = userEvent.setup();
    const refunds = [{ mode: 'advance', amountPaise: 10_000, reference: null }];
    open({
      save: [
        { status: 201, body: { ...NOTE, refunds } },
        { status: 201, body: { ...NOTE, refundPaise: 0, refunds: [] } },
      ],
    });
    await ready(user);
    await user.click(saveButton());
    expect(await doneNotice()).toHaveTextContent("₹100.00 is kept as the customer's advance.");
    expect(await doneNotice()).toHaveTextContent('No money to hand back.');
    await ready(user);
    expect(screen.queryByRole('status', { name: /The goods/ })).not.toBeInTheDocument();
    await user.click(saveButton());
    expect(await doneNotice()).toHaveTextContent('No money to hand back.');
    expect(await doneNotice()).not.toHaveTextContent('advance');
  });

  test('sends the UPI reference and the note only where they belong', async () => {
    const user = userEvent.setup();
    const api = open();
    await user.type(await openBox(user), '3');
    await user.selectOptions(reasonBox(), 'Other');
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), 'Ordered twice');
    expect(screen.queryByRole('textbox', { name: /reference/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'UPI' }));
    await user.type(screen.getByRole('textbox', { name: /reference/ }), 'R-778');
    await user.click(saveButton());
    await doneNotice();
    expect(drafts(api)[0]).toMatchObject({
      reason: 'other',
      note: 'Ordered twice',
      restMode: 'upi',
      reference: 'R-778',
    });
  });

  test('needs goods, a reason, and words for "other"; the focus goes to what is missing', async () => {
    const user = userEvent.setup();
    const api = open();
    const pieces = await openBox(user);
    await user.click(saveButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Enter how much is coming back');
    expect(pieces).toHaveFocus();
    await user.keyboard('1');
    await user.click(saveButton());
    expect(screen.getByText('Choose one', { selector: 'p' })).toBeInTheDocument();
    expect(reasonBox()).toHaveFocus();
    await user.selectOptions(reasonBox(), 'Other');
    await user.click(saveButton());
    expect(screen.getByRole('textbox', { name: 'What happened?' })).toHaveFocus();
    expect(screen.getByText('Fill this in')).toBeInTheDocument();
    expect(drafts(api)).toHaveLength(0);
  });

  test("a scanner's Enter never saves, wherever the focus is", async () => {
    const user = userEvent.setup();
    const api = open();
    await ready(user);
    const rice = await quantity('Basmati rice');
    await user.type(rice, '8901234567890{Enter}');
    expect(await box()).toHaveTextContent('Only 2.5 kg left to return');
    await user.clear(rice);
    const save = saveButton();
    save.focus();
    // Stamped 1 ms apart: typed one by one, a busy computer is slower than any scanner.
    const start = performance.now();
    const pressed = [...Array.from('8901234567890'), 'Enter'].map((key, index) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: start + index });
      return fireEvent(save, event);
    });
    // The browser clicks a button on an Enter that nobody stopped.
    expect(pressed.at(-1)).toBe(false);
    expect(drafts(api)).toHaveLength(0);
    // A person's Enter on the button does save.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await user.keyboard('{Enter}');
    await doneNotice();
    expect(drafts(api)).toHaveLength(1);
  });

  test('two clicks send one request, and Esc meanwhile opens no second box', async () => {
    const user = userEvent.setup();
    let answer: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = open({ save: [{ ...SAVED, wait }] });
    await ready(user);
    const button = saveButton();
    act(() => {
      button.click();
      button.click();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Saving…' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Another return now could give the money back twice.
    expect(await returnButton()).toBeDisabled();
    expect(await returnButton()).toHaveAccessibleDescription(/still being saved/);
    answer();
    expect(await doneNotice()).toHaveTextContent('Hand back ₹50.00 in cash.');
    expect(drafts(api)).toHaveLength(1);
    await waitFor(async () => {
      expect(await returnButton()).toBeEnabled();
    });
  });

  test('the list, the cancel button and the credit notes follow', async () => {
    const user = userEvent.setup();
    open();
    await ready(user);
    await user.click(saveButton());
    const row = (await screen.findByRole('button', { name: 'ABC/26-27/42' })).closest('tr');
    if (row === null) throw new Error('The bill is in the table');
    expect(await within(row).findByText('Part returned')).toBeInTheDocument();
    const notes = within(await screen.findByRole('region', { name: 'Credit notes for this bill' }));
    expect(notes.getByRole('listitem')).toHaveTextContent('ABC/26-27/C125 Dec 2026₹100.00');
    expect(screen.getByRole('button', { name: /^Cancel bill/ })).toBeDisabled();
    expect(screen.getByText(/were already returned, so it can't be cancelled/)).toBeInTheDocument();
  });
});

describe('printing', () => {
  test('prints by itself at a counter that does, and the next print is a reprint', async () => {
    const user = userEvent.setup();
    const api = open({ session: OWNER_SESSION });
    await ready(user);
    await user.click(saveButton());
    const notice = within(await doneNotice());
    await waitFor(() => {
      expect(printCreditNote).toHaveBeenCalledWith(NOTE, '80', null);
    });
    const again = notice.getByRole('button', {
      name: 'Print (80 mm), credit note ABC/26-27/C1',
    });
    await waitFor(() => {
      expect(again).toBeEnabled();
    });
    await user.click(again);
    await waitFor(() => {
      expect(printCreditNote).toHaveBeenLastCalledWith(NOTE, '80', '2026-12-25T11:00:00.000Z');
    });
    expect(api.sent('POST', `/api/credit-notes/${NOTE.id}/reprints`)).toHaveLength(1);
  });

  test('for a buyer with a GSTIN it prints by itself on A4, as their bill did', async () => {
    const user = userEvent.setup();
    const { buyer } = sampleCreditNote({ interState: true });
    open({ session: OWNER_SESSION, note: { buyer } });
    await ready(user);
    await user.click(saveButton());
    await waitFor(() => {
      expect(printCreditNote).toHaveBeenCalledWith({ ...NOTE, buyer }, 'a4', null);
    });
  });

  test('says so when it could not print, and the return stays saved', async () => {
    const user = userEvent.setup();
    vi.mocked(printCreditNote).mockRejectedValueOnce(new Error('no printer'));
    open({ session: OWNER_SESSION });
    await ready(user);
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't print.");
    expect(await doneNotice()).toHaveTextContent('Hand back ₹50.00 in cash.');
  });

  test('waits to be asked elsewhere; the first print is no reprint', async () => {
    const user = userEvent.setup();
    const api = open();
    await ready(user);
    await user.click(saveButton());
    const notice = within(await doneNotice());
    expect(printCreditNote).not.toHaveBeenCalled();
    await user.click(notice.getByRole('button', { name: /^Print A4/ }));
    await waitFor(() => {
      expect(printCreditNote).toHaveBeenCalledWith(NOTE, 'a4', null);
    });
    expect(api.sent('POST', `/api/credit-notes/${NOTE.id}/reprints`)).toHaveLength(0);
  });

  test("a bill's older credit notes are there for staff too, each a reprint", async () => {
    const user = userEvent.setup();
    open({
      session: staffWith(),
      first: { returned: 'part' },
      detail: { creditNotes: [SUMMARY] },
    });
    const notes = within(await screen.findByRole('region', { name: 'Credit notes for this bill' }));
    await user.click(notes.getByRole('button', { name: /^Print \(80 mm\)/ }));
    await waitFor(() => {
      expect(printCreditNote).toHaveBeenCalledWith(NOTE, '80', '2026-12-25T11:00:00.000Z');
    });
  });
});

describe('when the numbers changed behind the box', () => {
  test('quantity_changed: less is left, the reason stays, and it says what changed', async () => {
    const user = userEvent.setup();
    const api = open({
      options: [{}, { lines: [{ ...NOTEBOOK, returnedThousandths: 2_000 }, RICE] }],
      save: [
        FAILS('quantity_changed', 409, { lines: [{ lineNo: 1, leftThousandths: 1_000 }] }),
        SAVED,
      ],
    });
    await ready(user, '3');
    await user.click(saveButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This return was not saved.');
    expect(alert).toHaveTextContent('Notebook: 1 piece left to return now.');
    expect(alert).toHaveTextContent('The refund is now ₹33.00. It was ₹100.00.');
    // Read first: an Enter still on its way must not save the new numbers unseen.
    expect(alert).toHaveFocus();
    expect(await quantity('Notebook')).toHaveValue('1');
    expect(reasonBox()).toHaveValue('wrong_item');
    await user.click(saveButton());
    await doneNotice();
    const [before, after] = drafts(api);
    expect(after).toMatchObject({
      requestKey: before?.requestKey,
      lines: [{ lineNo: 1, quantityThousandths: 1_000 }],
      shownRefundPaise: 3_300,
    });
  });

  test('refund_changed: shows the new refund beside the old one', async () => {
    const user = userEvent.setup();
    open({
      options: [{}, { lines: [NOTEBOOK, { ...RICE, returnedThousandths: 12 }] }],
      save: [FAILS('refund_changed', 409, { refundPaise: 3_400 })],
    });
    await ready(user);
    await user.click(saveButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The refund changed while this box was open.');
    expect(alert).toHaveTextContent('Basmati rice: 2.488 kg left to return now.');
    // ₹1.20 of rice is back, a refund of ₹1: the running total ₹34.53 is ₹35, so ₹34 is left.
    expect(alert).toHaveTextContent('The refund is now ₹34.00. It was ₹33.00.');
  });

  test('rest_mode_required: the udhaar went down, so it now asks how to give the rest', async () => {
    const user = userEvent.setup();
    open({ options: [{}, { balancePaise: 1_000 }], save: [FAILS('rest_mode_required', 422)] });
    await ready(user);
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    await user.click(saveButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('₹10.00 now comes off the udhaar. It was ₹33.00.');
    expect(screen.getByRole('radiogroup', { name: 'How will you give ₹23.00?' })).toBeVisible();
  });

  test.each([
    ['customer_required', 'no customer', 'कोई ग्राहक नहीं'],
    ['unknown_line', 'not on this bill', 'इस बिल पर नहीं है'],
    ['invalid_quantity', 'only in whole numbers', 'पूरी संख्या में'],
  ])('%s loads the numbers again and says so in both languages', async (code, en, hi) => {
    const user = userEvent.setup();
    const api = open({ save: [FAILS(code, 422, { lineNo: 1 })] });
    await ready(user);
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(en);
    expect(api.sent('GET', OPTIONS_PATH)).toHaveLength(2);
    await act(() => changeLanguage('hi'));
    expect(screen.getByRole('alert')).toHaveTextContent(hi);
  });

  test('says so when the new numbers cannot be loaded, and saves nothing on the old ones', async () => {
    const user = userEvent.setup();
    open({ options: [{}, FAILS('server', 500)], save: [FAILS('quantity_changed')] });
    await ready(user);
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "the new numbers couldn't be loaded",
    );
    expect(screen.queryByRole('button', { name: 'Save return' })).not.toBeInTheDocument();
  });
});

describe('when it fails', () => {
  test.each([
    ['cancelled', 409, 'This bill was cancelled', 'रद्द हो चुका है'],
    ['other_branch', 409, 'belongs to another branch', 'दूसरी शाखा का है'],
    ['all_returned', 409, 'nothing left to return', 'कुछ नहीं बचा'],
    ['too_late', 409, 'The last date for a GST credit note', 'आख़िरी तारीख'],
    ['forbidden', 403, "This login can't take returns", 'सामान वापस नहीं ले सकता'],
    ['not_found', 404, "can't be found from this login", 'यह बिल नहीं मिला'],
    ['key_reused', 422, 'mixed up with another return', 'दूसरी वापसी से मिल गई'],
  ])('%s says so in both languages and offers no second try', async (code, status, en, hi) => {
    const user = userEvent.setup();
    open({ save: [FAILS(code, status)] });
    await ready(user);
    await user.click(saveButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/^This return was not saved\. /);
    expect(alert).toHaveTextContent(en);
    expect(reasonBox()).toHaveValue('wrong_item');
    expect(screen.queryByRole('button', { name: 'Save return' })).not.toBeInTheDocument();
    expect(within(await box()).getByRole('button', { name: 'Close' })).toHaveFocus();
    await act(() => changeLanguage('hi'));
    expect(screen.getByRole('alert')).toHaveTextContent(hi);
  });

  test('a block found while loading the new numbers is said too', async () => {
    const user = userEvent.setup();
    open({ options: [{}, { block: 'cancelled' }], save: [FAILS('quantity_changed')] });
    await ready(user);
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('This bill was cancelled');
  });

  test.each([
    ['no connection', { fail: true }, 'No connection. The return may already be saved'],
    ['a server error', FAILS('server', 502), 'Something went wrong.'],
  ])(
    'after %s the very same request goes again, and nothing can be changed',
    async (_, lost, says) => {
      const user = userEvent.setup();
      const api = open({ save: [lost, SAVED] });
      await ready(user);
      await user.click(saveButton());
      expect(await screen.findByRole('alert')).toHaveTextContent(says);
      // It may be saved: other quantities now could refund a second time.
      expect(await quantity('Notebook')).toBeDisabled();
      expect(reasonBox()).toBeDisabled();
      expect(saveButton()).toHaveFocus();
      await user.keyboard('{Alt>}a{/Alt}');
      expect(await quantity('Notebook')).toHaveValue('1');
      await user.keyboard('{Enter}');
      await doneNotice();
      const [before, after, ...more] = drafts(api);
      expect(more).toHaveLength(0);
      expect(after).toEqual(before);
    },
  );

  test('an answer after a lost one opens the box up again', async () => {
    const user = userEvent.setup();
    open({ save: [{ fail: true }, FAILS('refund_changed')] });
    await ready(user);
    await user.click(saveButton());
    await screen.findByText(/No connection/);
    await user.keyboard('{Enter}');
    await screen.findByText(/The refund changed/);
    expect(await quantity('Notebook')).toBeEnabled();
  });

  test('closing the box after a lost answer reads the page again; every opening has its own key', async () => {
    const user = userEvent.setup();
    const api = open({ save: [{ fail: true }] });
    const reads = () => api.fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/bills?'));
    for (let opening = 0; opening < 2; opening += 1) {
      await ready(user);
      await user.click(saveButton());
      await screen.findByRole('alert');
      const before = reads().length;
      await user.click(within(await box()).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(reads().length).toBeGreaterThan(before);
      });
    }
    expect(new Set(drafts(api).map(({ requestKey }) => requestKey)).size).toBe(2);
  });
});

describe('who and when', () => {
  test('staff without the switch see no button, and the key does nothing', async () => {
    const user = userEvent.setup();
    open({ session: staffWith('billing.cancel') });
    expect(await screen.findByRole('button', { name: /^Cancel bill/ })).toBeInTheDocument();
    await user.keyboard('{Alt>}r{/Alt}');
    expect(screen.queryByRole('button', { name: /^Return items/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('staff with the switch can, without the right to cancel', async () => {
    const user = userEvent.setup();
    open({ session: staffWith('billing.return') });
    expect(await returnButton()).toHaveAttribute('aria-keyshortcuts', 'Alt+R');
    expect(screen.queryByRole('button', { name: /^Cancel bill/ })).not.toBeInTheDocument();
    expect(await openBox(user)).toHaveFocus();
  });

  test.each([
    [{ branchId: 'another' }, 'This bill belongs to another branch.'],
    [{ returned: 'all' }, 'nothing left to return'],
    [{ businessDate: '2024-06-01' }, 'on this bill was 30 Nov 2025.'],
  ] as const)('off with the reason beside it: %o', async (first, why) => {
    const user = userEvent.setup();
    open({ session: staffWith('billing.return'), first });
    const button = await returnButton();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(new RegExp(why.replaceAll('.', String.raw`\.`)));
    await user.keyboard('{Alt>}r{/Alt}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a plain bill of a shop without GST has no last date', async () => {
    open({ first: { document: 'bill', businessDate: '2024-06-01' } });
    expect(await returnButton()).toBeEnabled();
  });

  test.each([
    ['not_today', 'none', 'only on the day it was made'],
    ['has_credit_notes', 'part', 'were already returned'],
  ] as const)('%s points to Return items, for a login that may', async (block, returned, why) => {
    const first = { returned };
    const detail = { cancelBlock: block };
    open({ first, detail });
    expect(await screen.findByText(new RegExp(why))).toBeInTheDocument();
    expect(screen.getByText('To take goods back, use "Return items".')).toBeInTheDocument();
    expect(await returnButton()).toBeEnabled();
  });

  test('but not for a login that may not, nor when nothing can come back', async () => {
    open({ session: staffWith('billing.cancel'), detail: { cancelBlock: 'not_today' } });
    expect(await screen.findByText(/only on the day it was made/)).toBeInTheDocument();
    expect(screen.queryByText(/use "Return items"/)).not.toBeInTheDocument();
  });

  test('a bill returned in full says so once, for both buttons', async () => {
    open({ first: { returned: 'all' }, detail: { cancelBlock: 'has_credit_notes' } });
    expect(await screen.findByText(/nothing left to return/)).toBeInTheDocument();
    const row = screen.getByRole('button', { name: 'ABC/26-27/42' }).closest('tr');
    expect(row).toHaveTextContent('Returned');
    await waitFor(() => {
      expect(screen.queryByText(/can't be cancelled any more/)).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /^Cancel bill/ })).toBeDisabled();
  });
});

test('shows Hindi item names and words in Hindi', async () => {
  const user = userEvent.setup();
  open();
  await returnButton();
  await act(() => changeLanguage('hi'));
  await user.keyboard('{Alt>}r{/Alt}');
  const pieces = await screen.findByRole('spinbutton', { name: 'नोटबुक कितना वापस आ रहा है' });
  expect(pieces.closest('li')).toHaveTextContent('बिका 3 पीस');
  expect(screen.getByRole('button', { name: 'वापसी सेव करें' })).toBeInTheDocument();
});

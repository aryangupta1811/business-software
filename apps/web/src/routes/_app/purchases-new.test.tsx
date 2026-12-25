import type { PurchaseDraft } from '@business-software/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { changeLanguage } from '../../i18n';
import { clearPurchaseEntries } from '../../purchases/entry';
import { fakeApi, OWNER_SESSION, renderAt, type FakeAnswer } from '../../test/fake-api';
import {
  BISCUIT,
  BOX_ID,
  DELIVERY,
  GUPTA,
  ITEMS_CONTEXT,
  MANDI,
  PURCHASE,
  SOAP,
} from '../../test/fake-purchases';

afterEach(() => {
  vi.unstubAllGlobals();
  clearPurchaseEntries();
});

const BISCUIT_CODE = '8901234567890';
const ITEMS = [BISCUIT, SOAP, DELIVERY];
const SAVE = 'POST /api/purchases';

type Routes = Parameters<typeof fakeApi>[1];

function open(routes: Routes = {}, session = OWNER_SESSION) {
  const api = fakeApi(session, {
    'GET /api/items/context': { body: ITEMS_CONTEXT },
    'GET /api/suppliers': (_, url) => {
      const q = (new URL(url, 'http://shop').searchParams.get('q') ?? '').toLowerCase();
      return { body: [GUPTA, MANDI].filter(({ name }) => name.toLowerCase().includes(q)) };
    },
    'GET /api/items': (_, url) => {
      const q = (new URL(url, 'http://shop').searchParams.get('q') ?? '').toLowerCase();
      return {
        body: {
          items: ITEMS.filter(
            ({ name, code }) => name.toLowerCase().includes(q) || code?.toLowerCase() === q,
          ),
          next: null,
        },
      };
    },
    [`GET /api/items/barcode/${BISCUIT_CODE}`]: { body: { item: BISCUIT, packId: BOX_ID } },
    ...Object.fromEntries(
      ITEMS.map((item): [string, FakeAnswer] => [`GET /api/items/${item.id}`, { body: item }]),
    ),
    ...Object.fromEntries(
      ['SOAP', 'DELV', 'NOPE123', 'neem', 'zzzz'].map((code): [string, FakeAnswer] => [
        `GET /api/items/barcode/${code}`,
        { status: 404, body: { code: 'unknown_barcode' } },
      ]),
    ),
    [SAVE]: { status: 201, body: PURCHASE },
    ...routes,
  });
  return { ...api, history: renderAt('/purchases/new') };
}

const box = (name: string | RegExp) => screen.getByRole('textbox', { name });
const combo = (name: string) => screen.getByRole('combobox', { name });
const search = () => combo('Scan or search to add an item');

let clock = 100_000;
/** A scanner's burst into `target`: the letters land in the box, then Enter. */
function scan(code: string, target: Element = document.activeElement ?? document.body) {
  clock += 10_000;
  act(() => {
    for (const key of [...Array.from(code), 'Enter']) {
      clock += 5;
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: clock });
      const proceeds = target.dispatchEvent(event);
      if (proceeds && key !== 'Enter' && target instanceof HTMLInputElement) {
        fireEvent.change(target, { target: { value: target.value + key } });
      }
    }
  });
}

/** Types into the box that has the cursor, which must be this one, and presses Enter. */
async function answer(user: ReturnType<typeof userEvent.setup>, input: HTMLElement, value: string) {
  await waitFor(() => {
    expect(input).toHaveFocus();
  });
  fireEvent.change(input, { target: { value } });
  await user.keyboard('{Enter}');
}

async function pickGupta(user: ReturnType<typeof userEvent.setup>) {
  const supplier = await screen.findByRole('combobox', { name: 'Supplier' });
  await waitFor(() => {
    expect(supplier).toHaveFocus();
  });
  fireEvent.change(supplier, { target: { value: 'gup' } });
  expect(await screen.findByRole('option', { name: /Gupta Traders/ })).toBeInTheDocument();
  await user.keyboard('{Enter}');
  await waitFor(() => {
    expect(supplier).toHaveValue('Gupta Traders');
  });
}

/** The design's example: 10 + 1 free at ₹110 before 18% GST, ₹50 freight: ₹1,357. */
async function typeBill(user: ReturnType<typeof userEvent.setup>, total = '1357') {
  await pickGupta(user);
  await answer(user, box('Bill number'), '1182');
  await waitFor(() => {
    expect(screen.getByLabelText('Bill date')).toHaveFocus();
  });
  await user.keyboard('{Enter}');
  await answer(user, search(), 'neem');
  await answer(user, await screen.findByRole('textbox', { name: 'Quantity, Neem Soap' }), '10');
  await answer(user, box('Free quantity, Neem Soap'), '1');
  await answer(user, box('Cost, Neem Soap'), '110');
  await answer(user, box('Discount, Neem Soap'), '');
  await answer(user, search(), '');
  await answer(user, box('Other charges'), '50');
  const rate = combo('GST rate on other charges');
  await waitFor(() => {
    expect(rate).toHaveFocus();
  });
  fireEvent.change(rate, { target: { value: '1800' } });
  await user.keyboard('{Enter}');
  await answer(user, box('Bill total'), total);
}

/** The alert is always there, so its text is what to wait for (a lost answer takes 1.6 s). */
const alertSays = (text: RegExp) =>
  waitFor(
    () => {
      expect(screen.getByRole('alert')).toHaveTextContent(text);
    },
    { timeout: 4000 },
  );

const save = () => screen.getByRole('button', { name: /^Save/ });

describe('entering a bill', () => {
  test('a whole bill goes in from the keys alone, and the page is ready for the next', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user);
    expect(screen.getByRole('status', { name: 'Calculated' })).toHaveTextContent('₹1,357.00');
    expect(screen.getByText('Matches')).toBeInTheDocument();
    expect(screen.getByText('Adds 11 piece')).toBeInTheDocument();
    await answer(user, box('Paid now, amount 1'), '500');
    expect(screen.getByText('₹857.00')).toBeInTheDocument();
    await waitFor(() => {
      expect(save()).toHaveFocus();
    });
    await user.keyboard('{Enter}');

    expect(await screen.findByText(/Saved: Gupta Traders, bill 1182/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See it' })).toHaveAttribute(
      'href',
      `/purchases/${PURCHASE.id}`,
    );
    expect(api.sent('POST', '/api/purchases')).toHaveLength(1);
    expect(api.sent('POST', '/api/purchases')[0]?.body).toMatchObject({
      supplierId: GUPTA.id,
      billNumber: '1182',
      pricesIncludeTax: false,
      lines: [
        {
          itemId: SOAP.id,
          packId: null,
          quantityThousandths: 10_000,
          freeThousandths: 1_000,
          unitCostPaise: 11_000,
          rateBasisPoints: 1_800,
        },
      ],
      otherCharges: { amountPaise: 5_000, rateBasisPoints: 1_800 },
      billTotalPaise: 135_700,
      payments: [{ mode: 'cash', amountPaise: 50_000, reference: null }],
    });
    expect(combo('Supplier')).toHaveValue('');
    await waitFor(() => {
      expect(combo('Supplier')).toHaveFocus();
    });
    expect(screen.getByText(/Scan the first item/)).toBeInTheDocument();
  });

  test('a scan adds the item wherever the cursor is, and leaves that box as it was', async () => {
    open();
    await screen.findByRole('combobox', { name: 'Supplier' });
    scan(BISCUIT_CODE);
    const quantity = await screen.findByRole('textbox', { name: 'Quantity, Glucose Biscuit 80 g' });
    // A scanned box is a box: the code says which pack it is.
    expect(combo('Pack, Glucose Biscuit 80 g')).toHaveDisplayValue('box (24 piece)');
    expect(combo('Supplier')).toHaveValue('');
    await waitFor(() => {
      expect(quantity).toHaveFocus();
    });
    const cost = box('Cost, Glucose Biscuit 80 g');
    act(() => {
      cost.focus();
    });
    fireEvent.change(cost, { target: { value: '96' } });
    scan(BISCUIT_CODE, cost);
    // Its cost is typed, so the second scan is a new line, not one more of the first.
    await waitFor(() => {
      expect(screen.getAllByRole('listitem', { name: /Glucose Biscuit 80 g/ })).toHaveLength(2);
    });
    expect(cost).toHaveValue('96');
  });

  test('a scan never presses Save', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user);
    save().focus();
    scan(BISCUIT_CODE, save());
    expect(await screen.findByRole('listitem', { name: /Glucose/ })).toBeInTheDocument();
    expect(api.sent('POST', '/api/purchases')).toHaveLength(0);
  });

  test('a half-typed entry survives a refresh', async () => {
    const user = userEvent.setup();
    open();
    await typeBill(user);
    document.body.replaceChildren();
    open();
    expect(await screen.findByRole('textbox', { name: 'Cost, Neem Soap' })).toHaveValue('110');
    expect(box('Bill number')).toHaveValue('1182');
    expect(screen.getByText('Matches')).toBeInTheDocument();
  });

  test('arrows stay in the column, and Ctrl+Delete removes the line the cursor is in', async () => {
    const user = userEvent.setup();
    open();
    await pickGupta(user);
    await user.keyboard('{F2}');
    await answer(user, search(), 'SOAP');
    await screen.findByRole('textbox', { name: 'Quantity, Neem Soap' });
    await user.keyboard('{F2}');
    await answer(user, search(), BISCUIT_CODE);
    const second = await screen.findByRole('textbox', { name: 'Quantity, Glucose Biscuit 80 g' });
    await waitFor(() => {
      expect(second).toHaveFocus();
    });
    await user.keyboard('{ArrowUp}');
    expect(box('Quantity, Neem Soap')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    await user.keyboard('{Control>}{Delete}{/Control}');
    expect(screen.queryByRole('listitem', { name: /Glucose/ })).not.toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  test('a clicked result is the one that is added, whatever the text is a code of', async () => {
    const user = userEvent.setup();
    open({ 'GET /api/items/barcode/SOAP': { body: { item: BISCUIT, packId: null } } });
    await pickGupta(user);
    fireEvent.change(search(), { target: { value: 'SOAP' } });
    await user.click(await screen.findByRole('option', { name: /Neem Soap/ }));
    expect(await screen.findByRole('listitem', { name: /Neem Soap/ })).toBeInTheDocument();
    await user.keyboard('{F2}');
    await answer(user, search(), 'SOAP');
    expect(await screen.findByRole('listitem', { name: /Glucose/ })).toBeInTheDocument();
  });

  test('a service, an unknown code and several matches are each said', async () => {
    const user = userEvent.setup();
    open({
      'GET /api/items': (_, url) => ({
        body: { items: url.includes('q=o') ? [BISCUIT, SOAP] : [], next: null },
      }),
      'GET /api/items/barcode/DELV': { body: { item: DELIVERY, packId: null } },
    });
    await pickGupta(user);
    await user.keyboard('{F2}');
    await answer(user, search(), 'DELV');
    expect(await screen.findByText(/Home delivery is a service/)).toBeInTheDocument();
    await answer(user, search(), 'zzzz');
    expect(await screen.findByText('No item matches "zzzz".')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add as a new item' })).toBeInTheDocument();
    await answer(user, search(), 'o');
    expect(await screen.findByText(/More than one item matches "o"/)).toBeInTheDocument();
    expect(search()).toHaveValue('o');
    expect(screen.queryByRole('listitem', { name: /^Line/ })).not.toBeInTheDocument();
  });
});

describe('quick hands', () => {
  test('an item found while the next one is being scanned waits, and neither is lost', async () => {
    const user = userEvent.setup();
    let answerFirst = () => undefined as unknown;
    const first = new Promise((resolve) => {
      answerFirst = () => {
        resolve(undefined);
      };
    });
    open({
      'GET /api/items/barcode/SOAP': { body: { item: SOAP, packId: null }, wait: first },
    });
    await pickGupta(user);
    const number = box('Bill number');
    const supplier = combo('Supplier');
    act(() => {
      supplier.focus();
    });
    scan('SOAP', supplier);
    // The second scan is half typed when the first answer comes.
    let now = performance.now();
    const clockNow = vi.spyOn(performance, 'now').mockImplementation(() => now);
    clock += 10_000;
    const press = (key: string) => {
      clock += 5;
      now += 5;
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: clock });
      if (supplier.dispatchEvent(event) && key !== 'Enter') {
        fireEvent.change(supplier, {
          target: { value: (supplier as HTMLInputElement).value + key },
        });
      }
    };
    act(() => {
      Array.from(BISCUIT_CODE.slice(0, 6)).forEach(press);
    });
    answerFirst();
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(supplier).toHaveFocus();
    act(() => {
      [...Array.from(BISCUIT_CODE.slice(6)), 'Enter'].forEach(press);
    });
    clockNow.mockRestore();
    expect(await screen.findByRole('listitem', { name: /Glucose/ })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: /Neem Soap/ })).toBeInTheDocument();
    expect(supplier).toHaveValue('Gupta Traders');
    expect(number).toHaveValue('');
  });

  test('Enter before the suppliers came: the list opens when they do', async () => {
    const user = userEvent.setup();
    open();
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' });
    await waitFor(() => {
      expect(supplier).toHaveFocus();
    });
    // Both have an "a" in them, so nobody can say which one is meant.
    fireEvent.change(supplier, { target: { value: 'a' } });
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('option', { name: /Mandi/ })).toBeInTheDocument();
    expect(supplier).toHaveFocus();
  });

  test('a supplier found for an earlier text doesn’t replace what is typed now', async () => {
    const user = userEvent.setup();
    let answer = () => undefined as unknown;
    const wait = new Promise((resolve) => {
      answer = () => {
        resolve(undefined);
      };
    });
    open({
      'GET /api/suppliers': (_, url) =>
        url.endsWith('q=gup') ? { body: [GUPTA], wait } : { body: [] },
    });
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' });
    await waitFor(() => {
      expect(supplier).toHaveFocus();
    });
    fireEvent.change(supplier, { target: { value: 'gup' } });
    await user.keyboard('{Enter}');
    fireEvent.change(supplier, { target: { value: 'gupte stores' } });
    answer();
    await screen.findByRole('option', { name: /Add "gupte stores"/ });
    expect(supplier).toHaveValue('gupte stores');
  });
});

describe('without leaving the page', () => {
  test('a new supplier is added with their GSTIN’s state, and goes on the bill', async () => {
    const user = userEvent.setup();
    const added = { ...GUPTA, name: 'Verma Stores', gstin: null, stateCode: '09' };
    const api = open({ 'POST /api/suppliers': { status: 201, body: added } });
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' });
    fireEvent.change(supplier, { target: { value: 'Verma Stores' } });
    await user.click(await screen.findByRole('option', { name: /Add "Verma Stores"/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a supplier' }));
    expect(dialog.getByLabelText('Name')).toHaveValue('Verma Stores');
    // The shop's own state is the likely one; a GSTIN decides it.
    expect(dialog.getByLabelText('State')).toHaveValue('27');
    fireEvent.change(dialog.getByLabelText('GSTIN (optional)'), {
      target: { value: '09ABCDE1234F1Z0' },
    });
    expect(dialog.getByLabelText('State')).toHaveValue('09');
    expect(dialog.getByLabelText('State')).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('GSTIN (optional)'), { target: { value: '' } });
    await user.click(dialog.getByRole('button', { name: 'Add supplier' }));
    await waitFor(() => {
      expect(box('Bill number')).toHaveFocus();
    });
    expect(supplier).toHaveValue('Verma Stores');
    expect(screen.getByText(/No GSTIN, so no GST on this bill/)).toBeInTheDocument();
    expect(api.sent('POST', '/api/suppliers')[0]?.body).toEqual({
      name: 'Verma Stores',
      phone: null,
      gstin: null,
      stateCode: '09',
      creditDays: 30,
    });
  });

  test('an item bought for the first time is added here, and goes on the bill', async () => {
    const user = userEvent.setup();
    const api = open({
      'GET /api/categories': { body: [] },
      'GET /api/units': { body: [] },
      'POST /api/items': { status: 201, body: SOAP },
    });
    await screen.findByRole('combobox', { name: 'Supplier' });
    scan('NOPE123');
    await user.click(await screen.findByRole('button', { name: 'Add as a new item' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New item' }));
    fireEvent.change(await dialog.findByLabelText('Name'), { target: { value: 'Neem Soap' } });
    fireEvent.change(dialog.getByLabelText('Selling price (₹)'), { target: { value: '150' } });
    await user.selectOptions(dialog.getByLabelText('GST rate'), '18%');
    fireEvent.change(dialog.getByLabelText('HSN code'), { target: { value: '3401' } });
    await user.click(dialog.getByRole('button', { name: 'Add item' }));
    const quantity = await screen.findByRole('textbox', { name: 'Quantity, Neem Soap' });
    await waitFor(() => {
      expect(quantity).toHaveFocus();
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The code nobody had is on the new item already.
    expect(api.sent('POST', '/api/items')[0]?.body).toMatchObject({
      barcodes: ['NOPE123'],
    });
  });

  test.each([
    ['zzzz', 'zzzz', 0],
    ['NOPE123', '', 1],
  ])('the new item starts with what was typed: %s', async (typed, name, codes) => {
    const user = userEvent.setup();
    open({ 'GET /api/categories': { body: [] }, 'GET /api/units': { body: [] } });
    await screen.findByRole('combobox', { name: 'Supplier' });
    fireEvent.change(search(), { target: { value: typed } });
    search().focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Add as a new item' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New item' }));
    const box = await dialog.findByLabelText('Name');
    expect(box).toHaveFocus();
    expect(box).toHaveValue(name);
    expect(dialog.queryAllByDisplayValue('NOPE123')).toHaveLength(codes);
  });

  test('a service added there is told apart: it has no stock to come in', async () => {
    const user = userEvent.setup();
    open({
      'GET /api/categories': { body: [] },
      'GET /api/units': { body: [] },
      'POST /api/items': { status: 201, body: DELIVERY },
    });
    await screen.findByRole('combobox', { name: 'Supplier' });
    scan('NOPE123');
    await user.click(await screen.findByRole('button', { name: 'Add as a new item' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New item' }));
    fireEvent.change(await dialog.findByLabelText('Name'), { target: { value: 'Home delivery' } });
    fireEvent.change(dialog.getByLabelText('Selling price (₹)'), { target: { value: '150' } });
    await user.selectOptions(dialog.getByLabelText('GST rate'), '18%');
    fireEvent.change(dialog.getByLabelText('HSN code'), { target: { value: '3401' } });
    await user.click(dialog.getByRole('button', { name: 'Add item' }));
    expect(await screen.findByText(/Home delivery is a service/)).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: /^Line/ })).not.toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  test('prices: a warning above the selling price, and new ones sent with the version', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user);
    expect(screen.queryByText(/Above what it sells for/)).not.toBeInTheDocument();
    fireEvent.change(box('Cost, Neem Soap'), { target: { value: '150' } });
    expect(screen.getByText(/Above what it sells for: ₹127\.12 before GST/)).toBeInTheDocument();
    fireEvent.change(box('Cost, Neem Soap'), { target: { value: '110' } });
    await user.click(screen.getByRole('button', { name: 'Update the prices of Neem Soap' }));
    await waitFor(() => {
      expect(box('MRP, Neem Soap')).toHaveFocus();
    });
    fireEvent.change(box('MRP, Neem Soap'), { target: { value: '180' } });
    fireEvent.change(box('Selling price, Neem Soap'), { target: { value: '170' } });
    await user.keyboard('{F10}');
    await screen.findByText(/Saved: Gupta/);
    const body = api.sent('POST', '/api/purchases')[0]?.body as PurchaseDraft;
    expect(body.lines[0]?.newPrices).toEqual({
      itemVersion: 2,
      mrpPaise: 18_000,
      sellingPricePaise: 17_000,
    });
  });

  test('staff without items.manage or billing.sell: no new prices or items, but the GST by name', async () => {
    const user = userEvent.setup();
    const api = open(
      { 'GET /api/items/context': { body: { ...ITEMS_CONTEXT, canManage: false } } },
      { ...OWNER_SESSION, permissions: ['items.view', 'purchases.enter'] },
    );
    await typeBill(user);
    expect(screen.queryByRole('button', { name: /Update the prices/ })).not.toBeInTheDocument();
    expect(screen.getByText('CGST').nextSibling).toHaveTextContent('₹103.50');
    expect(screen.getByText('SGST')).toBeInTheDocument();
    expect(screen.getByText(/Maharashtra · CGST \+ SGST/)).toBeInTheDocument();
    expect(api.sent('GET', '/api/billing/context')).toHaveLength(0);
    scan('NOPE123');
    expect(await screen.findByText('No item matches "NOPE123".')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add as a new item' })).not.toBeInTheDocument();
  });
});

describe('what stops a save', () => {
  test('missing things are marked, and the cursor goes to the first', async () => {
    const user = userEvent.setup();
    const api = open();
    await screen.findByRole('combobox', { name: 'Supplier' });
    await user.keyboard('{F10}');
    await alertSays(/Not saved: \d+ things to fix/);
    expect(combo('Supplier')).toHaveFocus();
    expect(combo('Supplier')).toHaveAccessibleDescription('Choose the supplier');
    expect(search()).toHaveAccessibleDescription('Add at least one item');
    expect(api.sent('POST', '/api/purchases')).toHaveLength(0);
  });

  test('a total that is off says by how much, and isn’t sent', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user, '1375');
    expect(screen.getByText('Off by ₹18.00: the bill says more')).toBeInTheDocument();
    await user.keyboard('{F10}');
    await waitFor(() => {
      expect(box('Bill total')).toHaveFocus();
    });
    expect(box('Bill total')).toHaveAccessibleDescription(/Doesn't match/);
    expect(api.sent('POST', '/api/purchases')).toHaveLength(0);
  });

  test('a line put right takes the mark off the total too', async () => {
    const user = userEvent.setup();
    open();
    await typeBill(user, '1475');
    await user.keyboard('{F10}');
    await waitFor(() => {
      expect(box('Bill total')).toBeInvalid();
    });
    fireEvent.change(box('Cost, Neem Soap'), { target: { value: '120' } });
    expect(screen.getByText('Matches')).toBeInTheDocument();
    expect(box('Bill total')).toBeValid();
  });

  test('more paid than the bill: the cursor goes to the amount, and changing it ends it', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user);
    fireEvent.change(box('Paid now, amount 1'), { target: { value: '1400' } });
    await user.keyboard('{F2}');
    await user.keyboard('{F10}');
    const amount = box('Paid now, amount 1');
    await waitFor(() => {
      expect(amount).toHaveFocus();
    });
    expect(amount).toHaveAccessibleDescription('More than the bill total');
    fireEvent.change(amount, { target: { value: '1357' } });
    expect(amount).toBeValid();
    expect(screen.queryByText('More than the bill total')).not.toBeInTheDocument();
    expect(api.sent('POST', '/api/purchases')).toHaveLength(0);
  });

  test('keeping the old prices takes their mistakes along, and the cursor to the search', async () => {
    const user = userEvent.setup();
    open();
    await typeBill(user);
    await user.click(screen.getByRole('button', { name: 'Update the prices of Neem Soap' }));
    fireEvent.change(box('MRP, Neem Soap'), { target: { value: '0' } });
    await user.keyboard('{F10}');
    await waitFor(() => {
      expect(box('MRP, Neem Soap')).toHaveAccessibleDescription(/An MRP is more than ₹0/);
    });
    await user.click(screen.getByRole('button', { name: 'Keep the old prices of Neem Soap' }));
    expect(screen.queryByText(/An MRP is more than/)).not.toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  test.each([
    ['mrpPaise', 'too_small', 'MRP', /An MRP is more than ₹0/],
    ['mrpPaise', 'mrp_needs_inclusive_price', 'MRP', /can't go with a price before GST/],
    ['mrpPaise', 'below_wholesale', 'MRP', /Below the item's wholesale price/],
    ['mrpPaise', 'below_pack_price', 'MRP', /A pack of this item sells for more/],
    ['sellingPricePaise', 'above_mrp', 'Selling price', /Must not be above the MRP/],
    ['sellingPricePaise', 'above_pack_mrp', 'Selling price', /more than its own MRP/],
  ])('new prices the server refuses: %s %s', async (field, code, name, text) => {
    const user = userEvent.setup();
    open({
      [SAVE]: {
        status: 400,
        body: { code: 'invalid_body', fields: { [`lines.0.newPrices.${field}`]: code } },
      },
    });
    await typeBill(user);
    await user.click(screen.getByRole('button', { name: 'Update the prices of Neem Soap' }));
    fireEvent.change(box('Selling price, Neem Soap'), { target: { value: '155' } });
    await user.keyboard('{F10}');
    const refused = box(`${name}, Neem Soap`);
    await waitFor(() => {
      expect(refused).toHaveAccessibleDescription(text);
    });
    expect(refused).toHaveFocus();
  });

  const line = 'Neem Soap';
  test.each<[string, FakeAnswer, RegExp, () => HTMLElement]>([
    [
      'the same bill twice',
      { status: 409, body: { code: 'duplicate_bill' } },
      /this bill is entered already/,
      () => box('Bill number'),
    ],
    [
      'another total',
      { status: 409, body: { code: 'total_mismatch', calculatedPaise: 140_000 } },
      /the lines come to ₹1,400\.00/,
      () => box('Bill total'),
    ],
    [
      'an archived item',
      { status: 409, body: { code: 'archived', itemId: SOAP.id } },
      /an item on this bill is archived/,
      () => screen.getByRole('button', { name: `Remove ${line}` }),
    ],
    [
      'an archived supplier',
      { status: 409, body: { code: 'archived', supplierId: GUPTA.id } },
      /this supplier is archived/,
      () => combo('Supplier'),
    ],
    [
      'something gone',
      { status: 404, body: { code: 'not_found' } },
      /can't be found any more/,
      () => save(),
    ],
    ['a used key', { status: 422, body: { code: 'key_reused' } }, /saved already/, () => save()],
    [
      'a field',
      {
        status: 400,
        body: {
          code: 'invalid_body',
          fields: { 'lines.0.quantityThousandths': 'whole_units_only' },
        },
      },
      /Fix what is marked/,
      () => box(`Quantity, ${line}`),
    ],
    ['a broken server', { status: 500, body: {} }, /Couldn't save/, () => save()],
  ])('refused, %s: said, pointed at, and nothing typed is lost', async (_, refusal, text, at) => {
    const user = userEvent.setup();
    open({ [SAVE]: refusal });
    await typeBill(user);
    await user.keyboard('{F10}');
    await alertSays(text);
    await waitFor(() => {
      expect(at()).toHaveFocus();
    });
    expect(combo('Supplier')).toHaveValue('Gupta Traders');
    expect(box('Bill number')).toHaveValue('1182');
    expect(box(`Cost, ${line}`)).toHaveValue('110');
    expect(box('Bill total')).toHaveValue('1357');
  });

  test('prices changed meanwhile: today’s show, and the next save uses the new version', async () => {
    const user = userEvent.setup();
    let saves = 0;
    let read = SOAP;
    const api = open({
      [`GET /api/items/${SOAP.id}`]: () => ({ body: read }),
      [SAVE]: () => {
        saves += 1;
        return saves === 1
          ? { status: 409, body: { code: 'item_changed', itemId: SOAP.id } }
          : { status: 201, body: PURCHASE };
      },
    });
    await typeBill(user);
    await user.click(screen.getByRole('button', { name: 'Update the prices of Neem Soap' }));
    fireEvent.change(box('Selling price, Neem Soap'), { target: { value: '155' } });
    read = { ...SOAP, sellingPrice: 14_000, version: 3 };
    await user.keyboard('{F10}');
    expect(await screen.findByText(/sells at ₹140\.00/)).toBeInTheDocument();
    expect(box('Selling price, Neem Soap')).toHaveValue('155');
    await waitFor(() => {
      expect(box('Selling price, Neem Soap')).toHaveFocus();
    });
    await user.keyboard('{F10}');
    await screen.findByText(/Saved: Gupta/);
    const bodies = api.sent('POST', '/api/purchases').map((sent) => sent.body as PurchaseDraft);
    expect(bodies.map((body) => body.lines[0]?.newPrices?.itemVersion)).toEqual([2, 3]);
  });

  test('a lost answer: the entry is held as it was, and Save again sends the same one', async () => {
    const user = userEvent.setup();
    let online = false;
    const api = open({
      [SAVE]: () => (online ? { status: 201, body: PURCHASE } : { fail: true }),
    });
    await typeBill(user);
    await user.keyboard('{F10}');
    await alertSays(/never saved twice/);
    expect(box('Bill total')).toBeDisabled();
    online = true;
    await user.click(screen.getByRole('button', { name: /^Save again/ }));
    await screen.findByText(/Saved: Gupta/);
    const bodies = api.sent('POST', '/api/purchases').map((sent) => sent.body);
    expect(bodies).toHaveLength(4);
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });

  test('with the internet gone, "it may be saved" stays, and so does the entry', async () => {
    const user = userEvent.setup();
    let online = true;
    open({
      'GET /api/items/context': () => (online ? { body: ITEMS_CONTEXT } : { fail: true }),
      [SAVE]: { fail: true },
    });
    await typeBill(user);
    online = false;
    await user.keyboard('{F10}');
    await alertSays(/never saved twice/);
    // Back from another window: everything on the page is read again.
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole('alert')).toHaveTextContent(/never saved twice/);
    expect(box('Bill number')).toHaveValue('1182');
  });

  test('an entry saved after the page was left doesn’t come back on it', async () => {
    const user = userEvent.setup();
    let answer = () => undefined as unknown;
    const wait = new Promise((resolve) => {
      answer = () => {
        resolve(undefined);
      };
    });
    const { history } = open({
      [SAVE]: { status: 201, body: PURCHASE, wait },
      'GET /api/purchases': { body: { purchases: [], next: null } },
    });
    await typeBill(user);
    await user.keyboard('{F10}');
    act(() => {
      history.push('/purchases');
    });
    expect(await screen.findByText('No purchases yet')).toBeInTheDocument();
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    act(() => {
      history.push('/purchases/new');
    });
    expect(await screen.findByRole('textbox', { name: 'Bill number' })).toHaveValue('');
    expect(screen.getByText(/Scan the first item/)).toBeInTheDocument();
  });

  test('two quick presses of F10 save once', async () => {
    const user = userEvent.setup();
    const api = open();
    await typeBill(user);
    await user.keyboard('{F10}{F10}');
    await screen.findByText(/Saved: Gupta/);
    expect(api.sent('POST', '/api/purchases')).toHaveLength(1);
  });

  test('starting again asks first, however little is typed', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('combobox', { name: 'Supplier' });
    fireEvent.change(box('Bill total'), { target: { value: '1357' } });
    await user.keyboard('{Alt>}n{/Alt}');
    expect(await screen.findByRole('dialog', { name: 'Start this entry again?' })).toBeVisible();
    expect(box('Bill total')).toHaveValue('1357');
  });

  test('starting again asks first, and drops the entry', async () => {
    const user = userEvent.setup();
    open();
    await typeBill(user);
    await user.keyboard('{Alt>}n{/Alt}');
    const dialog = within(await screen.findByRole('dialog', { name: 'Start this entry again?' }));
    await user.click(dialog.getByRole('button', { name: 'Start again' }));
    expect(box('Bill number')).toHaveValue('');
    expect(screen.queryByRole('listitem', { name: /^Line/ })).not.toBeInTheDocument();
  });
});

test('the page reads in Hindi', async () => {
  await changeLanguage('hi');
  open();
  expect(await screen.findByRole('combobox', { name: 'सप्लायर' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /ख़रीद सेव करें/ })).toBeInTheDocument();
  await changeLanguage('en');
});

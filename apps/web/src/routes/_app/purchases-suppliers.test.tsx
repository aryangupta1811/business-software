import type { SupplierView } from '@business-software/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fakeApi, OWNER_SESSION, renderAt } from '../../test/fake-api';
import { GUPTA, ITEMS_CONTEXT, MANDI } from '../../test/fake-purchases';

afterEach(() => {
  vi.unstubAllGlobals();
});

const LIST = 'GET /api/suppliers';
const TAKEN = { status: 409, body: { code: 'gstin_taken' } };
const ONE = `/api/suppliers/${GUPTA.id}`;

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Edit Gupta Traders' }));
  return within(await screen.findByRole('dialog', { name: 'Edit supplier' }));
}

describe('suppliers', () => {
  test('lists them with GSTIN, state and credit days, and searches', async () => {
    const api = fakeApi(OWNER_SESSION, { [LIST]: { body: [GUPTA, MANDI] } });
    renderAt('/purchases/suppliers');
    expect(await screen.findByRole('row', { name: /Gupta Traders/ })).toHaveTextContent(
      /27ABCDE1234F1Z0Maharashtra30 days/,
    );
    expect(screen.getByRole('row', { name: /Mandi/ })).toHaveTextContent('No GSTIN');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search suppliers' }), {
      target: { value: 'gup' },
    });
    await waitFor(() => {
      expect(api.sent('GET', '/api/suppliers?q=gup')).toHaveLength(1);
    });
  });

  test('empty says what to do', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, { [LIST]: { body: [] } });
    renderAt('/purchases/suppliers');
    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
    await user.keyboard('{Alt>}n{/Alt}');
    expect(await screen.findByRole('dialog', { name: 'Add a supplier' })).toBeInTheDocument();
  });

  test('adding: mistakes show at their field, then the saved one is said', async () => {
    const user = userEvent.setup();
    const api = fakeApi(OWNER_SESSION, {
      [LIST]: { body: [GUPTA] },
      'POST /api/suppliers': { status: 201, body: MANDI },
    });
    renderAt('/purchases/suppliers');
    await user.click(await screen.findByRole('button', { name: /Add supplier/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a supplier' }));
    const add = dialog.getByRole('button', { name: 'Add supplier' });
    await user.click(add);
    expect(dialog.getByLabelText('Name')).toHaveFocus();
    expect(dialog.getByLabelText('State')).toHaveAccessibleDescription('Choose one');
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Mandi Vegetables' } });
    fireEvent.change(dialog.getByLabelText('State'), { target: { value: '27' } });
    fireEvent.change(dialog.getByLabelText('Days to pay'), { target: { value: '7.5' } });
    await user.click(add);
    expect(dialog.getByLabelText('Days to pay')).toHaveAccessibleDescription(/Enter whole days/);
    fireEvent.change(dialog.getByLabelText('Days to pay'), { target: { value: '7' } });
    await user.click(add);
    expect(await screen.findByText('Mandi Vegetables is saved.')).toBeInTheDocument();
    expect(api.sent('POST', '/api/suppliers')[0]?.body).toEqual({
      name: 'Mandi Vegetables',
      phone: null,
      gstin: null,
      stateCode: '27',
      creditDays: 7,
    });
  });

  test('someone else’s edit is shown first, and the next save is on top of it', async () => {
    const user = userEvent.setup();
    let saves = 0;
    const api = fakeApi(OWNER_SESSION, {
      [LIST]: { body: [GUPTA] },
      [`GET ${ONE}`]: { body: { ...GUPTA, creditDays: 45, version: 2 } },
      [`PUT ${ONE}`]: () => {
        saves += 1;
        return saves === 1 ? { status: 409, body: { code: 'stale' } } : { body: GUPTA };
      },
    });
    renderAt('/purchases/suppliers');
    const dialog = await openEdit(user);
    fireEvent.change(dialog.getByLabelText('Phone (optional)'), {
      target: { value: '9876500099' },
    });
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/Someone else changed/);
    expect(dialog.getByLabelText('Days to pay')).toHaveValue('45');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('Gupta Traders is saved.');
    const versions = api.sent('PUT', ONE).map(({ body }) => (body as SupplierView).version);
    expect(versions).toEqual([1, 2]);
  });

  test('a lost answer says to look before adding again, as there is no request key', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, { [LIST]: { body: [GUPTA] }, [`PUT ${ONE}`]: { fail: true } });
    renderAt('/purchases/suppliers');
    const dialog = await openEdit(user);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/Check the list/);
  });

  test('a GSTIN another supplier has is said at its field, adding or editing', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, {
      [LIST]: { body: [GUPTA] },
      'GET /api/items/context': { body: ITEMS_CONTEXT },
      'POST /api/suppliers': TAKEN,
      [`PUT ${ONE}`]: TAKEN,
    });
    renderAt('/purchases/suppliers');
    const edit = await openEdit(user);
    await user.click(edit.getByRole('button', { name: 'Save' }));
    const gstin = edit.getByLabelText('GSTIN (optional)');
    await waitFor(() => {
      expect(gstin).toHaveAccessibleDescription(/Another supplier in your list has this GSTIN/);
    });
    expect(gstin).toHaveFocus();
    expect(edit.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(edit.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: /Add supplier/ }));
    const add = within(await screen.findByRole('dialog', { name: 'Add a supplier' }));
    // The shop's own state is the likely one.
    expect(add.getByLabelText('State')).toHaveValue('27');
    fireEvent.change(add.getByLabelText('Name'), { target: { value: 'Gupta & Sons' } });
    fireEvent.change(add.getByLabelText('GSTIN (optional)'), { target: { value: GUPTA.gstin } });
    await user.click(add.getByRole('button', { name: 'Add supplier' }));
    await waitFor(() => {
      expect(add.getByLabelText('GSTIN (optional)')).toHaveAccessibleDescription(
        /Another supplier in your list has this GSTIN/,
      );
    });
    expect(add.getByLabelText('Name')).toHaveValue('Gupta & Sons');
  });

  test('restoring one whose GSTIN another supplier has now says why it can’t', async () => {
    const user = userEvent.setup();
    fakeApi(OWNER_SESSION, {
      [LIST]: { body: [{ ...GUPTA, archived: true }] },
      [`POST ${ONE}/restore`]: TAKEN,
    });
    renderAt('/purchases/suppliers');
    await user.click(await screen.findByRole('button', { name: 'Restore Gupta Traders' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Gupta Traders can't be restored: another supplier in your list has the same GSTIN.",
    );
  });

  test('archive asks first; an archived one can be restored', async () => {
    const user = userEvent.setup();
    const api = fakeApi(OWNER_SESSION, {
      [LIST]: (_, url) => ({
        body: url.includes('archived=true') ? [{ ...MANDI, archived: true }] : [GUPTA],
      }),
      [`POST ${ONE}/archive`]: { body: { ...GUPTA, archived: true } },
      [`POST /api/suppliers/${MANDI.id}/restore`]: { body: MANDI },
    });
    renderAt('/purchases/suppliers');
    await user.click(await screen.findByRole('button', { name: 'Archive Gupta Traders' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Archive Gupta Traders?' }));
    await user.click(dialog.getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Gupta Traders is archived.')).toBeInTheDocument();
    expect(api.sent('POST', `${ONE}/archive`)).toHaveLength(1);

    await user.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    await user.click(await screen.findByRole('button', { name: 'Restore Mandi Vegetables' }));
    expect(await screen.findByText('Mandi Vegetables is back in the list.')).toBeInTheDocument();
  });
});

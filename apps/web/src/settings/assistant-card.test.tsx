// The owner's switch for the assistant and the notice over it (Module 09 #17).
import type { SettingsView } from '@business-software/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { changeLanguage } from '../i18n';
import { fakeApi, OWNER_SESSION, renderAt, type FakeAnswer } from '../test/fake-api';
import { READY } from '../test/fake-assistant';

afterEach(() => {
  vi.unstubAllGlobals();
});

const VIEW: SettingsView = {
  business: {
    businessName: 'Sharma Medical',
    businessType: 'medical',
    phone: '9111111111',
    gstStatus: 'regular',
    pan: null,
    ownerName: 'Ravi Sharma',
    branchName: 'Main shop',
    address: null,
    pinCode: null,
    stateCode: '27',
    gstin: null,
    drugLicence: null,
    fssai: null,
  },
  features: [],
  security: { ownerLockMinutes: 5, staffIdleMinutes: 30 },
  stock: { negativeStock: 'warn' },
  alerts: { types: [] },
  invoices: { invoicePrefix: null },
  printing: { billLanguage: 'en', footerNote: null },
  udhaar: { overCreditLimit: 'warn' },
  assistant: { enabled: false },
  nextInvoice: { financialYear: '2026-27', sequence: 7 },
};
const PUT = '/api/settings/assistant';

function open(path = '/settings', answer?: FakeAnswer, demo = false) {
  let view = VIEW;
  const api = fakeApi(
    { ...OWNER_SESSION, ...(demo && { demo }) },
    {
      'GET /api/settings': () => ({ body: view }),
      'GET /api/branches': { body: [] },
      'GET /api/devices': { body: [] },
      'GET /api/assistant': () => ({
        body: { ...READY, block: view.assistant.enabled ? null : 'off' },
      }),
      [`PUT ${PUT}`]: (body) => {
        if (answer !== undefined) return answer;
        view = { ...view, assistant: body as SettingsView['assistant'] };
        return { body: view };
      },
    },
  );
  renderAt(path);
  return api;
}

const card = async (name = 'Assistant') => within(await screen.findByRole('region', { name }));

test('is off at first, and says what goes to Anthropic before it is turned on', async () => {
  const api = open();
  const assistant = await card();
  const toggle = assistant.getByRole('switch', { name: 'Turn on the assistant' });
  expect(toggle).not.toBeChecked();
  const notice = within(assistant.getByRole('region', { name: 'Before you turn it on' }));
  expect(notice.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'Your questions, and the shop data needed to answer them, go to Anthropic, the company that makes Claude.',
    "It only answers. It can't change anything in your shop.",
    'Each person gets answers only from what they may already see in the app.',
    'It spends at most $5 a month for your shop, then pauses until the 1st.',
  ]);
  // Ticking alone sends nothing.
  await userEvent.click(toggle);
  expect(api.sent('PUT', PUT)).toEqual([]);
  await userEvent.click(assistant.getByRole('button', { name: 'Save' }));
  expect(await assistant.findByRole('status')).toHaveTextContent('Saved');
  expect(api.sent('PUT', PUT).map(({ body }) => body)).toEqual([{ enabled: true }]);
  expect(toggle).toBeChecked();
});

test('the assistant page sends the owner to the card, and is open after the save', async () => {
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  open('/assistant');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('link', { name: 'Open Settings' }));
  const assistant = await card();
  await waitFor(() => {
    expect(scrolled.mock.contexts).toContain(document.getElementById('assistant'));
  });
  await user.click(assistant.getByRole('switch'));
  await user.click(assistant.getByRole('button', { name: 'Save' }));
  await assistant.findByRole('status');
  await user.keyboard('{Alt>}q{/Alt}');
  expect(await screen.findByRole('textbox', { name: 'Your question' })).toBeInTheDocument();
  expect(screen.queryByText('The assistant is off')).toBeNull();
});

test('opened from the menu, Settings stays at its top', async () => {
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  open();
  await card();
  expect(scrolled).not.toHaveBeenCalled();
});

test('the demo shop refuses the change, and the banner says why', async () => {
  open('/settings', { status: 403, body: { code: 'demo_refused' } }, true);
  const assistant = await card();
  await userEvent.click(assistant.getByRole('switch'));
  await userEvent.click(assistant.getByRole('button', { name: 'Save' }));
  const banner = within(screen.getByRole('region', { name: 'Public demo' }));
  expect(await banner.findByRole('alert')).toHaveTextContent(
    'This is switched off in the public demo',
  );
  expect(assistant.getByRole('alert')).toBeInTheDocument();
});

test('in Hindi', async () => {
  await changeLanguage('hi');
  open();
  const assistant = await card('असिस्टेंट');
  expect(assistant.getByRole('switch', { name: 'असिस्टेंट चालू करें' })).not.toBeChecked();
  expect(assistant.getByText(/Anthropic को जाते हैं/)).toBeInTheDocument();
  expect(assistant.getByText(/ज़्यादा से ज़्यादा \$5 ख़र्च/)).toBeInTheDocument();
});

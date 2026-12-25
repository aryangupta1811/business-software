import { gstReport, type GstSummaryView } from '@business-software/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import i18next from 'i18next';
import { fakeApi, OWNER_SESSION, renderAt, STAFF_SESSION } from '../../test/fake-api';

// Made up, with correct check digits.
const GSTIN = '27ABCDE1234F1Z0';
const KARNATAKA = '29ABCDE1234F1ZW';
const SUMMARY = 'GET /api/gst/summary';
const EXPORT = 'POST /api/gst/export';

const sold = (rupees: number) => ({
  taxablePaise: rupees * 100,
  cgstPaise: rupees * 9,
  sgstPaise: rupees * 9,
  igstPaise: 0,
  totalPaise: rupees * 118,
});
const line = {
  registered: false,
  interState: false,
  large: false,
  placeOfSupplyStateCode: '27',
  rateBasisPoints: 1_800,
  hsn: '1905',
  unit: 'kg',
  quantityThousandths: 1_000,
};
const document = { document: 'tax_invoice' as const, count: 1, roundOffPaise: 0 };

const VIEW: GstSummaryView = {
  from: '2026-12-01',
  to: '2026-12-31',
  finished: false,
  gstin: GSTIN,
  registrations: [{ gstin: GSTIN, branchNames: ['Main shop'] }],
  gstStatus: 'regular',
  filesReturn: true,
  report: gstReport(
    [
      { source: 'bill', ...line, ...sold(1_000) },
      { source: 'bill', ...line, registered: true, ...sold(500) },
      { source: 'credit_note', ...line, registered: true, ...sold(100) },
    ],
    [
      { source: 'bill', ...document, count: 2, ...sold(1_500), grandTotalPaise: 177_000 },
      { source: 'credit_note', ...document, ...sold(100), grandTotalPaise: 11_800 },
    ],
  ),
  documents: [
    { source: 'bill', from: '26-27/1', to: '26-27/3', total: 3, cancelled: 1 },
    { source: 'credit_note', from: '26-27/C1', to: '26-27/C1', total: 1, cancelled: 0 },
  ],
  purchases: { bills: 2, cancelled: 0, claimable: sold(200), notClaimable: sold(0) },
};
const EMPTY: GstSummaryView = {
  ...VIEW,
  report: gstReport([], []),
  documents: [],
  purchases: { bills: 0, cancelled: 0, claimable: sold(0), notClaimable: sold(0) },
};

/** The addresses the summary was asked at. */
const asked = (api: ReturnType<typeof fakeApi>) =>
  api.fetchMock.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/gst/summary'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T06:30:00Z') });
});

afterEach(async () => {
  vi.useRealTimers();
  await act(() => i18next.changeLanguage('en'));
});

test('shows each table, and rows that add up to the total', async () => {
  const api = fakeApi(OWNER_SESSION, { [SUMMARY]: { body: VIEW } });
  renderAt('/gst');
  const table = await screen.findByRole('table', { name: 'Sales by GSTR-1 table' });
  expect(asked(api)).toEqual(['/api/gst/summary?month=2026-12&span=month']);
  expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument();
  const row = (name: RegExp) => within(table).getByRole('row', { name });
  expect(row(/To businesses with a GSTIN/)).toHaveTextContent(/Table 4.*₹500\.00.*₹590\.00/);
  expect(row(/Returns from businesses/)).toHaveTextContent(/Table 9B.*-₹100\.00.*-₹118\.00/);
  expect(row(/^Total/)).toHaveTextContent(/₹1,400\.00.*0.*₹126\.00.*₹126\.00.*₹1,652\.00/);
  expect(screen.getByText('26-27/1 to 26-27/3')).toBeInTheDocument();
  expect(screen.getByText('3 used, 1 cancelled')).toBeInTheDocument();
  expect(screen.getByText(/This period isn't over yet/)).toBeInTheDocument();
  expect(screen.getByText('Ask your CA to check this before filing')).toBeInTheDocument();
  // One GSTIN: nothing to choose.
  expect(screen.queryByLabelText('GSTIN')).not.toBeInTheDocument();
});

test('steps through months and quarters, never into one that has not started', async () => {
  const user = userEvent.setup();
  const api = fakeApi(OWNER_SESSION, { [SUMMARY]: { body: VIEW } });
  const history = renderAt('/gst');
  const later = await screen.findByRole('button', { name: 'Later period' });
  expect(later).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Earlier period' }));
  expect(await screen.findByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
  expect(later).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Quarter' }));
  expect(await screen.findByRole('heading', { name: 'Oct 2026 to Dec 2026' })).toBeInTheDocument();
  expect(later).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Earlier period' }));
  expect(
    await screen.findByRole('heading', { name: /^Jul 2026 to Sept? 2026$/ }),
  ).toBeInTheDocument();
  await waitFor(() => {
    expect(asked(api).at(-1)).toBe('/api/gst/summary?month=2026-07&span=quarter');
  });
  expect(history.location.search).toContain('span=quarter');
});

test('with several GSTINs, one is chosen and its file is the one downloaded', async () => {
  const user = userEvent.setup();
  const registrations = [...VIEW.registrations, { gstin: KARNATAKA, branchNames: ['Second'] }];
  const createObjectURL = vi.fn(() => 'blob:made-up');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
  const saved = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const api = fakeApi(OWNER_SESSION, {
    [SUMMARY]: (_body, url) => ({
      body: { ...VIEW, registrations, gstin: url.includes(KARNATAKA) ? KARNATAKA : GSTIN },
    }),
    [EXPORT]: { headers: { 'content-disposition': 'attachment; filename="gst-made-up.xlsx"' } },
  });
  renderAt('/gst');
  const choice = await screen.findByLabelText('GSTIN');
  expect(choice).toHaveValue(GSTIN);
  await user.selectOptions(choice, KARNATAKA);
  expect(choice).toHaveValue(KARNATAKA);
  const button = screen.getByRole('button', { name: 'Download Excel file' });
  await waitFor(() => {
    expect(button).toBeEnabled();
  });
  await user.click(button);
  expect(await screen.findByText('gst-made-up.xlsx is in your downloads.')).toBeInTheDocument();
  expect(saved).toHaveBeenCalledOnce();
  expect(api.sent('POST', '/api/gst/export')).toMatchObject([
    {
      body: { month: '2026-12', span: 'month', gstin: KARNATAKA },
      headers: { 'x-csrf-token': OWNER_SESSION.csrfToken },
    },
  ]);
  // The words belong to that file, not to another month.
  await user.click(screen.getByRole('button', { name: 'Earlier period' }));
  expect(screen.queryByText(/is in your downloads/)).not.toBeInTheDocument();
});

test('says so when the file could not be made', async () => {
  const user = userEvent.setup();
  let answer: { fail?: boolean; status?: number; body?: unknown } = { fail: true };
  fakeApi(OWNER_SESSION, { [SUMMARY]: { body: VIEW }, [EXPORT]: () => answer });
  renderAt('/gst');
  const button = await screen.findByRole('button', { name: 'Download Excel file' });
  await waitFor(() => {
    expect(button).toBeEnabled();
  });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach the server");
  answer = { status: 500, body: {} };
  await user.click(button);
  await waitFor(() => {
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't make the file");
  });
});

test('an empty month still has a file, for a nil return', async () => {
  fakeApi(OWNER_SESSION, { [SUMMARY]: { body: EMPTY } });
  renderAt('/gst?month=2026-06');
  expect(await screen.findByText(/No bills in this period. You can still download/)).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download Excel file' })).toBeEnabled();
});

test('a composition shop sees its sales, and no GSTR-1 table', async () => {
  const report = gstReport(
    [],
    [
      {
        ...document,
        source: 'bill',
        document: 'bill_of_supply',
        ...sold(0),
        taxablePaise: 11_800,
        totalPaise: 11_800,
        grandTotalPaise: 11_800,
      },
    ],
  );
  const purchases = { ...VIEW.purchases, claimable: sold(0), notClaimable: sold(200) };
  fakeApi(OWNER_SESSION, {
    [SUMMARY]: {
      body: { ...VIEW, gstStatus: 'composition', filesReturn: false, report, purchases },
    },
  });
  renderAt('/gst');
  expect(await screen.findByText(/on the composition scheme/)).toBeInTheDocument();
  expect(screen.getByText('₹118.00')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByText("GST you can't claim back").parentElement).toHaveTextContent('₹36.00');
});

test('staff have no link to it and cannot open it', async () => {
  const api = fakeApi(STAFF_SESSION, { [SUMMARY]: { body: VIEW } });
  renderAt('/gst');
  expect(await screen.findByText("You can't open this page")).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'GST summary' })).not.toBeInTheDocument();
  expect(asked(api)).toEqual([]);
});

test('reads in Hindi', async () => {
  fakeApi(OWNER_SESSION, { [SUMMARY]: { body: VIEW } });
  renderAt('/gst');
  await screen.findByRole('table');
  await act(() => i18next.changeLanguage('hi'));
  expect(screen.getByRole('table', { name: 'GSTR-1 की तालिकाओं के हिसाब से बिक्री' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Excel फ़ाइल डाउनलोड करें' })).toBeVisible();
});

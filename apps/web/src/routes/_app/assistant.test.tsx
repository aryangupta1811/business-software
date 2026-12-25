// The assistant page (P3 design section 6; Module 09): asking, following the answer, what it was
// read from, and every reason there is none.
import {
  addMonth,
  businessDate,
  type ActiveSession,
  type AssistantStatus,
} from '@business-software/shared';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { changeLanguage } from '../../i18n';
import { dateWords } from '../../lib/dates';
import {
  fakeApi,
  OWNER_SESSION,
  renderAt,
  STAFF_SESSION,
  type FakeAnswer,
} from '../../test/fake-api';
import { answerStream, CHAT_ID, chatOf, READY, streamOf, turnOf } from '../../test/fake-assistant';

afterEach(() => {
  vi.unstubAllGlobals();
});

const ASK = '/api/assistant/questions';
const CHAT = `/api/assistant/chats/${CHAT_ID}`;
const HERE = `/assistant?chat=${CHAT_ID}`;

const staffWith = (...permissions: ActiveSession['permissions']): ActiveSession => ({
  ...STAFF_SESSION,
  permissions: ['session.own', 'assistant.use', ...permissions],
});

/** Opens the page. `answers` are the answers to each question sent, in turn. */
function open({
  path = '/assistant',
  session = OWNER_SESSION,
  status = {},
  answers = [],
  routes = {},
}: {
  path?: string;
  session?: ActiveSession;
  status?: Partial<AssistantStatus>;
  answers?: FakeAnswer[];
  routes?: Parameters<typeof fakeApi>[1];
} = {}) {
  const left = [...answers];
  const api = fakeApi(session, {
    'GET /api/assistant': { body: { ...READY, ...status } },
    [`GET ${CHAT}`]: { body: chatOf(turnOf()) },
    [`POST ${ASK}`]: () => left.shift() ?? { status: 500, body: { code: 'no_answer_left' } },
    ...routes,
  });
  const history = renderAt(path);
  return { api, history, asked: () => api.sent('POST', ASK).map(({ body }) => body) };
}

const box = () => screen.findByRole('textbox', { name: 'Your question' });
const exchange = async (question: string) =>
  within(await screen.findByRole('article', { name: question }));

// --- Asking -------------------------------------------------------------------------------------

test('a question is sent, its lookups and words show as they come, and the chat gets its address', async () => {
  const answer = answerStream();
  const { history, asked } = open({ answers: [{ stream: answer.stream }] });
  const user = userEvent.setup();
  await user.type(await box(), 'Which item sold the most?{Enter}');

  const card = await exchange('Which item sold the most?');
  expect(card.getByText('Working on it…')).toBeInTheDocument();
  expect(asked()).toEqual([
    {
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      chatId: null,
      question: 'Which item sold the most?',
    },
  ]);
  // The box is empty and keeps the focus; the next question can be typed but not sent.
  const field = await box();
  expect(field).toHaveFocus();
  expect(field).toHaveValue('');
  await user.type(field, 'And today?{Enter}');
  expect(field).toHaveValue('And today?');
  expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
  expect(asked()).toHaveLength(1);

  answer.send({ type: 'lookup', tool: 'top_items' });
  expect(await card.findByText('Looking at which items sell…')).toBeInTheDocument();
  answer.send({ type: 'text', text: 'Let me ' }, { type: 'text', text: 'check.' });
  expect(await card.findByText('Let me check.')).toBeInTheDocument();
  expect(card.queryByText('Looking at which items sell…')).toBeNull();
  // That was a remark, not the answer.
  answer.send({ type: 'restart' }, { type: 'lookup', tool: 'sales' });
  expect(await card.findByText('Looking at sales…')).toBeInTheDocument();
  expect(card.queryByText('Let me check.')).toBeNull();
  answer.send({ type: 'text', text: 'Rice sold' });
  expect(await card.findByText('Rice sold')).toBeInTheDocument();

  answer.send({ type: 'done', turn: turnOf({ answer: 'Rice sold the most.' }) });
  answer.end();
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  await waitFor(() => {
    expect(history.location.search).toBe(`?chat=${CHAT_ID}`);
  });
  expect(screen.getAllByRole('article')).toHaveLength(1);
  // What was typed meanwhile is still there and can go now.
  expect(field).toHaveFocus();
  expect(field).toHaveValue('And today?');
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  });
});

test('the next question goes to the open chat and joins it once', async () => {
  const next = turnOf({ question: 'And today?', answer: 'Dal, today.' });
  const { api, asked } = open({
    path: HERE,
    answers: [{ stream: streamOf({ type: 'text', text: 'Dal' }, { type: 'done', turn: next }) }],
  });
  const user = userEvent.setup();
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  await user.type(await box(), 'And today?');
  await user.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText('Dal, today.')).toBeInTheDocument();
  expect(asked()).toEqual([expect.objectContaining({ chatId: CHAT_ID, question: 'And today?' })]);
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(await box()).toHaveFocus();
  // The side list and the month's money are read again.
  await waitFor(() => {
    expect(api.sent('GET', '/api/assistant')).toHaveLength(2);
  });
});

test('Shift+Enter and choosing a Hindi word with Enter do not send', async () => {
  const { asked } = open();
  const user = userEvent.setup();
  const field = await box();
  await user.type(field, 'one{Shift>}{Enter}{/Shift}two');
  expect(field).toHaveValue('one\ntwo');
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  expect(asked()).toEqual([]);
  // Only spaces are no question either, and Enter adds no empty line.
  await user.clear(field);
  await user.type(field, '   ');
  const enter = createEvent.keyDown(field, { key: 'Enter' });
  fireEvent(field, enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(asked()).toEqual([]);
});

test('two Enters before the page has drawn itself again ask once', async () => {
  const { asked } = open({ answers: [{ stream: answerStream().stream }] });
  const field = await box();
  await userEvent.type(field, 'Which item sold the most?');
  act(() => {
    for (let press = 0; press < 2; press += 1) {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
  });
  await exchange('Which item sold the most?');
  expect(asked()).toHaveLength(1);
});

test('an answer the chat already shows is not added twice', async () => {
  const turn = turnOf();
  open({
    path: HERE,
    answers: [{ stream: streamOf({ type: 'done', turn: { ...turn, answer: 'Rice, 40 kg.' } }) }],
    routes: { [`GET ${CHAT}`]: { body: chatOf(turn) } },
  });
  await screen.findByText('Rice sold the most.');
  await userEvent.type(await box(), 'Which item sold the most?{Enter}');
  expect(await screen.findByText('Rice, 40 kg.')).toBeInTheDocument();
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

test('the box stops at 500 letters and counts them near the end', async () => {
  open();
  const field = await box();
  expect(field).toHaveAttribute('maxlength', '500');
  fireEvent.change(field, { target: { value: 'x'.repeat(399) } });
  expect(screen.queryByText(/of 500 letters/)).toBeNull();
  fireEvent.change(field, { target: { value: 'x'.repeat(450) } });
  expect(screen.getByText('450 of 500 letters')).toBeInTheDocument();
});

test('an answer goes on while the person is on another page', async () => {
  const answer = answerStream();
  const { history } = open({ answers: [{ stream: answer.stream }] });
  const user = userEvent.setup();
  await user.type(await box(), 'Which item sold the most?{Enter}');
  await exchange('Which item sold the most?');
  await user.click(screen.getByRole('link', { name: /^Bills/ }));
  await screen.findByRole('heading', { level: 1, name: 'Bills' });
  answer.send({ type: 'text', text: 'Rice' });
  await user.keyboard('{Alt>}q{/Alt}');
  expect(await screen.findByText('Rice')).toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: /^Bills/ }));
  answer.send({ type: 'done', turn: turnOf() });
  answer.end();
  // It doesn't pull the person back.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(history.location.pathname).toBe('/bills');
});

test('an answer still coming after a logout never reaches the next person', async () => {
  const answer = answerStream();
  let loggedOut = false;
  open({
    answers: [{ stream: answer.stream }],
    routes: {
      'POST /api/logout': () => {
        loggedOut = true;
        return { status: 204 };
      },
      // Someone else has logged in by the time the login page looks.
      'GET /api/session': () => ({ body: loggedOut ? staffWith() : OWNER_SESSION }),
    },
  });
  const user = userEvent.setup();
  await user.type(await box(), 'What is my profit?{Enter}');
  await exchange('What is my profit?');
  await user.click(screen.getByRole('button', { name: /^Log out/ }));
  await screen.findByRole('heading', { level: 1, name: 'Home' });
  await user.keyboard('{Alt>}q{/Alt}');
  expect(await box()).toBeInTheDocument();
  expect(screen.queryByText('What is my profit?')).toBeNull();
  answer.send(
    { type: 'text', text: 'It is' },
    { type: 'done', turn: turnOf({ question: 'What is my profit?' }) },
  );
  answer.end();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByText('What is my profit?')).toBeNull();
  // Nor does it keep the next person from asking.
  expect(screen.getByText('Enter sends. Shift+Enter starts a new line.')).toBeInTheDocument();
});

test('the conversation is a live region that stays silent while the words stream in', async () => {
  const answer = answerStream();
  open({ answers: [{ stream: answer.stream }] });
  await userEvent.type(await box(), 'Which item sold the most?{Enter}');
  const log = await screen.findByRole('log', { name: 'Conversation' });
  answer.send({ type: 'text', text: 'Rice sold' });
  const streaming = await within(log).findByText('Rice sold');
  expect(streaming.closest('[aria-live="off"]')).toHaveAttribute('aria-busy', 'true');
  answer.send({ type: 'done', turn: turnOf() });
  answer.end();
  // The finished answer lands in the same region, so it is read out once.
  const finished = await within(log).findByText('Rice sold the most.');
  expect(finished.closest('[aria-live="off"]')).toBeNull();
  await screen.findByRole('link', { name: /^Assistant/ });
  expect(screen.getByRole('log')).toBe(log);
});

// --- Under an answer ----------------------------------------------------------------------------

test('what an answer was read from is folded under it, and a refused lookup says only that', async () => {
  const turn = turnOf({
    lookups: [
      {
        tool: 'top_items',
        scope: { from: '2026-12-01', to: '2026-12-25', by: 'quantity' },
        refused: false,
      },
      { tool: 'salaries', scope: {}, refused: true },
    ],
  });
  open({ path: HERE, routes: { [`GET ${CHAT}`]: { body: chatOf(turn) } } });
  const summary = await screen.findByText('Looked at: Top items, Salaries');
  const details = summary.closest('details');
  expect(details).not.toHaveAttribute('open');
  await userEvent.click(summary);
  expect(details).toHaveAttribute('open');
  const [items, salaries] = within(details as HTMLElement).getAllByRole('listitem');
  expect(items).toHaveTextContent('Top items1 Dec 2026 to 25 Dec 2026 · by quantity');
  expect(salaries).toHaveTextContent('SalariesNot available to you');
});

test('numbers that no lookup returned are pointed out', async () => {
  open({
    path: HERE,
    routes: { [`GET ${CHAT}`]: { body: chatOf(turnOf({ uncheckedNumbers: ['1,234', '56.5'] })) } },
  });
  expect(await screen.findByText('Check these numbers: 1,234 · 56.5')).toBeVisible();
});

test.each([
  ['refused', "The assistant can't answer some or all of this for you."],
  ['limit', /^This needed more lookups/],
  ['failed', "The assistant couldn't finish this answer."],
] as const)(
  'an answer that ended as %s says so, with an empty answer too',
  async (outcome, words) => {
    open({
      path: HERE,
      routes: { [`GET ${CHAT}`]: { body: chatOf(turnOf({ outcome, answer: '' })) } },
    });
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Ask again' })).toHaveLength(
      outcome === 'failed' ? 1 : 0,
    );
  },
);

test('"Ask again" sends the same question as a new one', async () => {
  const failed = turnOf({ outcome: 'failed', answer: 'Rice' });
  const { asked } = open({
    answers: [
      { stream: streamOf({ type: 'done', turn: failed }) },
      { stream: streamOf({ type: 'done', turn: turnOf({ answer: 'Rice, 40 kg.' }) }) },
    ],
  });
  const user = userEvent.setup();
  await user.type(await box(), 'Which item sold the most?{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Ask again' }));
  expect(await screen.findByText('Rice, 40 kg.')).toBeInTheDocument();
  const [first, second] = asked() as { requestKey: string; question: string; chatId: string }[];
  expect(second).toMatchObject({ question: 'Which item sold the most?', chatId: CHAT_ID });
  expect(second?.requestKey).not.toBe(first?.requestKey);
  expect(await box()).toHaveFocus();
});

// --- When it goes wrong -------------------------------------------------------------------------

test('a dropped connection is tried again once by itself, with the same key', async () => {
  const broken = answerStream();
  const { asked } = open({
    answers: [
      { stream: broken.stream },
      { stream: streamOf({ type: 'done', turn: turnOf({ answer: 'Rice, 40 kg.' }) }) },
    ],
  });
  await userEvent.type(await box(), 'Which item sold the most?{Enter}');
  broken.send({ type: 'text', text: 'Rice, 4' });
  expect(await screen.findByText('Rice, 4')).toBeInTheDocument();
  broken.drop();
  expect(await screen.findByText('The connection broke. Trying again…')).toBeInTheDocument();
  expect(screen.queryByText('Rice, 4')).toBeNull();
  expect(await screen.findByText('Rice, 40 kg.')).toBeInTheDocument();
  expect(asked()).toHaveLength(2);
  expect(asked()[1]).toEqual(asked()[0]);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('after the second failure it says so, and "Try again" still uses the same key', async () => {
  const { asked } = open({
    answers: [
      { fail: true },
      // Ends without its last event: cut off too.
      { stream: streamOf({ type: 'text', text: 'Ri' }) },
      { stream: streamOf({ type: 'done', turn: turnOf() }) },
    ],
  });
  const user = userEvent.setup();
  await user.type(await box(), 'Which item sold the most?{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The connection broke before the answer was finished.',
  );
  expect(asked()).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  expect(new Set(asked().map((body) => (body as { requestKey: string }).requestKey)).size).toBe(1);
  expect(await box()).toHaveFocus();
});

test.each([
  [409, { code: 'busy' }, /^Your last question is still being answered/],
  [429, { code: 'too_many_questions', retryAfterMinutes: 12 }, /Try again in 12 minutes\.$/],
  [429, { code: 'too_many_questions', retryAfterMinutes: 1 }, /Try again in 1 minute\.$/],
  [500, { code: 'server' }, "Couldn't get an answer. Try again."],
])('a question refused with %i %o says why and is not sent again', async (status, body, words) => {
  const { asked } = open({ answers: [{ status, body }] });
  await userEvent.type(await box(), 'Which item sold the most?{Enter}');
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText(words)).toBeInTheDocument();
  expect(within(alert).getByRole('button', { name: 'Try again' })).toBeEnabled();
  expect(asked()).toHaveLength(1);
});

test('a key the server has used for another question is replaced', async () => {
  const { asked } = open({
    answers: [
      { status: 422, body: { code: 'key_reused' } },
      { stream: streamOf({ type: 'done', turn: turnOf() }) },
    ],
  });
  const user = userEvent.setup();
  await user.type(await box(), 'Which item sold the most?{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  const [first, second] = asked() as { requestKey: string }[];
  expect(second?.requestKey).not.toBe(first?.requestKey);
});

test('a chat that is gone offers a new one, on opening it and on asking in it', async () => {
  const { history } = open({
    path: HERE,
    routes: { [`GET ${CHAT}`]: { status: 404, body: { code: 'not_found' } } },
  });
  const user = userEvent.setup();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("This chat isn't here any more.");
  await user.click(within(alert).getByRole('button', { name: 'New chat' }));
  expect(await screen.findByRole('heading', { name: 'Ask about your shop' })).toBeInTheDocument();
  expect(history.location.search).toBe('');
});

test('asking in a chat that just went away offers a new one', async () => {
  open({ path: HERE, answers: [{ status: 404, body: { code: 'not_found' } }] });
  const user = userEvent.setup();
  await screen.findByText('Rice sold the most.');
  await user.type(await box(), 'And today?{Enter}');
  const alert = await screen.findByRole('alert');
  expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
  await user.click(within(alert).getByRole('button', { name: 'New chat' }));
  expect(await screen.findByRole('heading', { name: 'Ask about your shop' })).toBeInTheDocument();
  expect(screen.queryByText('And today?')).toBeNull();
});

test('the page says when it could not load, and tries again', async () => {
  let up = false;
  open({
    routes: {
      'GET /api/assistant': () => (up ? { body: READY } : { status: 500, body: { code: 'x' } }),
    },
  });
  await screen.findByRole('alert');
  up = true;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await box()).toHaveFocus();
});

// --- When it can't be asked ---------------------------------------------------------------------

test('turned off: the owner gets the way to its card in Settings, staff ask the owner', async () => {
  const { history } = open({ status: { block: 'off' } });
  expect(await screen.findByRole('heading', { name: 'The assistant is off' })).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
  // No examples to press either.
  expect(screen.queryByRole('list', { name: 'Questions to start with' })).toBeNull();
  await userEvent.click(screen.getByRole('link', { name: 'Open Settings' }));
  expect(history.location.pathname + history.location.hash).toBe('/settings#assistant');
});

test('turned off, for staff', async () => {
  open({ session: staffWith(), status: { block: 'off', usedPercent: null } });
  expect(await screen.findByText('Ask the owner to turn it on in Settings.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open Settings' })).toBeNull();
});

test('not set up on this server', async () => {
  open({ status: { block: 'not_set_up' } });
  expect(
    await screen.findByRole('heading', { name: "The assistant isn't set up yet" }),
  ).toBeInTheDocument();
});

test("the month's money used up: until the 1st, with past chats still open", async () => {
  open({ path: HERE, status: { block: 'month_used_up', usedPercent: 100 } });
  const nextMonth = addMonth(businessDate(new Date()).slice(0, 7), 1);
  expect(
    await screen.findByText(new RegExp(`from ${dateWords('en').day(`${nextMonth}-01`)}\\.$`)),
  ).toBeInTheDocument();
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test.each(['off', 'not_set_up', 'month_used_up'] as const)(
  'a question refused with %s changes the page to say so',
  async (block) => {
    const refused = { status: 409, body: { code: block } };
    let blocked = false;
    const { asked } = open({
      routes: {
        'GET /api/assistant': () => ({ body: { ...READY, block: blocked ? block : null } }),
        [`POST ${ASK}`]: () => {
          blocked = true;
          return refused;
        },
      },
    });
    await userEvent.type(await box(), 'Which item sold the most?{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('textbox')).toBeNull();
    });
    expect(asked()).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test.each([
  [79.9, null],
  [80, '80% of this month'],
  [99.7, '99% of this month'],
  [null, null],
])('the owner is warned from 80%% used (%s)', async (usedPercent, words) => {
  open({ status: { usedPercent } });
  await box();
  const warning = screen.queryByText(/of this month's assistant budget is used/);
  if (words === null) expect(warning).toBeNull();
  else expect(warning).toHaveTextContent(words);
});

// --- Chats and starting questions ---------------------------------------------------------------

test('past chats are listed, open by their address, and Alt+N starts a new one', async () => {
  const { api, history } = open({
    status: {
      chats: [
        {
          id: CHAT_ID,
          title: 'Which item sold the most?',
          lastAskedAt: '2026-11-19T06:30:00.000Z',
        },
      ],
    },
  });
  const user = userEvent.setup();
  const chats = within(await screen.findByRole('navigation', { name: 'Past chats' }));
  const link = chats.getByRole('link', { name: /^Which item sold the most\?/ });
  expect(link).toHaveTextContent('19 Nov 2026');
  await user.click(link);
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
  expect(history.location.search).toBe(`?chat=${CHAT_ID}`);
  expect(link).toHaveAttribute('aria-current', 'page');
  expect(api.sent('GET', CHAT)).toHaveLength(1);
  await user.keyboard('{Alt>}n{/Alt}');
  expect(await screen.findByRole('heading', { name: 'Ask about your shop' })).toBeInTheDocument();
  expect(history.location.search).toBe('');
  expect(await box()).toHaveFocus();
});

test('an address that is not a chat opens a new one', async () => {
  const { api } = open({ path: '/assistant?chat=../../settings' });
  expect(await screen.findByRole('heading', { name: 'Ask about your shop' })).toBeInTheDocument();
  expect(api.fetchMock.mock.calls.filter(([url]) => url.includes('/chats/'))).toEqual([]);
});

const examples = async () =>
  within(await screen.findByRole('list', { name: 'Questions to start with' }))
    .getAllByRole('button')
    .map((button) => button.textContent);

test('the owner gets six questions to start with, and one press asks', async () => {
  const { asked } = open({ answers: [{ stream: streamOf({ type: 'done', turn: turnOf() }) }] });
  expect(await examples()).toEqual([
    "How are today's sales compared with yesterday?",
    'Which item sold the most this month?',
    'Who was our top customer this month, and what did they buy most?',
    'Who owes us the most udhaar?',
    'What will run out of stock this week?',
    'Who took the most leave this month?',
  ]);
  await userEvent.click(screen.getByRole('button', { name: 'Who owes us the most udhaar?' }));
  expect(asked()).toEqual([expect.objectContaining({ question: 'Who owes us the most udhaar?' })]);
  expect(await box()).toHaveFocus();
  expect(await screen.findByText('Rice sold the most.')).toBeInTheDocument();
});

test('staff are only offered what their own login can answer', async () => {
  open({ session: staffWith() });
  expect(await examples()).toEqual([
    'How many days off have I taken this month?',
    'What was my salary last month?',
    'How much of my advance is left to pay back?',
    'When is Diwali this year?',
  ]);
});

test('staff who may see sales and stock are offered those first', async () => {
  open({ session: staffWith('billing.sell', 'dashboard.sales', 'items.view', 'stock.view') });
  expect((await examples()).slice(0, 3)).toEqual([
    "How are today's sales compared with yesterday?",
    'Which item sold the most this month?',
    'What will run out of stock this week?',
  ]);
});

// --- Who may, and Hindi -------------------------------------------------------------------------

test('the menu and Alt+Q open it for whoever may use it', async () => {
  fakeApi(OWNER_SESSION, { 'GET /api/assistant': { body: READY } });
  const history = renderAt('/');
  const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
  const link = nav.getByRole('link', { name: /^Assistant/ });
  expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+Q');
  await userEvent.keyboard('{Alt>}q{/Alt}');
  expect(await box()).toBeInTheDocument();
  expect(history.location.pathname).toBe('/assistant');
  expect(link).toHaveAttribute('aria-current', 'page');
});

test('without the switch there is no menu entry, no shortcut and no page', async () => {
  const api = fakeApi(STAFF_SESSION, {});
  const history = renderAt('/');
  const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
  expect(nav.queryByRole('link', { name: /^Assistant/ })).toBeNull();
  await userEvent.keyboard('{Alt>}q{/Alt}');
  expect(history.location.pathname).toBe('/');
  act(() => {
    history.push('/assistant');
  });
  expect(
    await screen.findByRole('heading', { name: "You can't open this page" }),
  ).toBeInTheDocument();
  expect(api.sent('GET', '/api/assistant')).toEqual([]);
});

test('in Hindi', async () => {
  await changeLanguage('hi');
  const answer = answerStream();
  open({ answers: [{ stream: answer.stream }], status: { usedPercent: 85 } });
  const user = userEvent.setup();
  expect(await screen.findByText(/इस महीने के असिस्टेंट के बजट का 85%/)).toBeInTheDocument();
  await user.type(
    await screen.findByRole('textbox', { name: 'आपका सवाल' }),
    'सबसे ज़्यादा क्या बिका?{Enter}',
  );
  answer.send({ type: 'lookup', tool: 'sales' });
  expect(await screen.findByText('बिक्री देखी जा रही है…')).toBeInTheDocument();
  answer.send({
    type: 'done',
    turn: turnOf({
      question: 'सबसे ज़्यादा क्या बिका?',
      answer: 'चावल सबसे ज़्यादा बिका।',
      lookups: [{ tool: 'sales', scope: { from: '2026-12-01', to: '2026-12-31' }, refused: false }],
      uncheckedNumbers: ['40'],
    }),
  });
  answer.end();
  expect(await screen.findByText('चावल सबसे ज़्यादा बिका।')).toBeInTheDocument();
  expect(screen.getByText('ये नंबर जाँच लें: 40')).toBeInTheDocument();
  await user.click(screen.getByText('कहाँ देखा: बिक्री'));
  expect(screen.getByText('दिसंबर 2026')).toBeInTheDocument();
});

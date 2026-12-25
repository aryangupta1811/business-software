// Integration test on a throwaway PostgreSQL (ADR 0013): the assistant from question to saved
// answer (P3.3, P3.5; ADR 0056). Claude is a stand-in that plays a script; the lookups are made up
// here and tested for real in tools/. model.test.ts runs the real SDK.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type Anthropic from '@anthropic-ai/sdk';
import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  BUSINESS_CAP_MICRO_USD,
  MAX_LOOKUPS,
  PERMISSIONS,
  type AssistantChatView,
  type AssistantEvent,
  type AssistantStatus,
  type AssistantTurn,
} from '@business-software/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashToken } from '../auth/tokens.js';
import type { Caller, SessionResolver } from '../http/session.js';
import { FakeClock } from '../testing/browser.js';
import { ChatService, type Lookups } from './chat.service.js';
import { MODEL } from './cost.js';
import { ModelError, type ChatModel, type ModelRequest } from './model.js';

const CSRF = 'csrf-token-for-tests';
const headerSessions: SessionResolver = {
  resolve(request: IncomingMessage) {
    const header = request.headers['x-test-caller'];
    return Promise.resolve(typeof header === 'string' ? (JSON.parse(header) as Caller) : null);
  },
  recordActivity: () => Promise.resolve(),
};

const USAGE = {
  input_tokens: 100,
  cache_creation_input_tokens: 1000,
  cache_read_input_tokens: 5000,
  output_tokens: 200,
} as Anthropic.Usage;
/** 100 × 2 + 1000 × 2.5 + 5000 × 0.1 + 200 × 10. */
const CALL_COST = 5200;

type Block = Anthropic.Message['content'][number];
type Step = (request: ModelRequest, onText: (text: string) => void) => Promise<Anthropic.Message>;

const message = (content: Block[], stop: Anthropic.StopReason): Anthropic.Message =>
  ({ content, stop_reason: stop, usage: USAGE, model: MODEL }) as unknown as Anthropic.Message;
const textBlock = (text: string) => ({ type: 'text', text, citations: null }) as Block;
/** An answer that comes in two pieces. */
const says =
  (text: string, stop: Anthropic.StopReason = 'end_turn'): Step =>
  (_request, onText) => {
    onText(text.slice(0, 3));
    onText(text.slice(3));
    return Promise.resolve(message([textBlock(text)], stop));
  };
const looks =
  (...asked: { name: string; input?: unknown; saying?: string }[]): Step =>
  (_request, onText) => {
    const blocks = asked.flatMap(({ name, input = {}, saying }, index): Block[] => {
      if (saying !== undefined) onText(saying);
      return [
        ...(saying === undefined ? [] : [textBlock(saying)]),
        { type: 'tool_use', id: `use_${String(index)}`, name, input } as unknown as Block,
      ];
    });
    return Promise.resolve(message(blocks, 'tool_use'));
  };

describe('the assistant', () => {
  let server: TestDatabase;
  let admin: Database;
  let app: INestApplication;
  let base: string;
  let signups = 0;
  const clock = new FakeClock();
  let script: Step[] = [];
  let requests: ModelRequest[] = [];
  let ran: { caller: string; name: string; input: unknown }[] = [];

  const model: ChatModel = {
    respond(request, onText) {
      // As it was sent: the service goes on adding to its own list.
      requests.push(structuredClone(request));
      const step = script.shift();
      if (step === undefined) throw new Error('The script has no more steps');
      return step(request, onText);
    },
  };
  const lookups: Lookups = {
    definitions: () => [
      { name: 'sales', description: 'Sales', input_schema: { type: 'object' } },
      { name: 'profit', description: 'Profit', input_schema: { type: 'object' } },
      { name: 'stock', description: 'Stock', input_schema: { type: 'object' } },
    ],
    run(caller, name, input) {
      ran.push({ caller: caller.userId, name, input });
      if (name === 'sales') {
        const scope = { from: '2026-12-01', to: '2026-12-25' };
        return Promise.resolve({
          answer: { refused: false, scope, data: { net: '₹12,345.00', bills: '340' } },
        });
      }
      if (name === 'profit') return Promise.resolve({ answer: { refused: true } });
      if (name === 'stock') return Promise.reject(new Error('the database is down'));
      return Promise.resolve({ invalid: `There is no lookup called ${name}.` });
    },
  };

  async function call(
    method: string,
    path: string,
    caller: Caller | null,
    body?: unknown,
    ip = '10.0.0.1',
  ) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        'x-forwarded-for': ip,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      type: response.headers.get('content-type'),
      text: await response.text(),
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a typed fetch helper
  async function get<T>(path: string, caller: Caller) {
    const answer = await call('GET', path, caller);
    return { status: answer.status, body: JSON.parse(answer.text) as T };
  }

  interface Asked {
    question?: string;
    chatId?: string | null;
    requestKey?: string;
    ip?: string;
  }
  async function ask(
    caller: Caller,
    {
      question = 'How is it going?',
      chatId = null,
      requestKey = crypto.randomUUID(),
      ip,
    }: Asked = {},
  ) {
    const body = { question, chatId, requestKey };
    const answer = await call('POST', '/assistant/questions', caller, body, ip);
    const events =
      answer.status === 200
        ? answer.text
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as AssistantEvent)
        : [];
    const last = events.at(-1);
    return {
      status: answer.status,
      type: answer.type,
      events,
      kinds: events.map((event) => event.type).join(' '),
      error: answer.status === 200 ? null : (JSON.parse(answer.text) as Record<string, unknown>),
      turn: last?.type === 'done' ? last.turn : undefined,
    };
  }
  const answered = async (caller: Caller, asked?: Asked): Promise<AssistantTurn> => {
    const { turn, status, error } = await ask(caller, asked);
    if (turn === undefined) throw new Error(`${String(status)} ${JSON.stringify(error)}`);
    return turn;
  };

  const rows = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await admin.pool.query<T>(text, values)).rows;

  async function shop({ enabled = true, demo = false } = {}): Promise<Caller> {
    const tag = crypto.randomUUID().slice(0, 8);
    const answer = await call(
      'POST',
      '/signup',
      null,
      {
        businessName: `Shop ${tag}`,
        businessType: 'kirana',
        phone: '9111111111',
        stateCode: '27',
        gstStatus: 'regular',
        email: `ask-${tag}@example.com`,
        password: 'correct horse battery',
      },
      `10.3.${String(++signups)}.1`,
    );
    expect(answer.status, answer.text).toBe(201);
    const { businessId } = JSON.parse(answer.text) as { businessId: string };
    await admin.pool.query(
      'update businesses set assistant_enabled = $2, demo = $3 where id = $1',
      [businessId, enabled, demo],
    );
    const [person] = await rows<{ user_id: string; branch_id: string }>(
      `select u.id as user_id, b.id as branch_id from users u join branches b using (business_id)
        where business_id = $1`,
      [businessId],
    );
    if (person === undefined) throw new Error('no owner');
    return {
      businessId,
      userId: person.user_id,
      sessionId: crypto.randomUUID(),
      branchId: person.branch_id,
      role: 'owner',
      permissions: PERMISSIONS,
      locked: false,
      csrfHash: hashToken(CSRF),
    };
  }

  const usedBy = async (caller: Caller) =>
    Number(
      (
        await rows<{ n: string }>(
          'select coalesce(sum(micro_usd), 0) n from auth.assistant_spend where business_id = $1',
          [caller.businessId],
        )
      )[0]?.n,
    );
  /** Leaves this much of the shop's month. */
  async function leave(caller: Caller, micro: number) {
    await admin.pool.query(
      `insert into auth.assistant_months (month) values ('2026-12-01') on conflict do nothing`,
    );
    await admin.pool.query(
      `insert into auth.assistant_spend (month, business_id, micro_usd) values ('2026-12-01', $1, $2)`,
      [caller.businessId, BUSINESS_CAP_MICRO_USD - micro],
    );
  }

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { clock, sessions: headerSessions, model, lookups },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/api`;
  });

  afterAll(async () => {
    await app.close();
    await admin.close();
    await server.stop();
  });

  beforeEach(() => {
    clock.time = Date.parse('2026-12-25T06:30:00Z');
    script = [];
    requests = [];
    ran = [];
  });

  it('looks things up, streams the answer and saves it', async () => {
    const owner = await shop();
    script = [
      looks({ name: 'sales', input: { days: 25 }, saying: 'Let me see.' }),
      says('You sold ₹12,345.'),
    ];
    const { events, kinds, type, turn } = await ask(owner, { question: '  What did we sell?  ' });
    expect(type).toContain('application/x-ndjson');
    // "Let me see." was streamed, then taken back.
    expect(kinds).toBe('text restart lookup text text done');
    expect(events[2]).toEqual({ type: 'lookup', tool: 'sales' });
    expect(turn).toMatchObject({
      question: 'What did we sell?',
      answer: 'You sold ₹12,345.',
      lookups: [{ tool: 'sales', scope: { from: '2026-12-01', to: '2026-12-25' }, refused: false }],
      uncheckedNumbers: [],
      outcome: 'answered',
      createdAt: '2026-12-25T06:30:00.000Z',
    });
    expect(ran).toEqual([{ caller: owner.userId, name: 'sales', input: { days: 25 } }]);
    const chat = await get<AssistantChatView>(`/assistant/chats/${turn?.chatId ?? ''}`, owner);
    expect(chat.body.turns).toEqual([turn]);
    // What came back from the lookup is not kept.
    const [saved] = await rows('select * from assistant_questions where id = $1', [turn?.id]);
    expect(JSON.stringify(saved)).not.toContain('340');
  });

  it("sends Claude the date, the lookups and their results, never the person's name", async () => {
    const owner = await shop();
    script = [looks({ name: 'sales' }), says('Fine.')];
    await answered(owner);
    const [first, second] = requests;
    expect(first).toMatchObject({ model: MODEL, output_config: { effort: 'low' } });
    expect(JSON.stringify(first?.messages)).toContain(
      'Today is Friday, 2026-12-25, 12:00 in India',
    );
    expect(JSON.stringify(first?.messages)).toContain('financial year is 2026-27');
    expect(second?.messages.at(-1)).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'use_0',
          content: JSON.stringify({ net: '₹12,345.00', bills: '340' }),
        },
      ],
    });
    // Everything before the first change is word for word the same, or nothing would be cached.
    expect(second?.messages.slice(0, 1)).toEqual(first?.messages);
    expect([second?.system, second?.tools]).toEqual([first?.system, first?.tools]);
  });

  it('remembers the chat, and only that chat', async () => {
    const owner = await shop();
    script = [says('Soap.'), says('Tea.'), says('Rice.')];
    const first = await answered(owner, { question: 'Top item?' });
    await answered(owner, { question: 'Something else?' });
    await answered(owner, { question: 'And last month?', chatId: first.chatId });
    expect(requests[2]?.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'Top item?' },
      { role: 'assistant', content: 'Soap.' },
    ]);
    expect(requests[2]?.messages).toHaveLength(3);
    const { body } = await get<AssistantStatus>('/assistant', owner);
    expect(body.chats.map((chat) => chat.title).sort()).toEqual(['Something else?', 'Top item?']);
  });

  it('names numbers that no lookup returned', async () => {
    const owner = await shop();
    script = [looks({ name: 'sales' }), says('₹12,345 from 340 bills, and ₹99,999 next month.')];
    expect((await answered(owner)).uncheckedNumbers).toEqual(['99,999']);
  });

  it('goes on doubting a number it made up, when a later answer repeats it', async () => {
    const owner = await shop();
    script = [looks({ name: 'sales' }), says('₹12,345 now, ₹99,999 next month.')];
    const first = await answered(owner);
    script = [says('As I said: ₹12,345 and ₹99,999.')];
    const second = await answered(owner, { question: 'Say it again', chatId: first.chatId });
    expect(second.uncheckedNumbers).toEqual(['99,999']);
  });

  it('does not take a number from a lookup that was asked for wrongly', async () => {
    const owner = await shop();
    script = [looks({ name: 'no_such_lookup', input: { amount: 77_777 } }), says('₹77,777.')];
    expect((await answered(owner)).uncheckedNumbers).toEqual(['77,777']);
  });

  it('says a refusal without a reason, and writes it in the entry log without the question', async () => {
    const owner = await shop();
    script = [looks({ name: 'profit' }), says("That isn't available to you.")];
    const turn = await answered(owner, { question: 'What is our secret profit?' });
    expect(turn).toMatchObject({
      outcome: 'refused',
      lookups: [{ tool: 'profit', scope: {}, refused: true }],
    });
    expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain('{\\"refused\\":true}');
    const logged = await rows(
      `select actor_id, after::text as after from entry_log where business_id = $1 and action = 'assistant.refused'`,
      [owner.businessId],
    );
    expect(logged).toEqual([{ actor_id: owner.userId, after: '{"lookups": ["profit"]}' }]);
    // One part refused, the other answered: still an answer.
    script = [looks({ name: 'profit' }, { name: 'sales' }), says('₹12,345.')];
    expect((await answered(owner)).outcome).toBe('answered');
  });

  it('lets Claude correct a wrong lookup, and says so when one is broken', async () => {
    const owner = await shop();
    script = [looks({ name: 'nonsense' }, { name: 'stock' }), says("I can't see the stock now.")];
    const turn = await answered(owner);
    expect(requests[1]?.messages.at(-1)?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'use_0',
        content: 'There is no lookup called nonsense.',
        is_error: true,
      },
      {
        type: 'tool_result',
        tool_use_id: 'use_1',
        content: 'This lookup is not working right now.',
        is_error: true,
      },
    ]);
    expect(turn.lookups).toEqual([]);
  });

  it(`stops at ${String(MAX_LOOKUPS)} lookups and answers with what it has`, async () => {
    const owner = await shop();
    const many = Array.from({ length: MAX_LOOKUPS + 2 }, () => ({ name: 'sales' }));
    script = [looks(...many), says('₹12,345, as far as I could look.')];
    const turn = await answered(owner);
    expect(ran).toHaveLength(MAX_LOOKUPS);
    expect(turn.outcome).toBe('limit');
    expect(requests[1]?.tool_choice).toEqual({ type: 'none' });
    expect((requests[1]?.messages.at(-1)?.content as unknown[]).length).toBe(many.length);
  });

  it('keeps nothing of an answer Claude declined, and says when one was cut short', async () => {
    const owner = await shop();
    script = [says('Well, some', 'refusal')];
    const declined = await ask(owner);
    expect(declined.kinds).toBe('text text restart done');
    expect(declined.turn).toMatchObject({ answer: '', outcome: 'refused' });
    script = [says('A very long', 'max_tokens')];
    expect(await answered(owner)).toMatchObject({ answer: 'A very long', outcome: 'limit' });
  });

  it('counts what each call cost', async () => {
    const owner = await shop();
    script = [looks({ name: 'sales' }), says('₹12,345.')];
    await answered(owner);
    expect(await usedBy(owner)).toBe(2 * CALL_COST);
    expect(
      await rows(
        `select input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_micro_usd::int
           from assistant_calls where business_id = $1 limit 1`,
        [owner.businessId],
      ),
    ).toEqual([
      {
        input_tokens: 100,
        cache_write_tokens: 1000,
        cache_read_tokens: 5000,
        output_tokens: 200,
        cost_micro_usd: CALL_COST,
      },
    ]);
  });

  it('pays nothing for a call Anthropic refused, and keeps the money aside for one that broke', async () => {
    const owner = await shop();
    script = [() => Promise.reject(new ModelError(new Error('overloaded'), false))];
    expect(await answered(owner)).toMatchObject({ answer: '', outcome: 'failed' });
    expect(await usedBy(owner)).toBe(0);
    script = [
      (_request, onText) => {
        onText('Half an ans');
        return Promise.reject(new ModelError(new Error('connection lost'), true));
      },
    ];
    const broken = await ask(owner);
    expect(broken.kinds).toBe('text restart done');
    expect(broken.turn?.outcome).toBe('failed');
    expect(await usedBy(owner)).toBeGreaterThan(40_000);
  });

  it('pauses when the month is used up, until the 1st', async () => {
    const owner = await shop();
    await leave(owner, 100);
    expect(await get<AssistantStatus>('/assistant', owner)).toMatchObject({
      body: { block: 'month_used_up', usedPercent: 99 },
    });
    expect(await ask(owner)).toMatchObject({ status: 409, error: { code: 'month_used_up' } });
    expect(requests).toEqual([]);
    clock.time = Date.parse('2026-12-31T18:30:00Z'); // 1 January, 00:00 in India.
    expect(await get<AssistantStatus>('/assistant', owner)).toMatchObject({
      body: { block: null, usedPercent: 0 },
    });
  });

  it('stops half-way when the last money goes, rather than spend more', async () => {
    const owner = await shop();
    // Enough for the first call, not for the second.
    const probe = await shop();
    script = [() => Promise.reject(new ModelError(new Error('lost'), true))];
    await answered(probe);
    await leave(owner, (await usedBy(probe)) + 1000);
    script = [looks({ name: 'sales' }), says('never sent')];
    expect(await answered(owner)).toMatchObject({ answer: '', outcome: 'limit' });
    expect(requests.filter((request) => request.messages.length > 1)).toEqual([]);
    expect(await usedBy(owner)).toBeLessThanOrEqual(BUSINESS_CAP_MICRO_USD);
  });

  it('answers a repeated key from what it saved, and never for another question', async () => {
    const owner = await shop();
    const key = crypto.randomUUID();
    script = [says('Soap.')];
    const first = await answered(owner, { question: 'Top?', requestKey: key });
    const again = await ask(owner, { question: 'Top?', requestKey: key });
    expect(again.kinds).toBe('done');
    expect(again.turn).toEqual(first);
    expect(requests).toHaveLength(1);
    expect(await ask(owner, { question: 'Other?', requestKey: key })).toMatchObject({
      status: 422,
      error: { code: 'key_reused' },
    });
  });

  it('answers one question at a time; the same one sent twice gets one answer', async () => {
    const owner = await shop();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: Step = async (request, onText) => {
      await gate;
      return says('Soap.')(request, onText);
    };
    script = [slow];
    const key = crypto.randomUUID();
    const first = answered(owner, { requestKey: key });
    await expect.poll(() => requests.length).toBe(1);
    expect(await ask(owner)).toMatchObject({ status: 409, error: { code: 'busy' } });
    const twin = answered(owner, { requestKey: key });
    // Another session of the same person isn't held up.
    script.push(says('Tea.'));
    expect((await answered({ ...owner, sessionId: crypto.randomUUID() })).answer).toBe('Tea.');
    release();
    expect(await twin).toEqual(await first);
    script = [says('Free again.')];
    expect((await answered(owner)).answer).toBe('Free again.');
  });

  it('finishes and saves an answer whose reader left', async () => {
    const owner = await shop();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = [
      async (request, onText) => {
        onText('So');
        await gate;
        return says('Soap.')(request, onText);
      },
    ];
    const body = { question: 'Top?', chatId: null, requestKey: crypto.randomUUID() };
    const leaving = new AbortController();
    const response = await fetch(`${base}/assistant/questions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        'x-test-caller': JSON.stringify(owner),
      },
      body: JSON.stringify(body),
      signal: leaving.signal,
    });
    // The first words arrive while Claude is still writing.
    const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      '{"type":"text","text":"So"}\n',
    );
    leaving.abort();
    release();
    await expect.poll(async () => (await ask(owner, body)).turn?.answer).toBe('Soap.');
    expect(requests).toHaveLength(1);
  });

  it('is off until the owner turns it on, and only with the switch for staff', async () => {
    const owner = await shop({ enabled: false });
    expect((await get<AssistantStatus>('/assistant', owner)).body.block).toBe('off');
    expect(await ask(owner)).toMatchObject({ status: 409, error: { code: 'off' } });
    const saved = await call('PUT', '/settings/assistant', owner, { enabled: true });
    expect(JSON.parse(saved.text)).toMatchObject({ assistant: { enabled: true } });
    expect((await get<AssistantStatus>('/assistant', owner)).body.block).toBeNull();
    const cashier: Caller = {
      ...owner,
      role: 'staff',
      permissions: ['session.own', 'billing.sell'],
    };
    expect((await get('/assistant', cashier)).status).toBe(403);
    expect((await ask(cashier)).status).toBe(403);
    const trusted: Caller = { ...cashier, permissions: ['session.own', 'assistant.use'] };
    // The shop's money is the owner's business.
    expect((await get<AssistantStatus>('/assistant', trusted)).body).toMatchObject({
      block: null,
      usedPercent: null,
    });
  });

  it('shows a chat to its own person alone, for 90 days, and never deletes it', async () => {
    const owner = await shop();
    script = [says('Soap.')];
    const { chatId } = await answered(owner);
    const [other] = await rows<{ id: string }>(
      `insert into users (business_id, role, name, username, password_hash, home_branch_id, joining_date)
       select business_id, 'staff', 'Ravi', 'ravi', password_hash, $2, '2026-01-01' from users where id = $1
       returning id`,
      [owner.userId, owner.branchId],
    );
    const colleague: Caller = { ...owner, userId: other?.id ?? '', role: 'staff' };
    const stranger = await shop();
    for (const person of [colleague, stranger]) {
      expect((await get(`/assistant/chats/${chatId}`, person)).status).toBe(404);
      expect((await get<AssistantStatus>('/assistant', person)).body.chats).toEqual([]);
      expect(await ask(person, { chatId })).toMatchObject({ status: 404 });
    }
    clock.advance(91 * 24 * 60 * 60 * 1000);
    expect((await get(`/assistant/chats/${chatId}`, owner)).status).toBe(404);
    expect((await get<AssistantStatus>('/assistant', owner)).body.chats).toEqual([]);
    expect(
      await rows('select 1 as n from assistant_questions where chat_id = $1', [chatId]),
    ).toHaveLength(1);
  });

  it('gives a demo visitor ten questions an hour, and only their own chats', async () => {
    const visitor = await shop({ demo: true });
    const next: Caller = { ...visitor, sessionId: crypto.randomUUID() };
    script = Array.from({ length: 11 }, () => says('Soap.'));
    for (let n = 0; n < 10; n += 1) await answered(visitor, { ip: '10.9.9.9' });
    expect(await ask(visitor, { ip: '10.9.9.9' })).toMatchObject({
      status: 429,
      error: { code: 'too_many_questions', retryAfterMinutes: 60 },
    });
    expect((await get<AssistantStatus>('/assistant', next)).body.chats).toEqual([]);
    expect((await answered(next, { ip: '10.9.9.10' })).answer).toBe('Soap.');
  });

  it('says so on a server without a key', async () => {
    const owner = await shop();
    const bare = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { clock, sessions: headerSessions },
    );
    try {
      bare.useLogger(false);
      const chats = bare.get(ChatService);
      expect((await chats.status(owner)).block).toBe('not_set_up');
      const question = { question: 'Top?', chatId: null, requestKey: crypto.randomUUID() };
      await expect(chats.ask(owner, question, '10.0.0.1')).rejects.toMatchObject({
        response: { code: 'not_set_up' },
      });
    } finally {
      await bare.close();
    }
  });
});

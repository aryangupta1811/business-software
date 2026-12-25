// Integration test on a throwaway PostgreSQL (ADR 0013): the API and the worker together, PDFs from
// request to file (P1.15 PR 2, design section 11; ADR 0055). The browser is a fake here, except in
// the last test; chromium.test.ts has the real one.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import {
  createDatabase,
  moveUdhaar,
  withBusiness,
  type Database,
  type MoveUdhaarInput,
} from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  addDays,
  addMonth,
  businessDate,
  PERMISSIONS,
  type CreditNoteView,
  type DocumentRequestView,
  type ItemView,
  type Permission,
  type SalarySlip,
  type SavedBillView,
  type StaffView,
} from '@business-software/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashToken } from '../auth/tokens.js';
import type { Caller, SessionResolver } from '../http/session.js';
import { FakeClock } from '../testing/browser.js';
import { createWorker } from '../worker-app.js';
import { htmlToPdf } from './chromium.js';
import { NEW_DOCUMENTS_PER_HOUR } from './documents.service.js';

const CSRF = 'csrf-token-for-tests';
const headerSessions: SessionResolver = {
  resolve(request: IncomingMessage) {
    const header = request.headers['x-test-caller'];
    return Promise.resolve(typeof header === 'string' ? (JSON.parse(header) as Caller) : null);
  },
  recordActivity: () => Promise.resolve(),
};

type Body = Record<string, unknown>;

describe('PDFs', () => {
  let server: TestDatabase;
  let admin: Database;
  let runtime: Database;
  let app: INestApplication;
  let worker: INestApplicationContext | undefined;
  let base: string;
  let signups = 0;
  const clock = new FakeClock();
  /** Every page the worker was asked to draw. */
  let drawn: string[] = [];
  /** What the browser does with a page. */
  let browser: (html: string) => Promise<Buffer>;
  const today = businessDate(new Date());

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a typed fetch helper
  async function call<T = Body>(
    method: string,
    path: string,
    caller: Caller | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  const rows = async <T extends Body>(text: string, values: unknown[] = []) =>
    (await admin.pool.query<T>(text, values)).rows;

  /** Asks for a PDF; `path` is the address without the document's id. */
  const ask = (caller: Caller, path: string, body?: unknown) =>
    call<DocumentRequestView & { code?: string }>('POST', path, caller, body);

  async function look(caller: Caller, path: string, id: string) {
    const response = await fetch(`${base}${path}/${id}`, {
      headers: { 'x-test-caller': JSON.stringify(caller) },
    });
    const type = response.headers.get('content-type') ?? '';
    return {
      status: response.status,
      type,
      disposition: response.headers.get('content-disposition'),
      content: Buffer.from(await response.arrayBuffer()).toString('latin1'),
    };
  }

  /** Looks as the screen does until it is no longer being made. */
  async function fetchFile(caller: Caller, path: string, id: string) {
    const deadline = Date.now() + 25_000;
    for (;;) {
      const answer = await look(caller, path, id);
      if (answer.status !== 202) return answer;
      if (Date.now() > deadline) throw new Error('the PDF was never finished');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async function shop(): Promise<Caller> {
    const tag = crypto.randomUUID().slice(0, 8);
    const created = await call<{ businessId: string }>(
      'POST',
      '/signup',
      null,
      {
        businessName: `Shop ${tag}`,
        businessType: 'kirana',
        phone: '9111111111',
        stateCode: '27',
        gstStatus: 'regular',
        email: `pdf-${tag}@example.com`,
        password: 'correct horse battery',
      },
      { 'x-forwarded-for': `10.2.${String(++signups)}.1` },
    );
    expect(created.status).toBe(201);
    const { businessId } = created.body;
    await admin.pool.query(`update branches set gstin = '27ABCDE1234F1Z5' where business_id = $1`, [
      businessId,
    ]);
    const [owner] = await rows<{ id: string; branch_id: string }>(
      `select u.id, b.id as branch_id from users u join branches b using (business_id)
        where u.business_id = $1 and u.role = 'owner'`,
      [businessId],
    );
    return {
      businessId,
      userId: owner?.id ?? '',
      sessionId: '0190f0f0-0000-7000-8000-0000000000c1',
      branchId: owner?.branch_id ?? '',
      role: 'owner',
      permissions: PERMISSIONS,
      locked: false,
      csrfHash: hashToken(CSRF),
    };
  }

  const staff = (owner: Caller, permissions: Permission[], branchId = owner.branchId): Caller => ({
    ...owner,
    branchId,
    role: 'staff',
    permissions: ['session.own', ...permissions],
  });

  async function addBranch(owner: Caller): Promise<string> {
    const [row] = await rows<{ id: string }>(
      `insert into branches (business_id, name, state_code, code, gstin)
       values ($1, 'Second branch', '27', 'B2', '27ABCDE1234F1Z5') returning id`,
      [owner.businessId],
    );
    return row?.id ?? '';
  }

  /** One kilo of rice, sold for cash. */
  async function sell(caller: Caller): Promise<SavedBillView> {
    const item = await call<ItemView>('POST', '/items', caller, {
      kind: 'goods',
      name: `Rice ${crypto.randomUUID().slice(0, 8)}`,
      hindiName: 'चावल',
      code: null,
      categoryId: null,
      brand: null,
      stockUnit: 'kg',
      sellingPrice: 12_000,
      wholesalePrice: null,
      purchasePrice: 9_000,
      mrp: null,
      priceIncludesTax: true,
      gstRate: 500,
      hsn: '1006',
      packs: [],
      levels: [],
      barcodes: [],
    });
    expect(item.status).toBe(201);
    const saved = await call<SavedBillView>('POST', '/bills', caller, {
      billKey: crypto.randomUUID(),
      priceList: 'retail',
      customerId: null,
      placeOfSupplyStateCode: '27',
      lines: [
        {
          itemId: item.body.id,
          packId: null,
          quantityThousandths: 1_000,
          shownUnitPricePaise: 12_000,
        },
      ],
      payments: [{ mode: 'cash', amountPaise: 12_000, tenderedPaise: 20_000 }],
      shownGrandTotalPaise: 12_000,
    });
    expect(saved, JSON.stringify(saved.body)).toMatchObject({ status: 201 });
    return saved.body;
  }

  async function customer(caller: Caller, name = 'Meena Devi'): Promise<string> {
    const [row] = await rows<{ id: string }>(
      'insert into customers (business_id, name, phone) values ($1, $2, $3) returning id',
      [caller.businessId, name, `9${String(Date.now()).slice(-9)}`],
    );
    return row?.id ?? '';
  }

  const owe = (
    caller: Caller,
    customerId: string,
    input: Pick<MoveUdhaarInput, 'kind' | 'amountPaise' | 'businessDate'> &
      Partial<MoveUdhaarInput>,
  ) =>
    withBusiness(runtime.db, caller.businessId, (tx) =>
      moveUdhaar(tx, {
        customerId,
        branchId: caller.branchId,
        actorId: caller.userId,
        ...input,
      }),
    );

  const startWorker = async () => {
    worker = await createWorker(
      {
        databaseUrl: server.runtimeUrl,
        queueDatabaseUrl: server.queueUrl,
        host: '127.0.0.1',
        port: 0,
        jsonLogs: false,
      },
      {
        htmlToPdf: (html) => {
          drawn.push(html);
          return browser(html);
        },
      },
    );
  };

  const stopWorker = async () => {
    await worker?.close();
    worker = undefined;
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    runtime = createDatabase(server.runtimeUrl, () => undefined);
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { sessions: headerSessions, clock },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/api`;
    await startWorker();
  });

  beforeEach(() => {
    drawn = [];
    browser = () => Promise.resolve(Buffer.from('%PDF-1.4 made up'));
    clock.time = Date.now();
  });

  afterEach(async () => {
    if (worker === undefined) await startWorker();
  });

  afterAll(async () => {
    await stopWorker();
    await app.close();
    await runtime.close();
    await admin.close();
    await server.stop();
  });

  it('makes a bill once: the second time it is there at once', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;

    const first = await ask(owner, path);
    expect(first).toMatchObject({ status: 200, body: { status: 'waiting' } });
    const file = await fetchFile(owner, path, first.body.id);
    expect(file).toEqual({
      status: 200,
      type: 'application/pdf',
      disposition: `attachment; filename="${bill.number.replaceAll('/', '-')}.pdf"`,
      content: '%PDF-1.4 made up',
    });
    const second = await ask(owner, path);
    expect(second.body).toEqual({ id: first.body.id, status: 'ready' });

    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toContain(bill.number);
    // Every time it was asked for is in the entry log.
    const log = await rows(
      `select after->>'number' as number from entry_log
        where business_id = $1 and action = 'bill.pdf_requested'`,
      [owner.businessId],
    );
    expect(log).toEqual([{ number: bill.number }, { number: bill.number }]);
  });

  it('makes one PDF when two counters ask at the same moment', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    const asked = await Promise.all([ask(owner, path), ask(owner, path), ask(owner, path)]);
    expect(new Set(asked.map(({ body }) => body.id)).size).toBe(1);
    await fetchFile(owner, path, asked[0].body.id);
    expect(drawn).toHaveLength(1);
  });

  it('makes a new PDF once the bill is cancelled or its language changes, and keeps the old', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    const english = await ask(owner, path);
    await fetchFile(owner, path, english.body.id);

    await call('PUT', '/settings/printing', owner, { billLanguage: 'hi', footerNote: null });
    const hindi = await ask(owner, path);
    expect(hindi.body.id).not.toBe(english.body.id);
    await fetchFile(owner, path, hindi.body.id);
    expect(drawn[1]).toContain('lang="hi"');
    expect(drawn[1]).toContain('चावल');

    const cancelled = await call('POST', `/bills/${bill.id}/cancel`, owner, {
      requestKey: crypto.randomUUID(),
      reason: 'Wrong item',
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBeLessThan(300);
    const after = await ask(owner, path);
    expect(after.body.id).not.toBe(hindi.body.id);
    await fetchFile(owner, path, after.body.id);
    expect(drawn[2]).toContain('class="cancelled"');
    expect((await look(owner, path, english.body.id)).status).toBe(200);
  });

  it('makes a credit note, under its own number', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const note = await call<CreditNoteView>('POST', `/bills/${bill.id}/credit-notes`, owner, {
      requestKey: crypto.randomUUID(),
      lines: [{ lineNo: 1, quantityThousandths: 1_000, toShelf: true }],
      reason: 'changed_mind',
      note: null,
      restMode: 'cash',
      reference: null,
      shownRefundPaise: 12_000,
    });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    const path = `/credit-notes/${note.body.id}/pdf`;
    const { body } = await ask(owner, path);
    const file = await fetchFile(owner, path, body.id);
    expect(file.disposition).toContain(note.body.number.replaceAll('/', '-'));
    expect(drawn[0]).toContain('CREDIT NOTE');
  });

  it("makes a customer's statement for a period, without the owner's notes", async () => {
    const owner = await shop();
    const meena = await customer(owner);
    const from = addDays(today, -10);
    await owe(owner, meena, {
      kind: 'opening',
      amountPaise: 50_000,
      businessDate: addDays(today, -20),
      reason: 'never pays on time',
    });
    await owe(owner, meena, {
      kind: 'payment',
      amountPaise: -20_000,
      businessDate: from,
      mode: 'upi',
    });
    const path = `/udhaar/customers/${meena}/statement`;
    const { body } = await ask(owner, path, { from, to: today });
    const file = await fetchFile(owner, path, body.id);
    expect(file.disposition).toBe(`attachment; filename="statement-${from}-${today}.pdf"`);
    expect(drawn[0]).toContain('Meena Devi');
    expect(drawn[0]).toContain('₹300.00');
    expect(drawn[0]).not.toContain('never pays on time');

    // Another payment makes it another paper.
    await owe(owner, meena, {
      kind: 'payment',
      amountPaise: -100,
      businessDate: today,
      mode: 'cash',
    });
    expect((await ask(owner, path, { from, to: today })).body.id).not.toBe(body.id);

    expect((await ask(owner, path, { from: today, to: from })).status).toBe(400);
    expect(await ask(owner, path, { from, to: addDays(today, 1) })).toMatchObject({
      status: 422,
      body: { code: 'future_date' },
    });
  });

  it("answers only for the caller's own business, branch, permissions and document", async () => {
    const owner = await shop();
    const other = await shop();
    const bill = await sell(owner);
    const another = await sell(owner);
    const meena = await customer(owner);
    const billPath = `/bills/${bill.id}/pdf`;
    const statementPath = `/udhaar/customers/${meena}/statement`;
    const period = { from: today, to: today };
    const { body: pdf } = await ask(owner, billPath);
    await fetchFile(owner, billPath, pdf.id);
    const { body: statement } = await ask(owner, statementPath, period);
    await fetchFile(owner, statementPath, statement.id);

    // Another business, another branch's staff.
    const elsewhere = staff(owner, ['billing.sell'], await addBranch(owner));
    for (const stranger of [other, elsewhere]) {
      expect((await ask(stranger, billPath)).status).toBe(404);
      expect((await look(stranger, billPath, pdf.id)).status).toBe(404);
    }
    expect((await ask(other, statementPath, period)).status).toBe(404);
    expect((await look(other, statementPath, statement.id)).status).toBe(404);

    // The cashier at the bill's own branch may have the bill, but not the customer's statement:
    // not at its own address, and not through a bill's.
    const cashier = staff(owner, ['billing.sell']);
    expect((await look(cashier, billPath, pdf.id)).status).toBe(200);
    expect((await ask(cashier, statementPath, period)).status).toBe(403);
    expect((await look(cashier, statementPath, statement.id)).status).toBe(403);
    expect((await look(cashier, billPath, statement.id)).status).toBe(404);
    expect((await look(owner, `/bills/${another.id}/pdf`, pdf.id)).status).toBe(404);

    const clerk = staff(owner, ['customers.view']);
    expect((await look(clerk, statementPath, statement.id)).status).toBe(200);
    expect((await ask(clerk, billPath)).status).toBe(403);
  });

  describe("a salary slip's", () => {
    const month = addMonth(today.slice(0, 7), -1);

    /** Someone on 10,000 a month who took an advance of 2,000, with last month finalized. */
    async function paidPerson(owner: Caller) {
      const added = await call<StaffView>('POST', '/staff', owner, {
        name: 'Raju Singh',
        homeBranchId: owner.branchId,
        joiningDate: `${month}-01`,
      });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      const { id } = added.body;
      const base = `/salary/people/${id}`;
      const rate = { fromMonth: month, kind: 'monthly', amountPaise: 1_000_000 };
      expect((await call('POST', `/staff/${id}/salary-rates`, owner, rate)).status).toBe(201);
      const requestKey = () => crypto.randomUUID();
      const advance = { requestKey: requestKey(), amountPaise: 200_000, mode: 'cash' };
      expect((await call('POST', `${base}/advances`, owner, advance)).status).toBe(201);
      const slip = await call<SalarySlip>('POST', `${base}/months/${month}/finalize`, owner, {
        requestKey: requestKey(),
        payablePaise: 800_000,
      });
      expect(slip.status, JSON.stringify(slip.body)).toBe(201);
      return { id, base, path: `/salary/slips/${slip.body.id ?? ''}/pdf` };
    }

    it('PDF shows the month as it was locked, and stays the same once it is paid', async () => {
      const owner = await shop();
      const { base, path } = await paidPerson(owner);
      const { body } = await ask(owner, path);
      const file = await fetchFile(owner, path, body.id);
      expect(file.disposition).toBe(`attachment; filename="salary-${month}-Raju-Singh.pdf"`);
      expect(drawn[0]).toContain('Raju Singh');
      expect(drawn[0]).toContain('₹8,000.00');
      expect(drawn[0]).toContain('Advance still to return: <strong>₹0.00</strong>');

      const paid = { requestKey: crypto.randomUUID(), amountPaise: 300_000, mode: 'upi' };
      expect((await call('POST', `${base}/payments`, owner, paid)).status).toBe(201);
      expect((await ask(owner, path)).body).toEqual({ id: body.id, status: 'ready' });
      const log = await rows(
        `select after->>'month' as month from entry_log
          where business_id = $1 and action = 'salary.slip_requested'`,
        [owner.businessId],
      );
      expect(log).toEqual([{ month }, { month }]);
    });

    it('PDF is the person’s own, and others need the switch and the branch (05 #25)', async () => {
      const owner = await shop();
      const other = await shop();
      const { id, path } = await paidPerson(owner);
      const self = { ...staff(owner, []), userId: id };
      const { body } = await ask(self, path);
      expect((await fetchFile(self, path, body.id)).status).toBe(200);

      const colleague = { ...staff(owner, []), userId: crypto.randomUUID() };
      const manager = staff(colleague, ['salary.view']);
      const elsewhere = staff(manager, ['salary.view'], await addBranch(owner));
      for (const [caller, status] of [
        [colleague, 403],
        [elsewhere, 403],
        [other, 404],
      ] as const) {
        expect((await ask(caller, path)).status).toBe(status);
        expect((await look(caller, path, body.id)).status).toBe(status);
      }
      expect((await look(manager, path, body.id)).status).toBe(200);
      // A bill's address doesn't open it either.
      const bill = await sell(owner);
      expect((await look(owner, `/bills/${bill.id}/pdf`, body.id)).status).toBe(404);
    });
  });

  it('tries again when the browser fails', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    let tries = 0;
    browser = () =>
      ++tries < 3
        ? Promise.reject(new Error('the browser crashed'))
        : Promise.resolve(Buffer.from('%PDF-third'));
    const { body } = await ask(owner, path);
    expect(await fetchFile(owner, path, body.id)).toMatchObject({
      status: 200,
      content: '%PDF-third',
    });
  });

  it('says so when every try failed, and makes it when asked again', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    browser = () => Promise.reject(new Error('the browser crashed'));
    const { body: failed } = await ask(owner, path);
    const answer = await fetchFile(owner, path, failed.id);
    expect(answer.status).toBe(409);
    expect(JSON.parse(answer.content)).toMatchObject({ code: 'document_failed' });
    expect(drawn).toHaveLength(3);

    browser = () => Promise.resolve(Buffer.from('%PDF-fixed'));
    const { body: again } = await ask(owner, path);
    expect(again.id).not.toBe(failed.id);
    expect((await fetchFile(owner, path, again.id)).status).toBe(200);
  });

  it('is made after a worker that was down comes back', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    await stopWorker();
    const { body } = await ask(owner, path);
    expect((await look(owner, path, body.id)).status).toBe(202);
    await startWorker();
    expect((await fetchFile(owner, path, body.id)).status).toBe(200);
  });

  it('hears again after its connection to the database is cut', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    const path = `/bills/${bill.id}/pdf`;
    const [cut] = await rows<{ n: number }>(
      `select count(pg_terminate_backend(pid))::int as n from pg_stat_activity
        where query ilike 'listen document_requested' and pid <> pg_backend_pid()`,
    );
    expect(cut?.n).toBe(1);
    const { body } = await ask(owner, path);
    expect((await fetchFile(owner, path, body.id)).status).toBe(200);
  });

  it('stops new PDFs at the hourly limit, and still answers the ones it has', async () => {
    const owner = await shop();
    const meena = await customer(owner);
    const path = `/udhaar/customers/${meena}/statement`;
    const period = (day: number) => ({ from: addDays(today, -day), to: today });
    await stopWorker();
    for (let day = 0; day < NEW_DOCUMENTS_PER_HOUR; day++) {
      expect((await ask(owner, path, period(day))).status).toBe(200);
    }
    expect(await ask(owner, path, period(NEW_DOCUMENTS_PER_HOUR))).toMatchObject({
      status: 429,
      body: { code: 'too_many_documents' },
    });
    expect((await ask(owner, path, period(0))).status).toBe(200);
    clock.advance(60 * 60 * 1000);
    expect((await ask(owner, path, period(NEW_DOCUMENTS_PER_HOUR))).status).toBe(200);
  });

  it('makes a real PDF with the real browser', async () => {
    const owner = await shop();
    const bill = await sell(owner);
    await call('PUT', '/settings/printing', owner, { billLanguage: 'hi', footerNote: null });
    browser = (html) => htmlToPdf(html, { executablePath: process.env.CHROMIUM_PATH });
    const path = `/bills/${bill.id}/pdf`;
    const { body } = await ask(owner, path);
    const { content } = await fetchFile(owner, path, body.id);
    expect(content).toMatch(/^%PDF-/);
    // The fonts are in the file, so the Hindi is drawn the same on every phone.
    expect(content).toContain('IBMPlexSansDevanagari');
  });
});

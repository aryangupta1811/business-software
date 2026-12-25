// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP: salary months, advances
// and payments (P2.4 design sections 2, 5 to 7 and 9; Module 05 #3, #4, #10–#30; ADR 0054).
import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import {
  createDatabase,
  findSalaryMismatches,
  withBusiness,
  type Database,
} from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  STAFF_SWITCHES,
  type MonthView,
  type RegisterView,
  type SalaryAdjustmentView,
  type SalaryEntryView,
  type SalaryMonthView,
  type SalaryPersonView,
  type SalaryRow,
  type SalarySlip,
  type StaffView,
} from '@business-software/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_CONTROLLERS, createApp } from '../app.js';
import { Browser, FakeClock, type Answer } from '../testing/browser.js';

const PASSWORD = 'correct horse battery';
const STAFF_PASSWORD = 'a counter password';
/** The fake clock's day in India. October 2026 is over: 31 days, so a day's pay is a fraction. */
const TODAY = '2026-11-19';
const OCTOBER = '2026-10';
const DAY_MS = 86_400_000;
const SALARY_SWITCHES = ['salary.view', 'salary.set', 'salary.advance', 'salary.pay'];
const OTHER_SWITCHES = ['billing.sell', 'attendance.mark', 'attendance.view_all'];

describe('salary months, advances and payments', () => {
  let server: TestDatabase;
  let admin: Database;
  let app: INestApplication;
  let base: string;
  const clock = new FakeClock();
  const start = clock.time;
  const shops: string[] = [];
  let count = 0;

  const query = async <T>(text: string, values: unknown[] = []) =>
    (await admin.pool.query<T & Record<string, unknown>>(text, values)).rows;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a typed body helper
  const as = <T>(answer: Answer) => answer.body as unknown as T;

  async function signUp() {
    count += 1;
    const owner = new Browser(base, `198.51.100.${String(count)}`);
    const response = await owner.call('POST', '/signup', {
      businessName: `Shop ${String(count)}`,
      businessType: 'kirana',
      phone: '9111111111',
      stateCode: '27',
      gstStatus: 'regular',
      email: `salary${String(count)}@example.com`,
      password: PASSWORD,
    });
    expect(response.status).toBe(201);
    const businessId = (response.body as { businessId: string }).businessId;
    shops.push(businessId);
    const session = await owner.session();
    const branchId = (session.body as { branch: { id: string } }).branch.id;
    return { owner, businessId, branchId };
  }
  type Shop = Awaited<ReturnType<typeof signUp>>;

  /** Someone who joined on 1 October, paid ₹10,000 a month from then unless `rate` differs. */
  async function person(
    shop: Shop,
    extra: Record<string, unknown> = {},
    rate: Record<string, unknown> | null = { kind: 'monthly', amountPaise: 1_000_000 },
  ) {
    const answer = await shop.owner.call('POST', '/staff', {
      name: 'Raju',
      homeBranchId: shop.branchId,
      joiningDate: '2026-10-01',
      ...extra,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const { id } = as<StaffView>(answer);
    if (rate !== null) {
      const saved = await setRate(shop.owner, id, OCTOBER, rate);
      expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    }
    return id;
  }

  /** A logged-in cashier at the owner's computer, holding these switches. */
  async function cashier(shop: Shop, username: string, permissions: string[], branch?: string) {
    const id = await person(
      shop,
      {
        name: username,
        username,
        password: STAFF_PASSWORD,
        ownerPassword: PASSWORD,
        permissions,
        ...(branch !== undefined && { homeBranchId: branch }),
      },
      null,
    );
    const staff = new Browser(base, shop.owner.ip);
    staff.jar.set('__Host-device', shop.owner.jar.get('__Host-device') ?? '');
    const answer = await staff.call('POST', '/login/staff', { username, password: STAFF_PASSWORD });
    expect(answer.status).toBe(200);
    await staff.session();
    return { id, staff };
  }

  const setRate = (browser: Browser, id: string, fromMonth: string, rate: object) =>
    browser.call('POST', `/staff/${id}/salary-rates`, { fromMonth, ...rate });
  const mark = (browser: Browser, id: string, date: string, status: string, extra = {}) =>
    browser.call('PUT', `/attendance/${id}/${date}`, {
      status,
      version: null,
      reason: 'Checked the notebook',
      ...extra,
    });
  const marked = async (shop: Shop, id: string, date: string, status: string, extra = {}) => {
    const answer = await mark(shop.owner, id, date, status, extra);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  };
  const adjust = (browser: Browser, id: string, body: Record<string, unknown>) =>
    browser.call('POST', `/salary/people/${id}/adjustments`, {
      requestKey: crypto.randomUUID(),
      month: OCTOBER,
      reason: 'Diwali',
      ...body,
    });
  const money = (
    browser: Browser,
    id: string,
    what: 'payments' | 'advances' | 'repayments',
    amountPaise: number,
    extra: Record<string, unknown> = {},
  ) =>
    browser.call('POST', `/salary/people/${id}/${what}`, {
      requestKey: crypto.randomUUID(),
      amountPaise,
      mode: 'cash',
      ...extra,
    });
  const finalize = (
    browser: Browser,
    id: string,
    payablePaise: number,
    { month = OCTOBER, requestKey = crypto.randomUUID() } = {},
  ) =>
    browser.call('POST', `/salary/people/${id}/months/${month}/finalize`, {
      requestKey,
      payablePaise,
    });
  const finalized = async (shop: Shop, id: string, payablePaise: number, month = OCTOBER) => {
    const answer = await finalize(shop.owner, id, payablePaise, { month });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return as<SalarySlip>(answer);
  };
  const people = async (browser: Browser, month = OCTOBER, extra = '') => {
    const answer = await browser.call('GET', `/salary/months/${month}${extra}`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return as<SalaryMonthView>(answer).people;
  };
  const rowOf = async (browser: Browser, id: string, month = OCTOBER): Promise<SalaryRow> => {
    const row = (await people(browser, month)).find((candidate) => candidate.userId === id);
    if (row === undefined) throw new Error('not in the month');
    return row;
  };
  const view = async (browser: Browser, id: string) => {
    const answer = await browser.call('GET', `/salary/people/${id}`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return as<SalaryPersonView>(answer);
  };
  const deactivate = async (shop: Shop, id: string) => {
    expect((await shop.owner.call('POST', `/staff/${id}/deactivate`, {})).status).toBe(200);
  };
  const logged = (businessId: string, action: string) =>
    query<{ reason: string | null; before: object | null; after: object | null }>(
      'select reason, before, after from entry_log where business_id = $1 and action = $2 order by id',
      [businessId, action],
    );

  /** Runs two requests on one person so that the first surely gets the person's lock first. */
  async function inOrder(id: string, first: () => Promise<Answer>, second: () => Promise<Answer>) {
    const holder = await admin.pool.connect();
    const waiting = async (wanted: number) => {
      for (let tries = 0; tries < 300; tries += 1) {
        const [row] = await query<{ n: string }>(
          "select count(*) as n from pg_stat_activity where wait_event_type = 'Lock'",
        );
        if (Number(row?.n) >= wanted) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('The request never waited for the lock');
    };
    try {
      await holder.query('begin');
      await holder.query('select 1 from users where id = $1 for update', [id]);
      const one = first();
      await waiting(1);
      const two = second();
      await waiting(2);
      await holder.query('commit');
      return await Promise.all([one, two]);
    } finally {
      await holder.query('rollback'); // nothing to roll back after the commit
      holder.release();
    }
  }

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { clock },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/api`;
  });

  beforeEach(() => {
    clock.time = start;
  });

  // Every balance is the sum of its ledger, after every test.
  afterEach(async () => {
    for (const businessId of shops) {
      expect(await withBusiness(admin.db, businessId, (tx) => findSalaryMismatches(tx))).toEqual(
        [],
      );
    }
  });

  afterAll(async () => {
    await app.close();
    await admin.close();
    await server.stop();
  });

  describe('a month before it is finalized', () => {
    it('works the pay out from the marks, the defaults and the adjustments (#10–#17, #29)', async () => {
      const shop = await signUp();
      const id = await person(shop, {
        weeklyOffDay: 0,
        paidLeavesPerMonth: 1,
        overtimeRatePaise: 6_000,
      });
      await marked(shop, id, '2026-10-05', 'absent');
      await marked(shop, id, '2026-10-06', 'half_day');
      await marked(shop, id, '2026-10-07', 'paid_leave');
      await marked(shop, id, '2026-10-08', 'paid_leave');
      await marked(shop, id, '2026-10-09', 'present', { overtimeMinutes: 210 });
      await marked(shop, id, '2026-10-11', 'present'); // a Sunday, the weekly off
      expect(
        (await adjust(shop.owner, id, { kind: 'addition', amountPaise: 100_000 })).status,
      ).toBe(201);
      const { slip, block } = await rowOf(shop.owner, id);
      // ₹10,000 ÷ 31: 2.5 days off (1 + ½ + 1 leave beyond the quota) and 1 extra day.
      expect(slip).toMatchObject({
        id: null,
        daysOnRegister: 31,
        absentHalfDays: 5,
        extraHalfDays: 2,
        leaveBeyondQuota: 1,
        overtimeMinutes: 210,
        basicPaise: 1_000_000,
        absentPaise: 80_645,
        offDayWorkPaise: 32_258,
        overtimePaise: 21_000,
        additionsPaise: 100_000,
        payablePaise: 1_072_600,
        roundOffPaise: -13,
        settlement: false,
      });
      expect(slip.counts).toMatchObject({ absent: 1, halfDay: 1, paidLeave: 2, weeklyOff: 3 });
      expect(block).toBeNull();
    });

    it('counts a running month only up to today, and won’t finalize it', async () => {
      const shop = await signUp();
      const id = await person(shop, {}, null);
      expect((await rowOf(shop.owner, id)).block).toBe('salary_not_set');
      expect((await finalize(shop.owner, id, 0)).body).toMatchObject({ code: 'salary_not_set' });
      await setRate(shop.owner, id, '2026-11', { kind: 'daily', amountPaise: 50_000 });
      const { slip, block } = await rowOf(shop.owner, id, '2026-11');
      expect(slip).toMatchObject({ daysOnRegister: 19, payablePaise: 19 * 50_000 });
      expect(block).toBe('month_running');
      const answer = await finalize(shop.owner, id, 19 * 50_000, { month: '2026-11' });
      expect(answer).toMatchObject({ status: 422, body: { code: 'month_running' } });
    });

    it('uses each month’s own rate, and lets only a month without one get it late (#3, #30)', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const rate = { kind: 'monthly', amountPaise: 1_500_000 };
      expect(await setRate(shop.owner, id, OCTOBER, rate)).toMatchObject({
        status: 400,
        body: { fields: { fromMonth: 'past_month' } },
      });
      expect((await setRate(shop.owner, id, '2026-09', rate)).status).toBe(400);
      expect((await setRate(shop.owner, id, '2026-11', rate)).status).toBe(201);
      expect((await rowOf(shop.owner, id)).slip.payablePaise).toBe(1_000_000);
      expect((await rowOf(shop.owner, id, '2026-11')).slip.rate?.amountPaise).toBe(1_500_000);
    });

    it('takes an adjustment off again, once, and keeps both in the log (#16, #27)', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const body = {
        requestKey: crypto.randomUUID(),
        kind: 'fine',
        amountPaise: 50_000,
        reason: 'Broke a jar',
      };
      const fine = as<SalaryAdjustmentView>(await adjust(shop.owner, id, body));
      // The same request again changes nothing; the same key for another amount is refused.
      expect(as<SalaryAdjustmentView>(await adjust(shop.owner, id, body)).id).toBe(fine.id);
      expect(await adjust(shop.owner, id, { ...body, amountPaise: 1 })).toMatchObject({
        status: 422,
        body: { code: 'key_reused' },
      });
      const { slip } = await rowOf(shop.owner, id);
      expect(slip).toMatchObject({
        finesPaise: 50_000,
        payablePaise: 950_000,
        adjustments: [{ id: fine.id, reason: 'Broke a jar' }],
        warnings: ['fines_over_limit'],
      });
      const remove = () => shop.owner.call('POST', `/salary/adjustments/${fine.id}/remove`);
      expect((await remove()).status).toBe(204);
      expect((await remove()).status).toBe(204);
      expect((await rowOf(shop.owner, id)).slip).toMatchObject({ finesPaise: 0, adjustments: [] });
      expect(await logged(shop.businessId, 'salary.adjustment_added')).toEqual([
        expect.objectContaining({ reason: 'Broke a jar' }),
      ]);
      expect(await logged(shop.businessId, 'salary.adjustment_removed')).toHaveLength(1);
    });

    it('takes adjustments from the joining month to the next one only', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const add = async (month: string) =>
        (await adjust(shop.owner, id, { month, kind: 'addition', amountPaise: 100 })).status;
      expect(await add('2026-09')).toBe(400);
      expect(await add('2026-12')).toBe(201);
      expect(await add('2027-01')).toBe(400);
    });
  });

  describe('finalizing (#19)', () => {
    it('saves the month once, owes the pay, and answers a retry with the same slip', async () => {
      const shop = await signUp();
      const id = await person(shop);
      await marked(shop, id, '2026-10-05', 'absent');
      const requestKey = crypto.randomUUID();
      const [one, two] = await Promise.all([
        finalize(shop.owner, id, 967_700, { requestKey }),
        finalize(shop.owner, id, 967_700, { requestKey }),
      ]);
      expect([one.status, two.status]).toEqual([201, 201]);
      expect(one.body).toEqual(two.body);
      expect(as<SalarySlip>(one)).toMatchObject({
        payablePaise: 967_700,
        roundOffPaise: -42,
        unpaidPaise: 967_700,
      });
      expect(await finalize(shop.owner, id, 967_700)).toMatchObject({
        status: 409,
        body: { code: 'already_finalized' },
      });
      expect(
        await finalize(shop.owner, id, 1_000_000, { requestKey, month: '2026-11' }),
      ).toMatchObject({ status: 422, body: { code: 'key_reused' } });
      const row = await rowOf(shop.owner, id);
      expect(row).toMatchObject({ duePaise: 967_700, block: 'already_finalized' });
      expect(row.slip).toEqual(one.body);
      expect((await view(shop.owner, id)).entries).toHaveLength(1);
      expect(await logged(shop.businessId, 'salary.month_finalized')).toHaveLength(1);
    });

    it('lets two counters finalize one month only once', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const answers = await Promise.all(
        Array.from({ length: 4 }, () => finalize(shop.owner, id, 1_000_000)),
      );
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409, 409]);
      expect((await rowOf(shop.owner, id)).duePaise).toBe(1_000_000);
    });

    it('saves nothing when the pay is not what the screen showed', async () => {
      const shop = await signUp();
      const id = await person(shop);
      expect(await finalize(shop.owner, id, 999_900)).toMatchObject({
        status: 409,
        body: { code: 'changed' },
      });
      expect((await rowOf(shop.owner, id)).slip.id).toBeNull();
    });

    it('refuses while more is taken off than there is to pay', async () => {
      const shop = await signUp();
      const id = await person(shop);
      await adjust(shop.owner, id, { kind: 'deduction', amountPaise: 1_000_001 });
      expect((await rowOf(shop.owner, id)).slip.overDeductedPaise).toBe(1);
      expect(await finalize(shop.owner, id, 0)).toMatchObject({
        status: 422,
        body: { code: 'deductions_too_big' },
      });
    });

    it('closes the month: its register, its adjustments and the joining date', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const bonus = as<SalaryAdjustmentView>(
        await adjust(shop.owner, id, { kind: 'addition', amountPaise: 100 }),
      );
      await finalized(shop, id, 1_000_100);
      const refused = { status: 409, body: { code: 'month_finalized' } };
      expect(await mark(shop.owner, id, '2026-10-05', 'absent')).toMatchObject(refused);
      expect(await adjust(shop.owner, id, { kind: 'addition', amountPaise: 100 })).toMatchObject(
        refused,
      );
      expect(await shop.owner.call('POST', `/salary/adjustments/${bonus.id}/remove`)).toMatchObject(
        refused,
      );
      expect(
        await shop.owner.call('PUT', `/staff/${id}`, {
          name: 'Raju',
          homeBranchId: shop.branchId,
          joiningDate: '2026-09-15',
        }),
      ).toMatchObject({ status: 409, body: { code: 'salary_finalized' } });
      // The next month is still open.
      await marked(shop, id, '2026-11-02', 'absent');
    });

    it('keeps showing the days it was paid for, whatever changes later', async () => {
      const shop = await signUp();
      const id = await person(shop, { weeklyOffDay: 0 });
      await finalized(shop, id, 1_000_000);
      const update = await shop.owner.call('PUT', `/staff/${id}`, {
        name: 'Raju',
        homeBranchId: shop.branchId,
        weeklyOffDay: 1,
        paidLeavesPerMonth: 4,
      });
      expect(update.status).toBe(200);
      const holiday = { date: '2026-10-06', name: 'Late idea', branchId: null };
      expect((await shop.owner.call('POST', '/holidays', holiday)).status).toBe(201);
      const month = as<MonthView>(
        await shop.owner.call('GET', `/attendance/month?userId=${id}&month=${OCTOBER}`),
      );
      expect(month).toMatchObject({ locked: true, paidLeavesPerMonth: 0 });
      expect(month.counts).toMatchObject({ weeklyOff: 4, holiday: 0, present: 27 });
      const onDay = async (date: string) =>
        as<RegisterView>(await shop.owner.call('GET', `/attendance?date=${date}`)).rows[0];
      expect(await onDay('2026-10-06')).toMatchObject({ status: 'present', locked: true });
      expect(await onDay('2026-10-04')).toMatchObject({ status: 'weekly_off', locked: true });
      expect(await onDay('2026-11-02')).toMatchObject({ status: 'weekly_off', locked: false });
      expect((await rowOf(shop.owner, id)).slip.counts.weeklyOff).toBe(4);
    });

    it('never misses a register edit that races with it, whichever comes first', async () => {
      const shop = await signUp();
      const early = await person(shop);
      const [edited, changed] = await inOrder(
        early,
        () => mark(shop.owner, early, '2026-10-05', 'absent'),
        () => finalize(shop.owner, early, 1_000_000),
      );
      expect(edited.status).toBe(200);
      expect(changed).toMatchObject({ status: 409, body: { code: 'changed' } });
      const late = await person(shop);
      const [saved, refused] = await inOrder(
        late,
        () => finalize(shop.owner, late, 1_000_000),
        () => mark(shop.owner, late, '2026-10-05', 'absent'),
      );
      expect(saved.status).toBe(201);
      expect(refused).toMatchObject({ status: 409, body: { code: 'month_finalized' } });
    });
  });

  describe('advances (#20–#22)', () => {
    it('recovers one larger than a salary at half the pay a month, and carries the rest', async () => {
      const shop = await signUp();
      const id = await person(shop);
      expect((await money(shop.owner, id, 'advances', 3_000_000)).status).toBe(201);
      const { slip } = await rowOf(shop.owner, id);
      expect(slip).toMatchObject({
        recoveryPaise: 500_000,
        payablePaise: 500_000,
        advanceAfterPaise: 2_500_000,
        warnings: [],
      });
      expect(await finalized(shop, id, 500_000)).toMatchObject({ advanceAfterPaise: 2_500_000 });
      const person1 = await view(shop.owner, id);
      expect(person1).toMatchObject({ advancePaise: 2_500_000, duePaise: 500_000 });
      expect(person1.entries.map((entry) => [entry.kind, entry.month])).toEqual([
        ['salary_earned', OCTOBER],
        ['advance_recovered', OCTOBER],
        ['advance_given', null],
      ]);
    });

    it('takes the amount the owner set, or nothing while it is paused', async () => {
      const shop = await signUp();
      const id = await person(shop);
      await money(shop.owner, id, 'advances', 500_000);
      const plan = (perMonthPaise: number | null, capPercent = 50) =>
        shop.owner.call('PUT', `/salary/people/${id}/recovery`, { perMonthPaise, capPercent });
      const recovery = async () => (await rowOf(shop.owner, id)).slip.recoveryPaise;
      expect((await plan(200_000)).status).toBe(200);
      expect(await recovery()).toBe(200_000);
      await plan(0);
      expect(await recovery()).toBe(0);
      await plan(null, 10);
      expect(await recovery()).toBe(100_000);
      await plan(null, 10);
      expect(await logged(shop.businessId, 'salary.recovery_changed')).toHaveLength(3);
    });

    it('takes money back, up to what is left, and never pays twice for one request', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const requestKey = crypto.randomUUID();
      const given = await Promise.all(
        Array.from({ length: 3 }, () => money(shop.owner, id, 'advances', 100_000, { requestKey })),
      );
      expect(given.map((answer) => answer.status)).toEqual([201, 201, 201]);
      expect(new Set(given.map((answer) => as<SalaryEntryView>(answer).id)).size).toBe(1);
      expect(await money(shop.owner, id, 'advances', 200_000, { requestKey })).toMatchObject({
        status: 422,
        body: { code: 'key_reused' },
      });
      expect(await money(shop.owner, id, 'repayments', 100_001)).toMatchObject({
        status: 422,
        body: { code: 'more_than_advance', availablePaise: 100_000 },
      });
      expect((await money(shop.owner, id, 'repayments', 40_000)).status).toBe(201);
      expect((await view(shop.owner, id)).advancePaise).toBe(60_000);
      expect(await logged(shop.businessId, 'salary.advance_given')).toHaveLength(1);
      expect(await logged(shop.businessId, 'salary.advance_repaid')).toHaveLength(1);
    });
  });

  describe('paying (#23)', () => {
    it('takes part payments up to what is due, the oldest month first', async () => {
      const shop = await signUp();
      const id = await person(shop);
      expect(await money(shop.owner, id, 'payments', 100)).toMatchObject({
        status: 422,
        body: { code: 'more_than_due', availablePaise: 0 },
      });
      await finalized(shop, id, 1_000_000);
      clock.advance(12 * DAY_MS); // 1 December: November is over
      await shop.owner.call('POST', '/login', {
        email: `salary${String(count)}@example.com`,
        password: PASSWORD,
      });
      await finalized(shop, id, 1_000_000, '2026-11');
      expect((await money(shop.owner, id, 'payments', 600_000)).status).toBe(201);
      expect((await money(shop.owner, id, 'payments', 700_000, { mode: 'upi' })).status).toBe(201);
      const after = await view(shop.owner, id);
      expect(after.duePaise).toBe(700_000);
      expect(after.slips.map((slip) => [slip.month, slip.unpaidPaise])).toEqual([
        ['2026-11', 700_000],
        [OCTOBER, 0],
      ]);
    });

    it('pays once however often the same payment is sent', async () => {
      const shop = await signUp();
      const id = await person(shop);
      await finalized(shop, id, 1_000_000);
      const requestKey = crypto.randomUUID();
      const sent = await Promise.all(
        Array.from({ length: 4 }, () => money(shop.owner, id, 'payments', 400_000, { requestKey })),
      );
      expect(sent.map((answer) => answer.status)).toEqual([201, 201, 201, 201]);
      expect((await view(shop.owner, id)).duePaise).toBe(600_000);
      expect(await logged(shop.businessId, 'salary.paid')).toHaveLength(1);
    });
  });

  describe('the owner’s corrections', () => {
    const secret = { ownerPassword: PASSWORD, reason: 'Typed twice' };

    it('takes a payment or an advance back with a reason and the password, once', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const advance = as<SalaryEntryView>(await money(shop.owner, id, 'advances', 100_000));
      const reverse = (entryId: string, body: object = {}) =>
        shop.owner.call('POST', `/salary/entries/${entryId}/reverse`, {
          requestKey: crypto.randomUUID(),
          ...secret,
          ...body,
        });
      expect((await reverse(advance.id, { ownerPassword: 'wrong password' })).status).toBe(401);
      expect((await reverse(advance.id, { reason: ' ' })).status).toBe(400);
      const requestKey = crypto.randomUUID();
      const first = await reverse(advance.id, { requestKey });
      expect(first.status).toBe(201);
      expect((await reverse(advance.id, { requestKey })).body).toEqual(first.body);
      expect(await reverse(advance.id)).toMatchObject({
        status: 409,
        body: { code: 'already_reversed' },
      });
      expect(await logged(shop.businessId, 'salary.entry_reversed')).toEqual([
        expect.objectContaining({ reason: 'Typed twice' }),
      ]);

      const used = as<SalaryEntryView>(await money(shop.owner, id, 'advances', 100_000));
      await finalized(shop, id, 900_000);
      expect(await reverse(used.id)).toMatchObject({ status: 409, body: { code: 'already_used' } });
      const [earned] = (await view(shop.owner, id)).entries;
      expect(await reverse(earned?.id ?? '')).toMatchObject({
        status: 409,
        body: { code: 'not_reversible' },
      });
      expect((await view(shop.owner, id)).duePaise).toBe(900_000);
    });

    it('settles someone who left: pay to the last day less the whole advance, and writes off the rest (#4)', async () => {
      const shop = await signUp();
      const id = await person(shop);
      await finalized(shop, id, 1_000_000);
      await money(shop.owner, id, 'payments', 1_000_000);
      await money(shop.owner, id, 'advances', 900_000);
      await deactivate(shop, id); // 19 November: 19 of 30 days, ₹6,333.33
      const { slip, block, leftOn } = await rowOf(shop.owner, id, '2026-11');
      expect(leftOn).toBe(TODAY);
      expect(block).toBeNull();
      expect(slip).toMatchObject({
        settlement: true,
        daysOnRegister: 19,
        recoveryPaise: 633_300,
        payablePaise: 0,
        roundOffPaise: -33,
        advanceAfterPaise: 266_700,
      });
      await finalized(shop, id, 0, '2026-11');
      // Still in view with a balance, in a month they never worked.
      expect((await rowOf(shop.owner, id, '2026-12')).advancePaise).toBe(266_700);
      const writeOff = (body: object = {}) =>
        shop.owner.call('POST', `/salary/people/${id}/write-off`, {
          requestKey: crypto.randomUUID(),
          amountPaise: 266_700,
          ...secret,
          ...body,
        });
      expect((await writeOff({ ownerPassword: 'wrong password' })).status).toBe(401);
      expect((await writeOff({ reason: '' })).status).toBe(400);
      expect((await writeOff({ amountPaise: 266_701 })).status).toBe(422);
      expect((await writeOff()).status).toBe(201);
      expect((await view(shop.owner, id)).advancePaise).toBe(0);
      expect(
        (await people(shop.owner, '2026-12')).map((candidate) => candidate.userId),
      ).not.toContain(id);
    });
  });

  it('leaves the days someone was away off the register and the pay (9.4)', async () => {
    const shop = await signUp();
    const id = await person(shop, {}, null);
    await setRate(shop.owner, id, '2026-11', { kind: 'daily', amountPaise: 50_000 });
    await deactivate(shop, id); // worked 1 to 19 November
    clock.advance(6 * DAY_MS); // the 25th
    await shop.owner.call('POST', '/login', {
      email: `salary${String(count)}@example.com`,
      password: PASSWORD,
    });
    const back = await shop.owner.call('POST', `/staff/${id}/reactivate`, {
      ownerPassword: PASSWORD,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await rowOf(shop.owner, id, '2026-11')).slip).toMatchObject({
      daysOnRegister: 20,
      payablePaise: 20 * 50_000,
    });
    const onDay = async (date: string) =>
      as<RegisterView>(await shop.owner.call('GET', `/attendance?date=${date}`)).rows.length;
    expect(await onDay('2026-11-19')).toBe(1);
    expect(await onDay('2026-11-20')).toBe(0);
    expect(await onDay('2026-11-24')).toBe(0);
    expect(await onDay('2026-11-25')).toBe(1);
    expect(await mark(shop.owner, id, '2026-11-22', 'present')).toMatchObject({
      status: 422,
      body: { code: 'not_on_register' },
    });
  });

  describe('who may see and do what (#25, #26)', () => {
    /** Every salary route that changes something, and the switch it needs. */
    const writes = (id: string): [string, string, string, object][] => {
      const requestKey = crypto.randomUUID();
      const cash = { requestKey, amountPaise: 100, mode: 'cash' };
      return [
        [
          'salary.set',
          'POST',
          `/salary/people/${id}/adjustments`,
          { requestKey, month: '2026-11', kind: 'addition', amountPaise: 100, reason: 'Tea' },
        ],
        [
          'salary.set',
          'POST',
          `/staff/${id}/salary-rates`,
          { fromMonth: '2026-12', kind: 'daily', amountPaise: 100 },
        ],
        ['salary.advance', 'POST', `/salary/people/${id}/advances`, cash],
        [
          'salary.advance',
          'POST',
          `/salary/people/${id}/repayments`,
          { ...cash, requestKey: crypto.randomUUID() },
        ],
        [
          'salary.pay',
          'POST',
          `/salary/people/${id}/months/${OCTOBER}/finalize`,
          { requestKey, payablePaise: 1_000_000 },
        ],
        [
          'salary.pay',
          'POST',
          `/salary/people/${id}/payments`,
          { ...cash, requestKey: crypto.randomUUID() },
        ],
      ];
    };

    it('each switch opens its own routes and no other, never the caller’s own or another branch’s', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const second = await shop.owner.call('POST', '/branches', {
        name: 'Second',
        code: 'B2',
        stateCode: '27',
        address: '',
        pinCode: '',
        gstin: '',
        drugLicence: '',
        fssai: '',
      });
      expect(second.status, JSON.stringify(second.body)).toBe(201);
      const far = await person(shop, { homeBranchId: (second.body as { id: string }).id });
      for (const held of ['salary.set', 'salary.advance', 'salary.pay']) {
        const { id: self, staff } = await cashier(shop, held.replace('salary.', 'has'), [
          ...OTHER_SWITCHES,
          'salary.view',
          held,
        ]);
        for (const [needed, method, path, body] of writes(id)) {
          const { status } = await staff.call(method, path, body);
          if (needed === held) expect(status, `${held} ${path}`).toBe(201);
          else expect(status, `${held} ${path}`).toBe(403);
        }
        const mine = writes(self).filter(([needed]) => needed === held);
        for (const [, method, path, body] of mine) {
          expect(await staff.call(method, path, body), path).toMatchObject({
            status: 403,
            body: { code: 'own_salary' },
          });
        }
        for (const [, method, path, body] of writes(far).filter(([needed]) => needed === held)) {
          expect(await staff.call(method, path, body), path).toMatchObject({
            status: 403,
            body: { code: 'other_branch' },
          });
        }
        // Reading: the branch's own people, whatever branch is asked for.
        const seen = (await people(staff, OCTOBER, '?branch=all')).map((row) => row.userId);
        expect(seen).toContain(id);
        expect(seen).not.toContain(far);
        for (const path of [`/salary/people/${far}`, `/staff/${far}/salary-rates`]) {
          expect(await staff.call('GET', path)).toMatchObject({
            status: 403,
            body: { code: 'other_branch' },
          });
        }
      }
    });

    it('keeps the recovery plan, write-offs and reversals for the owner', async () => {
      const shop = await signUp();
      const id = await person(shop);
      const advance = as<SalaryEntryView>(await money(shop.owner, id, 'advances', 100));
      const { staff } = await cashier(shop, 'manager', [...OTHER_SWITCHES, ...SALARY_SWITCHES]);
      const body = {
        requestKey: crypto.randomUUID(),
        ownerPassword: PASSWORD,
        reason: 'Mistake',
      };
      const tries: [string, string, object][] = [
        ['PUT', `/salary/people/${id}/recovery`, { perMonthPaise: 0, capPercent: 50 }],
        ['POST', `/salary/people/${id}/write-off`, { ...body, amountPaise: 100 }],
        ['POST', `/salary/entries/${advance.id}/reverse`, body],
      ];
      for (const [method, path, sent] of tries) {
        expect((await staff.call(method, path, sent)).status, path).toBe(403);
      }
      expect((await view(staff, id)).advancePaise).toBe(100);
    });

    it('shows everyone their own finalized months, and nobody else’s through any route', async () => {
      const shop = await signUp();
      // Every switch there is, but not the salary ones.
      const { id: self, staff } = await cashier(
        shop,
        'curious',
        STAFF_SWITCHES.filter((entry) => entry.group !== 'salary').map((entry) => entry.permission),
      );
      await setRate(shop.owner, self, OCTOBER, { kind: 'monthly', amountPaise: 1_000_000 });
      await finalized(shop, self, 1_000_000);
      expect(await view(staff, self)).toMatchObject({
        duePaise: 1_000_000,
        slips: [{ month: OCTOBER, payablePaise: 1_000_000 }],
      });

      // Figures that can't be anything else, set every way a salary can show.
      const id = await person(
        shop,
        { overtimeRatePaise: 76_543 },
        { kind: 'monthly', amountPaise: 76_543_100 },
      );
      await money(shop.owner, id, 'advances', 7_654_300);
      const { slip } = await rowOf(shop.owner, id);
      await finalized(shop, id, slip.payablePaise);
      const figures = /76_?543|68888/;
      const secret = JSON.stringify(await rowOf(shop.owner, id));
      expect(secret).toMatch(figures);
      expect(String(slip.payablePaise)).toMatch(/^68888/);

      const fill = (path: string) =>
        path.replace(':month', OCTOBER).replace(':date', TODAY).replace(/:\w+/g, id);
      const paths = API_CONTROLLERS.flatMap((controller) => {
        const prototype = controller.prototype as unknown as Record<string, unknown>;
        const root = Reflect.getMetadata('path', controller) as string;
        return Object.getOwnPropertyNames(prototype).flatMap((name) => {
          const handler = prototype[name];
          if (name === 'constructor' || typeof handler !== 'function') return [];
          const path = Reflect.getMetadata('path', handler) as string | undefined;
          const method = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
          if (path === undefined || method !== RequestMethod.GET) return [];
          return [`/${root}/${path === '/' ? '' : path}`.replace(/\/+/g, '/').replace(/\/$/, '')];
        });
      });
      expect(paths).toContain('/salary/months/:month');
      const tried = [
        ...paths.map(fill),
        `/attendance?date=${TODAY}`,
        '/attendance?date=2026-10-05',
        `/attendance/month?userId=${id}&month=${OCTOBER}`,
      ];
      let answered = 0;
      for (const path of tried) {
        const answer = await staff.call('GET', path);
        if (answer.status === 200) answered += 1;
        expect(JSON.stringify(answer.body), path).not.toMatch(figures);
      }
      expect(answered).toBeGreaterThan(5);
      for (const path of [
        `/salary/months/${OCTOBER}`,
        `/salary/people/${id}`,
        `/staff/${id}/salary-rates`,
        '/staff',
      ]) {
        expect((await staff.call('GET', path)).status, path).toBe(403);
      }
    });

    it('finds nothing of another business, by any id', async () => {
      const mine = await signUp();
      const theirs = await signUp();
      const id = await person(theirs);
      const advance = as<SalaryEntryView>(await money(theirs.owner, id, 'advances', 100));
      const bonus = as<SalaryAdjustmentView>(
        await adjust(theirs.owner, id, { kind: 'addition', amountPaise: 100 }),
      );
      for (const [, method, path, body] of writes(id)) {
        expect((await mine.owner.call(method, path, body)).status, path).toBe(404);
      }
      const secret = {
        requestKey: crypto.randomUUID(),
        ownerPassword: PASSWORD,
        reason: 'Mistake',
      };
      const others: [string, string, object?][] = [
        ['GET', `/salary/people/${id}`],
        ['POST', `/salary/adjustments/${bonus.id}/remove`],
        ['PUT', `/salary/people/${id}/recovery`, { perMonthPaise: 0, capPercent: 50 }],
        ['POST', `/salary/people/${id}/write-off`, { ...secret, amountPaise: 100 }],
        ['POST', `/salary/entries/${advance.id}/reverse`, secret],
      ];
      for (const [method, path, body] of others) {
        expect((await mine.owner.call(method, path, body)).status, path).toBe(404);
      }
      expect(await people(mine.owner, OCTOBER, `?branch=${theirs.branchId}`)).toEqual([]);
    });
  });
});

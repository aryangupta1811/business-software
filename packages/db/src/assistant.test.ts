// Integration test on a throwaway PostgreSQL (ADR 0013): what the assistant's tables refuse, and
// the month's money, which must never go over a cap however many ask at once (`09` #19).
import { APP_CAP_MICRO_USD, BUSINESS_CAP_MICRO_USD } from '@business-software/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  readAssistantSpend,
  reserveAssistantSpend,
  settleAssistantSpend,
} from './assistant-spend.js';
import { createDatabase, type Database } from './client.js';
import { assistantCalls, assistantQuestions, businesses } from './schema.js';
import { withBusiness, withNewBusiness, type Transaction } from './tenancy.js';
import { insertTestBusiness, startTestDatabase, type TestDatabase } from './testing.js';

function failsWith(code: string) {
  return { cause: expect.objectContaining({ code }) as unknown };
}

describe('the assistant in the database', () => {
  let server: TestDatabase;
  let runtime: Database;
  type Shop = Awaited<ReturnType<typeof insertTestBusiness>>;

  const signUp = (name: string): Promise<Shop> =>
    withNewBusiness(runtime.db, (tx, businessId) => insertTestBusiness(tx, businessId, name));
  const as = <T>(shop: Shop, work: (tx: Transaction) => Promise<T>) =>
    withBusiness(runtime.db, shop.businessId, work);

  beforeAll(async () => {
    server = await startTestDatabase();
    runtime = createDatabase(server.runtimeUrl, vi.fn());
  });

  afterAll(async () => {
    await runtime.close();
    await server.stop();
  });

  it('is off in a new business', async () => {
    const shop = await signUp('New shop');
    const [row] = await as(shop, (tx) => tx.select().from(businesses));
    expect(row?.assistantEnabled).toBe(false);
  });

  it('keeps questions and calls as they were written', async () => {
    const shop = await signUp('Written shop');
    const key = crypto.randomUUID();
    const question = {
      userId: shop.ownerId,
      sessionId: crypto.randomUUID(),
      chatId: crypto.randomUUID(),
      requestKey: key,
      question: 'Top item?',
      answer: 'Soap',
      lookups: [],
      uncheckedNumbers: [],
      outcome: 'answered',
    };
    await as(shop, async (tx) => {
      await tx.insert(assistantQuestions).values(question);
      await tx.insert(assistantCalls).values({
        userId: shop.ownerId,
        requestKey: key,
        model: 'm',
        inputTokens: 1,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 1,
        costMicroUsd: 12,
      });
    });
    await expect(
      as(shop, (tx) => tx.insert(assistantQuestions).values(question)),
    ).rejects.toMatchObject(failsWith('23505'));
    await expect(
      as(shop, (tx) => tx.update(assistantQuestions).set({ answer: 'Tea' })),
    ).rejects.toMatchObject(failsWith('42501'));
    await expect(
      as(shop, (tx) => tx.update(assistantCalls).set({ costMicroUsd: 0 })),
    ).rejects.toMatchObject(failsWith('42501'));
    await expect(as(shop, (tx) => tx.delete(assistantQuestions))).rejects.toMatchObject(
      failsWith('42501'),
    );
    const other = await signUp('Other shop');
    expect(await as(other, (tx) => tx.select().from(assistantQuestions))).toEqual([]);
  });

  it('adds what is set aside, gives back the difference, and starts again each month', async () => {
    const shop = await signUp('Saver');
    const month = '2030-01-01';
    expect(await as(shop, (tx) => reserveAssistantSpend(tx, month, 50_000))).toBe(true);
    await as(shop, (tx) => settleAssistantSpend(tx, month, 50_000, 12_345));
    expect(await as(shop, (tx) => readAssistantSpend(tx, month))).toEqual({
      used: 12_345,
      left: BUSINESS_CAP_MICRO_USD - 12_345,
    });
    expect((await as(shop, (tx) => readAssistantSpend(tx, '2030-02-01'))).used).toBe(0);
  });

  it('never passes the cap of a business, with twenty calls at once', async () => {
    const shop = await signUp('Busy');
    const month = '2030-03-01';
    const amount = BUSINESS_CAP_MICRO_USD / 8;
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => as(shop, (tx) => reserveAssistantSpend(tx, month, amount))),
    );
    expect(answers.filter(Boolean)).toHaveLength(8);
    expect(await as(shop, (tx) => readAssistantSpend(tx, month))).toEqual({
      used: BUSINESS_CAP_MICRO_USD,
      left: 0,
    });
    // A call that cost more than was set aside is still counted: the money is gone.
    await as(shop, (tx) => settleAssistantSpend(tx, month, 1, 101));
    expect((await as(shop, (tx) => readAssistantSpend(tx, month))).used).toBe(
      BUSINESS_CAP_MICRO_USD + 100,
    );
  });

  it('never passes the cap of the whole app, and says only how much is left', async () => {
    const month = '2030-04-01';
    const full = await Promise.all(['A', 'B', 'C'].map((name) => signUp(name)));
    for (const shop of full) {
      expect(await as(shop, (tx) => reserveAssistantSpend(tx, month, BUSINESS_CAP_MICRO_USD))).toBe(
        true,
      );
    }
    expect(BUSINESS_CAP_MICRO_USD * full.length).toBe(APP_CAP_MICRO_USD);
    const late = await signUp('Late');
    expect(await as(late, (tx) => reserveAssistantSpend(tx, month, 1))).toBe(false);
    expect(await as(late, (tx) => readAssistantSpend(tx, month))).toEqual({ used: 0, left: 0 });
  });

  it('counts every demo shop as one business: a weekly reset gives no fresh money', async () => {
    const month = '2030-05-01';
    const demo = async (name: string) => {
      const shop = await signUp(name);
      await as(shop, async (tx) => {
        await tx.update(businesses).set({ demo: true }).where(eq(businesses.id, shop.businessId));
        await tx.execute(sql`select app_register_demo_business()`);
      });
      return shop;
    };
    const [first, second] = [await demo('Demo 1'), await demo('Demo 2')];
    await as(first, (tx) => reserveAssistantSpend(tx, month, BUSINESS_CAP_MICRO_USD - 10));
    expect((await as(second, (tx) => readAssistantSpend(tx, month))).left).toBe(10);
    expect(await as(second, (tx) => reserveAssistantSpend(tx, month, 11))).toBe(false);
    expect(await as(second, (tx) => reserveAssistantSpend(tx, month, 10))).toBe(true);
  });

  it('needs a business, and hides its tables from the app', async () => {
    await expect(
      runtime.pool.query("select * from app_assistant_spend('2030-01-01', 1, 1, 1)"),
    ).rejects.toMatchObject({ code: 'P0002' });
    await expect(runtime.pool.query('select * from auth.assistant_spend')).rejects.toMatchObject({
      code: '42501',
    });
  });
});

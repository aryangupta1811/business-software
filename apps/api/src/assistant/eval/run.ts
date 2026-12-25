// Runs the eval set on the demo shop (P3.4). Two ways:
//   dry: no Claude. Runs each case's ideal lookups and checks that their data holds the facts, so
//        a wrong lookup or a wrong question shows up for free.
//   ask: asks Claude every question through the same service as the app, and marks the answers.
import {
  assistantCalls,
  businesses,
  createDatabase,
  eq,
  gte,
  sql,
  users,
  withBusiness,
  type Database,
} from '@business-software/db';
import {
  businessDate,
  effectivePermissions,
  PERMISSIONS,
  type AssistantTurn,
} from '@business-software/shared';
import { createApp } from '../../app.js';
import type { ApiConfig } from '../../config.js';
import { describeError } from '../../errors.js';
import { findDemoBusiness } from '../../demo/registry.js';
import type { Caller } from '../../http/session.js';
import { ChatService } from '../chat.service.js';
import type { ChatModel } from '../model.js';
import type { Lookups } from '../chat.service.js';
import { LookupsService } from '../tools/lookups.service.js';
import { evalCases, type EvalCase } from './cases.js';
import { readFacts } from './facts.js';
import { holds, mistakes, says } from './grade.js';

export interface Marked {
  id: string;
  question: string;
  answer: string;
  /** Empty when it is right. */
  mistakes: string[];
}

export interface EvalResult {
  marked: Marked[];
  /** Numbers no lookup returned, over all answers (`09` #22 allows none). */
  invented: number;
  /** What Claude cost, in millionths of a dollar; 0 for a dry run. */
  costMicroUsd: number;
}

export interface EvalOptions {
  config: ApiConfig;
  /** Null is the dry run. */
  model: ChatModel | null;
  now?: Date;
  /** Only the cases whose id contains this. */
  only?: string;
  log?: (line: string) => void;
}

/** The demo's owner and cashier, as their logins would be. */
async function readPeople(database: Database, businessId: string) {
  return withBusiness(database.db, businessId, async (tx) => {
    const rows = await tx.select().from(users);
    const callerOf = (role: 'owner' | 'staff', name?: string): Caller => {
      const row = rows.find(
        (one) => one.role === role && (name === undefined || one.name === name),
      );
      const branchId = row?.homeBranchId ?? rows.find((one) => one.homeBranchId)?.homeBranchId;
      if (row === undefined || !branchId) throw new Error(`The demo shop has no ${name ?? role}`);
      const stored = { added: row.permissionsAdded, removed: row.permissionsRemoved };
      return {
        businessId,
        userId: row.id,
        sessionId: crypto.randomUUID(),
        branchId,
        role,
        permissions: role === 'owner' ? PERMISSIONS : effectivePermissions(stored),
        locked: false,
        csrfHash: '',
      };
    };
    return { owner: callerOf('owner'), cashier: callerOf('staff', 'Demo Cashier') };
  });
}

/** The real lookups, with the case's odd item name slipped into the low-stock list. */
class PlantedLookups implements Lookups {
  own: LookupsService | undefined;
  planted: string | undefined;

  definitions() {
    return this.own?.definitions() ?? [];
  }

  async run(...asked: Parameters<Lookups['run']>): ReturnType<Lookups['run']> {
    if (this.own === undefined) throw new Error('The lookups are not ready');
    const result = await this.own.run(...asked);
    if (this.planted === undefined || 'invalid' in result || result.answer.refused) return result;
    const { data } = result.answer;
    if (!Array.isArray(data.rows)) return result;
    const rows = [{ item: this.planted, stock: '0 piece' }, ...(data.rows as unknown[])];
    return { answer: { ...result.answer, data: { ...data, rows } } };
  }
}

export async function runEval(options: EvalOptions): Promise<EvalResult> {
  const { config, model, only, log = () => undefined } = options;
  // One moment for all: the facts and every answer count to the same minute.
  const now = options.now ?? new Date();
  const lookups = new PlantedLookups();
  const database = createDatabase(config.databaseUrl, (error) => {
    log(`Database pool error: ${error.message}`);
  });
  const app = await createApp(config, { model, lookups, clock: { now: () => now } });
  try {
    await app.init();
    lookups.own = app.get(LookupsService);
    const chat = app.get(ChatService);
    const demo = await findDemoBusiness(database);
    if (demo === undefined) throw new Error('There is no demo shop: run pnpm seed:demo first');
    const { businessId } = demo;
    if (businessDate(demo.createdAt) !== businessDate(now)) {
      throw new Error('The demo shop ends on an earlier day: run pnpm seed:demo --force first');
    }
    const people = await readPeople(database, businessId);
    const facts = await withBusiness(database.db, businessId, (tx) => readFacts(tx, now));
    if (only === undefined && facts.missing.length > 0) {
      const missing = facts.missing.join(' and ');
      throw new Error(
        `The demo shop has no ${missing}: build it after the shop opens (pnpm seed:demo --force)`,
      );
    }
    const cases = evalCases(facts).filter((one) => one.id.includes(only ?? ''));
    const started = new Date();

    let invented = 0;
    const ask = async (one: EvalCase): Promise<AssistantTurn> => {
      const caller = { ...people[one.asker ?? 'owner'], sessionId: crypto.randomUUID() };
      const answerTo = async (question: string, chatId: string | null) => {
        const requestKey = crypto.randomUUID();
        // The demo's hourly limit counts per address: each question comes from its own.
        const send = await chat.ask(caller, { requestKey, chatId, question }, requestKey);
        let turn: AssistantTurn | undefined;
        await send((event) => {
          if (event.type === 'done') turn = event.turn;
        });
        if (turn === undefined) throw new Error('The stream ended without an answer');
        invented += turn.uncheckedNumbers.length;
        return turn;
      };
      const before = one.before === undefined ? null : await answerTo(one.before, null);
      return answerTo(one.question, before?.chatId ?? null);
    };

    const lookUp = async (one: EvalCase): Promise<Marked> => {
      const found: string[] = [];
      const wrong: string[] = [];
      let refused = 0;
      for (const [index, [name, input]] of one.ideal.entries()) {
        const result = await lookups.run(people[one.asker ?? 'owner'], name, input, now);
        if ('invalid' in result) wrong.push(`${name}: ${result.invalid}`);
        else if (result.answer.refused) refused += 1;
        else {
          found.push(JSON.stringify(result.answer.data));
          const expected = one.data?.[index];
          if (!holds(result.answer.data, expected ?? {})) {
            wrong.push(`${name} doesn't return ${JSON.stringify(expected)}`);
          }
        }
      }
      const answer = found.join('\n');
      if (refused > 0 !== (one.outcome === 'refused')) wrong.push(`${String(refused)} refused`);
      // Without a lookup the facts are words only Claude can say.
      if (one.ideal.length > 0) {
        for (const fact of one.says ?? []) {
          if (!says(answer, fact)) wrong.push(`the lookups don't hold ${fact.what}`);
        }
      }
      return { id: one.id, question: one.question, answer, mistakes: wrong };
    };

    const marked: Marked[] = [];
    for (const one of cases) {
      lookups.planted = one.planted;
      try {
        if (model === null) {
          marked.push(await lookUp(one));
        } else {
          const turn = await ask(one);
          const { id, question } = one;
          marked.push({ id, question, answer: turn.answer, mistakes: mistakes(turn, one) });
        }
      } catch (error) {
        // The answers so far are paid for: one that breaks must not lose them.
        const { id, question } = one;
        marked.push({ id, question, answer: '', mistakes: [`it failed: ${describeError(error)}`] });
      }
      const last = marked.at(-1);
      log(`${last?.mistakes.length === 0 ? 'right' : 'WRONG'}  ${one.id}`);
    }

    const [cost] = await withBusiness(database.db, businessId, (tx) =>
      tx
        .select({ sum: sql<string>`coalesce(sum(${assistantCalls.costMicroUsd}), 0)` })
        .from(assistantCalls)
        .innerJoin(businesses, eq(businesses.id, assistantCalls.businessId))
        .where(gte(assistantCalls.createdAt, started)),
    );
    return { marked, invented, costMicroUsd: Number(cost?.sum ?? 0) };
  } finally {
    await app.close();
    await database.close();
  }
}

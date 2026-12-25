import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import {
  and,
  asc,
  assistantCalls,
  assistantQuestions,
  businesses,
  eq,
  gte,
  readAssistantSpend,
  recordEntry,
  reserveAssistantSpend,
  settleAssistantSpend,
  sql,
  withBusiness,
  type Database,
  type SQL,
} from '@business-software/db';
import {
  BUSINESS_CAP_MICRO_USD,
  businessDate,
  CHAT_DAYS,
  MAX_LOOKUPS,
  checkedNumbers,
  uncheckedNumbers,
  type AssistantBlock,
  type AssistantChatView,
  type AssistantEvent,
  type AssistantLookup,
  type AssistantQuestionInput,
  type AssistantStatus,
  type AssistantTool,
  type AssistantTurn,
  type QuestionOutcome,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { RateLimiter } from '../auth/rate-limit.js';
import { DATABASE } from '../database.module.js';
import { describeError } from '../errors.js';
import type { Caller } from '../http/session.js';
import { costOf, highestCost, MAX_OUTPUT_TOKENS, MODEL } from './cost.js';
import { contextLine, INSTRUCTIONS } from './instructions.js';
import { ModelError, type ChatModel, type ModelRequest } from './model.js';
import type { LookupAnswer } from './tools/lookup.js';

/** Injection tokens: Claude (null without a key), and the lookups it may ask for. */
export const CHAT_MODEL = 'CHAT_MODEL';
export const LOOKUPS = 'LOOKUPS';

export interface Lookups {
  definitions(): { name: string; description: string; input_schema: Record<string, unknown> }[];
  run(
    caller: Caller,
    name: string,
    input: unknown,
    now: Date,
  ): Promise<{ answer: LookupAnswer } | { invalid: string }>;
}

export type Emit = (event: AssistantEvent) => void;

/** How much of a chat Claude is sent again, so "and last month?" makes sense. */
const HISTORY = 6;
const DAY_MS = 24 * 60 * 60 * 1000;
/** ADR 0016's note: the demo is open to anyone, so one visitor can't use up its month. */
const DEMO_QUESTIONS_PER_HOUR = 10;
const CHATS_SHOWN = 100;

interface Running {
  input: AssistantQuestionInput;
  turn: Promise<AssistantTurn>;
}

interface Finished {
  answer: string;
  lookups: AssistantLookup[];
  outcome: QuestionOutcome;
  /** Every text the answer could take a number from. */
  sources: string[];
}

/**
 * The assistant (P3.3, P3.5; Module 09; ADRs 0015, 0056). Claude picks the lookups; each runs as
 * the person asking and checks their permissions itself, so nothing Claude is told or tricked into
 * can show more than the app would.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger('Assistant');
  /** Questions being answered, by session. One process serves everyone (ADR 0011). */
  private readonly running = new Map<string, Running>();
  private readonly demoQuestions: RateLimiter;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CHAT_MODEL) private readonly model: ChatModel | null,
    @Inject(LOOKUPS) private readonly lookups: Lookups,
  ) {
    this.demoQuestions = new RateLimiter(DEMO_QUESTIONS_PER_HOUR, 60 * 60 * 1000, clock);
  }

  async status(caller: Caller): Promise<AssistantStatus> {
    const { block, used } = await this.state(caller);
    const { rows } = await withBusiness(this.database.db, caller.businessId, async (tx) => {
      const { demo } = await this.shop(tx);
      return tx.execute<{ id: string; title: string; last: Date }>(sql`
        select ${assistantQuestions.chatId} as id,
               (array_agg(${assistantQuestions.question}
                  order by ${assistantQuestions.createdAt}, ${assistantQuestions.id}))[1] as title,
               max(${assistantQuestions.createdAt}) as last
          from ${assistantQuestions}
         where ${this.own(caller, demo)}
         group by ${assistantQuestions.chatId}
         order by last desc
         limit ${CHATS_SHOWN}`);
    });
    return {
      block,
      usedPercent:
        caller.role === 'owner'
          ? Math.min(100, Math.floor((used / BUSINESS_CAP_MICRO_USD) * 100))
          : null,
      chats: rows.map((row) => ({
        id: row.id,
        title: row.title,
        lastAskedAt: new Date(row.last).toISOString(),
      })),
    };
  }

  async chat(caller: Caller, chatId: string): Promise<AssistantChatView> {
    const turns = await this.turnsOf(caller, chatId);
    if (turns.length === 0) throw new NotFoundException({ code: 'not_found' });
    return { id: chatId, turns };
  }

  /**
   * Checks a question and starts on it. Everything that can refuse it does so here, before the
   * answer's stream begins; what comes back sends the stream. The work goes on if the browser
   * leaves, and the same request key then finds the saved answer.
   */
  async ask(
    caller: Caller,
    input: AssistantQuestionInput,
    ip: string,
  ): Promise<(emit: Emit) => Promise<void>> {
    const running = this.running.get(caller.sessionId);
    if (running !== undefined) {
      if (running.input.requestKey !== input.requestKey) {
        throw new ConflictException({ code: 'busy' });
      }
      sameQuestion(running.input, input);
      return async (emit) => {
        emit({ type: 'done', turn: await running.turn });
      };
    }
    let resolve!: (turn: AssistantTurn) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<AssistantTurn>((onTurn, onError) => {
      resolve = onTurn;
      reject = onError;
    });
    // Whoever waits for it gets the error; with nobody waiting it is not a crash.
    promise.catch(() => undefined);
    this.running.set(caller.sessionId, { input, turn: promise });
    const stop = (error: unknown) => {
      this.running.delete(caller.sessionId);
      reject(error);
    };
    try {
      const saved = await this.savedAnswer(caller, input);
      if (saved !== undefined) {
        this.running.delete(caller.sessionId);
        resolve(saved);
        return (emit) => {
          emit({ type: 'done', turn: saved });
          return Promise.resolve();
        };
      }
      const start = await this.prepare(caller, input, ip);
      return async (emit) => {
        try {
          const turn = await this.answer(caller, input, start, emit);
          this.running.delete(caller.sessionId);
          resolve(turn);
          emit({ type: 'done', turn });
        } catch (error) {
          stop(error);
          throw error;
        }
      };
    } catch (error) {
      stop(error);
      throw error;
    }
  }

  /** The answer this key already got, for a page that lost the connection. */
  private async savedAnswer(
    caller: Caller,
    input: AssistantQuestionInput,
  ): Promise<AssistantTurn | undefined> {
    const [row] = await withBusiness(this.database.db, caller.businessId, (tx) =>
      tx
        .select()
        .from(assistantQuestions)
        .where(
          and(
            eq(assistantQuestions.userId, caller.userId),
            eq(assistantQuestions.requestKey, input.requestKey),
          ),
        ),
    );
    if (row === undefined) return undefined;
    sameQuestion({ question: row.question, chatId: input.chatId && row.chatId }, input);
    return turnOf(row);
  }

  /** Everything that must be true before Claude is asked, the money set aside last. */
  private async prepare(caller: Caller, input: AssistantQuestionInput, ip: string) {
    const now = this.clock.now();
    const month = monthOf(now);
    const { block, demo } = await this.state(caller);
    if (block !== null || this.model === null) {
      throw new ConflictException({ code: block ?? 'not_set_up' });
    }
    const earlier = input.chatId === null ? [] : await this.turnsOf(caller, input.chatId);
    if (input.chatId !== null && earlier.length === 0) {
      throw new NotFoundException({ code: 'not_found' });
    }
    if (demo) {
      const verdict = this.demoQuestions.hit(ip);
      if (!verdict.allowed) {
        const minutes = Math.ceil((verdict.retryAt.getTime() - now.getTime()) / 60_000);
        throw new HttpException(
          { code: 'too_many_questions', retryAfterMinutes: Math.max(1, minutes) },
          429,
        );
      }
    }
    const history = earlier.filter((turn) => turn.answer !== '').slice(-HISTORY);
    const context = contextLine(caller, now);
    const request: ModelRequest = {
      model: MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      // The instructions and lookups are the same for everyone: one cached copy for all shops.
      system: [{ type: 'text', text: INSTRUCTIONS, cache_control: { type: 'ephemeral' } }],
      tools: this.lookups.definitions().map((tool) => ({
        ...tool,
        input_schema: tool.input_schema as Anthropic.Tool.InputSchema,
      })),
      // A second copy up to the newest message: each round of lookups reads the last one's.
      cache_control: { type: 'ephemeral' },
      messages: [
        ...history.flatMap((turn): Anthropic.MessageParam[] => [
          { role: 'user', content: turn.question },
          { role: 'assistant', content: turn.answer },
        ]),
        {
          role: 'user',
          content: [
            { type: 'text', text: context },
            { type: 'text', text: input.question },
          ],
        },
      ],
    };
    const reserved = highestCost(request);
    if (!(await this.reserve(caller, month, reserved))) {
      throw new ConflictException({ code: 'month_used_up' });
    }
    const sources = [
      context,
      input.question,
      ...history.flatMap((turn) => [turn.question, checkedNumbers(turn)]),
    ];
    return { model: this.model, month, request, reserved, sources };
  }

  private async answer(
    caller: Caller,
    input: AssistantQuestionInput,
    start: Awaited<ReturnType<ChatService['prepare']>>,
    emit: Emit,
  ): Promise<AssistantTurn> {
    const finished = await this.converse(caller, input.requestKey, start, emit);
    const refused = finished.lookups.filter((lookup) => lookup.refused);
    return withBusiness(this.database.db, caller.businessId, async (tx) => {
      const [row] = await tx
        .insert(assistantQuestions)
        .values({
          userId: caller.userId,
          sessionId: caller.sessionId,
          chatId: input.chatId ?? crypto.randomUUID(),
          requestKey: input.requestKey,
          question: input.question,
          answer: finished.answer,
          lookups: finished.lookups,
          uncheckedNumbers: uncheckedNumbers(finished.answer, finished.sources),
          outcome: finished.outcome,
          createdAt: this.clock.now(),
        })
        .returning();
      if (row === undefined) throw new Error('The question was not saved');
      if (refused.length > 0) {
        await recordEntry(tx, {
          actorId: caller.userId,
          action: 'assistant.refused',
          entityType: 'assistant_question',
          entityId: row.id,
          branchId: caller.branchId,
          after: { lookups: [...new Set(refused.map((lookup) => lookup.tool))] },
        });
      }
      return turnOf(row);
    });
  }

  /** Asks Claude, runs the lookups it asks for, and again, until it answers. */
  private async converse(
    caller: Caller,
    requestKey: string,
    {
      model,
      month,
      request,
      reserved: first,
      sources,
    }: Awaited<ReturnType<ChatService['prepare']>>,
    emit: Emit,
  ): Promise<Finished> {
    const messages = [...request.messages];
    const lookups: AssistantLookup[] = [];
    let used = 0;
    let denied = false;
    const end = (answer: string, outcome: QuestionOutcome): Finished => ({
      answer,
      lookups,
      outcome,
      sources,
    });
    for (let call = 1; ; call += 1) {
      const body: ModelRequest = {
        ...request,
        messages,
        // It was told there are no lookups left and still asked: now it can only answer.
        ...(denied && { tool_choice: { type: 'none' } }),
      };
      const reserved = call === 1 ? first : highestCost(body);
      if (call > 1 && !(await this.reserve(caller, month, reserved))) return end('', 'limit');

      const shown = { text: false };
      let reply: Anthropic.Message;
      try {
        reply = await model.respond(body, (text) => {
          shown.text = true;
          emit({ type: 'text', text });
        });
      } catch (error) {
        this.logger.error(`Claude didn't answer: ${describeError(error)}`);
        const mayBeBilled = !(error instanceof ModelError) || error.mayBeBilled;
        if (!mayBeBilled) await this.settle(caller, month, reserved, 0);
        if (shown.text) emit({ type: 'restart' });
        return end('', 'failed');
      }
      const cost = costOf(reply.usage);
      await withBusiness(this.database.db, caller.businessId, async (tx) => {
        await settleAssistantSpend(tx, month, reserved, cost.costMicroUsd);
        await tx
          .insert(assistantCalls)
          .values({ userId: caller.userId, requestKey, model: reply.model, ...cost });
      });

      const asked = reply.content.filter((block) => block.type === 'tool_use');
      if (reply.stop_reason === 'tool_use' && asked.length > 0 && !denied) {
        // What it said before looking something up isn't the answer.
        if (shown.text) emit({ type: 'restart' });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const { id, name, input } of asked) {
          if (used === MAX_LOOKUPS) {
            denied = true;
            results.push({
              type: 'tool_result',
              tool_use_id: id,
              is_error: true,
              content: NO_MORE,
            });
            continue;
          }
          used += 1;
          const result = await this.lookUp(caller, name, input, lookups, emit);
          // What it asked for wrongly may be made up.
          if (result.is_error !== true) sources.push(JSON.stringify(input), result.content);
          results.push({ type: 'tool_result', tool_use_id: id, ...result });
        }
        messages.push(
          { role: 'assistant', content: reply.content },
          { role: 'user', content: results },
        );
        continue;
      }

      const text = reply.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
        .trim();
      if (reply.stop_reason === 'refusal') {
        if (shown.text) emit({ type: 'restart' });
        return end('', 'refused');
      }
      if (denied || reply.stop_reason === 'max_tokens') return end(text, 'limit');
      if (text === '') return end('', 'failed');
      const nothingAllowed = lookups.length > 0 && lookups.every((lookup) => lookup.refused);
      return end(text, nothingAllowed ? 'refused' : 'answered');
    }
  }

  /** One lookup, as Claude gets its answer. A broken one is said to be broken, never made up. */
  private async lookUp(
    caller: Caller,
    name: string,
    input: unknown,
    lookups: AssistantLookup[],
    emit: Emit,
  ): Promise<{ content: string; is_error?: true }> {
    const known = this.lookups.definitions().some((tool) => tool.name === name);
    const tool = name as AssistantTool;
    if (known) emit({ type: 'lookup', tool });
    try {
      const result = await this.lookups.run(caller, name, input, this.clock.now());
      if ('invalid' in result) return { content: result.invalid, is_error: true };
      const { answer } = result;
      lookups.push({ tool, scope: answer.refused ? {} : answer.scope, refused: answer.refused });
      return { content: JSON.stringify(answer.refused ? { refused: true } : answer.data) };
    } catch (error) {
      this.logger.error(`The lookup ${name} failed: ${describeError(error)}`);
      return { content: 'This lookup is not working right now.', is_error: true };
    }
  }

  private reserve(caller: Caller, month: string, amount: number): Promise<boolean> {
    return withBusiness(this.database.db, caller.businessId, (tx) =>
      reserveAssistantSpend(tx, month, amount),
    );
  }

  private settle(caller: Caller, month: string, reserved: number, cost: number): Promise<void> {
    return withBusiness(this.database.db, caller.businessId, (tx) =>
      settleAssistantSpend(tx, month, reserved, cost),
    );
  }

  private async shop(tx: Parameters<Parameters<typeof withBusiness>[2]>[0]) {
    const [shop] = await tx
      .select({ enabled: businesses.assistantEnabled, demo: businesses.demo })
      .from(businesses);
    if (shop === undefined) throw new Error('The business is missing');
    return shop;
  }

  /** Whether a question can be asked now, and what this month has used. */
  private async state(
    caller: Caller,
  ): Promise<{ block: AssistantBlock | null; used: number; demo: boolean }> {
    return withBusiness(this.database.db, caller.businessId, async (tx) => {
      const { enabled, demo } = await this.shop(tx);
      const { used, left } = await readAssistantSpend(tx, monthOf(this.clock.now()));
      const block =
        this.model === null
          ? 'not_set_up'
          : !enabled
            ? 'off'
            : left < this.smallestQuestion()
              ? 'month_used_up'
              : null;
      return { block, used, demo };
    });
  }

  /** With less than this left no question fits, so the page can say so before one is typed. */
  private smallestQuestion(): number {
    return highestCost([INSTRUCTIONS, this.lookups.definitions()]);
  }

  /** `09` #18: one's own questions of the last 90 days; in the demo, this visitor's alone. */
  private own(caller: Caller, demo: boolean): SQL | undefined {
    return and(
      eq(assistantQuestions.userId, caller.userId),
      demo ? eq(assistantQuestions.sessionId, caller.sessionId) : undefined,
      gte(assistantQuestions.createdAt, new Date(this.clock.now().getTime() - CHAT_DAYS * DAY_MS)),
    );
  }

  private turnsOf(caller: Caller, chatId: string): Promise<AssistantTurn[]> {
    return withBusiness(this.database.db, caller.businessId, async (tx) => {
      const { demo } = await this.shop(tx);
      const rows = await tx
        .select()
        .from(assistantQuestions)
        .where(and(eq(assistantQuestions.chatId, chatId), this.own(caller, demo)))
        .orderBy(asc(assistantQuestions.createdAt), asc(assistantQuestions.id));
      return rows.map(turnOf);
    });
  }
}

const NO_MORE =
  'No lookups are left for this question. Answer with what you have, and say what is missing.';

const monthOf = (now: Date) => `${businessDate(now).slice(0, 7)}-01`;

/** A key names one question for good: the same key with another question is a mistake. */
function sameQuestion(
  saved: Pick<AssistantQuestionInput, 'question' | 'chatId'>,
  asked: AssistantQuestionInput,
): void {
  if (saved.question !== asked.question || saved.chatId !== asked.chatId) {
    throw new UnprocessableEntityException({ code: 'key_reused' });
  }
}

function turnOf(row: typeof assistantQuestions.$inferSelect): AssistantTurn {
  return {
    id: row.id,
    chatId: row.chatId,
    question: row.question,
    answer: row.answer,
    lookups: row.lookups as AssistantLookup[],
    uncheckedNumbers: row.uncheckedNumbers,
    outcome: row.outcome as QuestionOutcome,
    createdAt: row.createdAt.toISOString(),
  };
}

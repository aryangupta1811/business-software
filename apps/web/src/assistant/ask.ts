// Asking a question and following its answer as it is written (P3 design sections 1 and 6).
import type {
  AssistantBlock,
  AssistantChatView,
  AssistantEvent,
  AssistantQuestionInput,
  AssistantStatus,
  AssistantTool,
  AssistantTurn,
} from '@business-software/shared';
import { notifyManager, skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ApiError, apiLines } from '../api/client';
import { chatKey, STATUS_KEY } from './api';

/** Why a question has no answer; `code` is the API's, or `network` when the answer was cut off. */
export interface AskProblem {
  code: string;
  /** With `too_many_questions`. */
  minutes: number;
}

/** The question that is being answered, or that couldn't be. */
export interface Asking extends AssistantQuestionInput {
  /** The answer so far. */
  text: string;
  /** The lookup that is running. */
  tool: AssistantTool | null;
  /** The connection broke and the same question is being sent again. */
  reconnecting: boolean;
  problem: AskProblem | null;
}

interface Live {
  asking: Asking | null;
  /** The chat that the last question of an empty page became. */
  startedChat: string | null;
}

/**
 * Kept in the query cache, not in the page: an answer goes on while the person looks something up
 * on another page, and a logout, which empties the cache, takes it away with everything else.
 */
const LIVE_KEY = ['assistant-live'] as const;
const NOTHING: Live = { asking: null, startedChat: null };

/** Time for a dropped connection to come back. */
const RETRY_AFTER_MS = 1_000;
const BLOCKS: readonly string[] = ['off', 'not_set_up', 'month_used_up'] satisfies AssistantBlock[];

type Update = (change: (asking: Asking) => Partial<Asking>) => void;

export const isWorking = (asking: Asking | null): boolean =>
  asking !== null && asking.problem === null;

export function useAsk() {
  const client = useQueryClient();
  const router = useRouter();
  const live = useQuery<Live>({ queryKey: LIVE_KEY, queryFn: skipToken }).data ?? NOTHING;

  const read = () => client.getQueryData<Live>(LIVE_KEY) ?? NOTHING;
  const write = (change: Partial<Live>) => {
    client.setQueryData<Live>(LIVE_KEY, { ...read(), ...change });
  };

  /** Asks, unless an answer is still coming. The same request key gets the same answer. */
  async function ask(input: AssistantQuestionInput): Promise<void> {
    if (isWorking(read().asking)) return;
    const { requestKey, chatId, question } = input;
    write({
      asking: { ...input, text: '', tool: null, reconnecting: false, problem: null },
    });
    // False once the login has changed: what comes after belongs to nobody on this screen.
    const mine = () => read().asking?.requestKey === requestKey;
    const update: Update = (change) => {
      const { asking } = read();
      if (asking !== null) write({ asking: { ...asking, ...change(asking) } });
    };

    for (let retried = false; ; retried = true) {
      try {
        const turn = await follow({ requestKey, chatId, question }, mine, update);
        if (turn !== null) await finish(turn, chatId === null, mine);
        return;
      } catch (error) {
        if (!mine()) return;
        const code = error instanceof ApiError ? error.code : 'failed';
        if (code === 'network' && !retried) {
          update(() => ({ text: '', tool: null, reconnecting: true }));
          await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
          if (!mine()) return;
          continue;
        }
        refuse(code, error instanceof ApiError ? Number(error.detail.retryAfterMinutes) : NaN);
        return;
      }
    }
  }

  /** The answer is saved: it joins its chat, and a new chat gets its address. */
  async function finish(turn: AssistantTurn, isNew: boolean, mine: () => boolean) {
    const join = () => {
      client.setQueryData<AssistantChatView>(chatKey(turn.chatId), (view) =>
        view === undefined && !isNew
          ? undefined
          : {
              id: turn.chatId,
              turns: [...(view?.turns ?? []).filter((one) => one.id !== turn.id), turn],
            },
      );
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    };
    if (!isNew) {
      // Together, so the question never shows twice or not at all.
      notifyManager.batch(() => {
        join();
        write({ asking: null });
      });
      return;
    }
    join();
    write({ startedChat: turn.chatId });
    const { pathname, search } = router.state.location;
    if (pathname === '/assistant' && search.chat === undefined) {
      await router.navigate({
        to: '/assistant',
        search: { chat: turn.chatId },
        replace: true,
        resetScroll: false,
      });
    }
    if (mine()) write({ asking: null });
  }

  function refuse(code: string, minutes: number) {
    void client.invalidateQueries({ queryKey: STATUS_KEY });
    if (BLOCKS.includes(code)) {
      // The page itself says why, and nothing was asked.
      client.setQueryData<AssistantStatus>(
        STATUS_KEY,
        (status) => status && { ...status, block: code as AssistantBlock },
      );
      write({ asking: null });
      return;
    }
    const { asking } = read();
    if (asking === null) return;
    write({
      asking: {
        ...asking,
        text: '',
        tool: null,
        reconnecting: false,
        problem: { code, minutes: Number.isFinite(minutes) ? Math.max(1, minutes) : 1 },
      },
    });
  }

  /** Forgets a question that couldn't be answered; one that is being answered goes on. */
  function dismiss() {
    if (!isWorking(read().asking)) write({ asking: null });
  }

  return { asking: live.asking, startedChat: live.startedChat, ask, dismiss };
}

/** Reads one stream to its end. Null when the login changed on the way. */
async function follow(
  input: AssistantQuestionInput,
  mine: () => boolean,
  update: Update,
): Promise<AssistantTurn | null> {
  for await (const event of apiLines<AssistantEvent>('/api/assistant/questions', input)) {
    if (!mine()) return null;
    switch (event.type) {
      case 'lookup':
        update(() => ({ tool: event.tool, reconnecting: false }));
        break;
      case 'text':
        update(({ text }) => ({
          text: text + event.text,
          tool: null,
          reconnecting: false,
        }));
        break;
      case 'restart':
        update(() => ({ text: '' }));
        break;
      case 'done':
        return event.turn;
    }
  }
  // Every accepted stream ends with `done`, so this one was cut off.
  throw new ApiError(0, 'network');
}

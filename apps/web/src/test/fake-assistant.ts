import type {
  AssistantChatView,
  AssistantEvent,
  AssistantStatus,
  AssistantTurn,
} from '@business-software/shared';

export const CHAT_ID = '10000000-0000-4000-8000-0000000000c1';

export const READY: AssistantStatus = { block: null, usedPercent: 12, chats: [] };

let serial = 0;

/** A made-up answered question; `change` says what is special about it. */
export function turnOf(change: Partial<AssistantTurn> = {}): AssistantTurn {
  serial += 1;
  return {
    id: `20000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    chatId: CHAT_ID,
    question: 'Which item sold the most?',
    answer: 'Rice sold the most.',
    lookups: [],
    uncheckedNumbers: [],
    outcome: 'answered',
    createdAt: '2026-12-25T06:30:00.000Z',
    ...change,
  };
}

export const chatOf = (...turns: AssistantTurn[]): AssistantChatView => ({ id: CHAT_ID, turns });

/** An answer the test writes piece by piece, as the server streams it. */
export function answerStream() {
  let to: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      to = controller;
    },
  });
  const encoder = new TextEncoder();
  return {
    stream,
    send: (...events: AssistantEvent[]) => {
      for (const event of events) to?.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    },
    bytes: (piece: Uint8Array) => to?.enqueue(piece),
    end: () => to?.close(),
    /** The connection drops half-way. */
    drop: () => to?.error(new TypeError('network error')),
  };
}

/** A whole stream at once. */
export function streamOf(...events: AssistantEvent[]): ReadableStream<Uint8Array> {
  const { stream, send, end } = answerStream();
  send(...events);
  end();
  return stream;
}

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { answerStream } from '../test/fake-assistant';
import { fakeApi, OWNER_SESSION, type FakeAnswer } from '../test/fake-api';
import { apiLines, setCsrfToken } from './client';

const PATH = '/api/assistant/questions';

beforeEach(() => {
  setCsrfToken('made-up-csrf-token');
});
afterEach(() => {
  setCsrfToken(null);
  vi.useRealTimers();
});

const answering = (answer: FakeAnswer) => fakeApi(OWNER_SESSION, { [`POST ${PATH}`]: answer });

async function read(): Promise<unknown[]> {
  const lines: unknown[] = [];
  for await (const line of apiLines(PATH, { question: 'x' })) lines.push(line);
  return lines;
}

test('sends JSON with the CSRF token and hands over each line as it arrives', async () => {
  const answer = answerStream();
  const api = answering({ stream: answer.stream });
  const lines = apiLines(PATH, { question: 'x' });
  const first = lines.next();
  answer.send({ type: 'text', text: 'Rice' });
  // Read before the answer is finished.
  expect(await first).toEqual({ done: false, value: { type: 'text', text: 'Rice' } });
  answer.send({ type: 'restart' });
  answer.end();
  expect((await lines.next()).value).toEqual({ type: 'restart' });
  expect((await lines.next()).done).toBe(true);
  expect(api.fetchMock.mock.calls.map(([url]) => url)).toEqual([PATH]);
  expect(api.sent('POST', PATH)).toEqual([
    {
      body: { question: 'x' },
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'made-up-csrf-token' },
    },
  ]);
});

test('puts together lines and Hindi letters that were cut anywhere', async () => {
  const events = [
    { type: 'text', text: 'चावल सबसे ज़्यादा बिका: ₹1,200' },
    { type: 'text', text: 'दाल\nभी' },
  ];
  const bytes = new TextEncoder().encode(events.map((event) => JSON.stringify(event)).join('\n'));
  // One byte at a time: every line and every three-byte letter is split. No newline at the end.
  const answer = answerStream();
  for (const byte of bytes) answer.bytes(Uint8Array.of(byte));
  answer.end();
  answering({ stream: answer.stream });
  expect(await read()).toEqual(events);
});

test('several lines in one piece, and blank ones between them', async () => {
  const answer = answerStream();
  answer.bytes(new TextEncoder().encode('{"a":1}\n\n{"a":2}\r\n{"a":3}\n'));
  answer.end();
  answering({ stream: answer.stream });
  expect(await read()).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
});

test('a connection that drops, and a line cut short, are network errors', async () => {
  const dropped = answerStream();
  answering({ stream: dropped.stream });
  const reading = read();
  dropped.drop();
  await expect(reading).rejects.toMatchObject({ status: 0, code: 'network' });

  const cut = answerStream();
  cut.bytes(new TextEncoder().encode('{"type":"te'));
  cut.end();
  answering({ stream: cut.stream });
  await expect(read()).rejects.toMatchObject({ status: 0, code: 'network' });
});

test('a refusal before the stream keeps its code and details', async () => {
  answering({ status: 429, body: { code: 'too_many_questions', retryAfterMinutes: 7 } });
  await expect(read()).rejects.toMatchObject({
    status: 429,
    code: 'too_many_questions',
    detail: { retryAfterMinutes: 7 },
  });
});

test('an answer may take minutes, but a minute without a word is a lost connection', async () => {
  vi.useFakeTimers();
  const answer = answerStream();
  // As a browser does it: the signal breaks the reading too.
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    init.signal?.addEventListener('abort', answer.drop);
    return Promise.resolve(new Response(answer.stream));
  });
  const lines = apiLines(PATH, {});
  for (const text of ['a', 'b', 'c']) {
    const next = lines.next();
    await vi.advanceTimersByTimeAsync(50_000);
    answer.send({ type: 'text', text });
    expect((await next).value).toEqual({ type: 'text', text });
  }
  const silence = expect(lines.next()).rejects.toMatchObject({ code: 'network' });
  await vi.advanceTimersByTimeAsync(60_000);
  await silence;
});

test('whoever stops reading lets the connection go', async () => {
  const cancelled = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start: (to) => {
      to.enqueue(new TextEncoder().encode('{"a":1}\n'));
    },
    cancel: cancelled,
  });
  answering({ stream });
  for await (const line of apiLines(PATH, {})) {
    expect(line).toEqual({ a: 1 });
    break;
  }
  expect(cancelled).toHaveBeenCalledOnce();
});

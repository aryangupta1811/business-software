// The real SDK against a small local server that answers as Anthropic's API does (P3.3): that the
// request is one the API takes, that the words stream, and which failures cost nothing.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { describeError } from '../errors.js';
import { costOf, highestCost, MODEL } from './cost.js';
import { ClaudeModel, ModelError, modelFromEnvironment, type ModelRequest } from './model.js';

const KEY = 'sk-ant-made-up-for-this-test';
const REQUEST: ModelRequest = {
  model: MODEL,
  max_tokens: 100,
  messages: [{ role: 'user', content: 'Top item?' }],
};

const event = (type: string, data: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const START = event('message_start', {
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 40,
      output_tokens: 1,
    },
  },
});
const text = (words: string[]) =>
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
  words
    .map((word) =>
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } }),
    )
    .join('') +
  event('content_block_stop', { index: 0 });
const END =
  event('message_delta', {
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 7 },
  }) + event('message_stop', {});

describe('ClaudeModel', () => {
  let server: Server | undefined;
  let seen: { url: string | undefined; headers: IncomingHttpHeaders; body: unknown }[] = [];

  /** `stream` of null refuses with an error; `cut` drops the connection after the stream. */
  async function serve(stream: string | null, cut = false): Promise<ClaudeModel> {
    seen = [];
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as unknown;
        seen.push({ url: request.url, headers: request.headers, body });
        if (stream === null) {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              type: 'error',
              error: { type: 'invalid_request_error', message: 'No' },
            }),
          );
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(stream, () => {
          if (cut) response.destroy();
          else response.end();
        });
      });
    });
    return listening();
  }

  async function listening(timeoutMs?: number): Promise<ClaudeModel> {
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server?.address() as AddressInfo;
    return new ClaudeModel(KEY, `http://127.0.0.1:${String(port)}`, timeoutMs);
  }

  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it('streams the words and returns the whole message with its cost', async () => {
    const model = await serve(START + text(['Soap ', 'साबुन']) + END);
    const words: string[] = [];
    const message = await model.respond(REQUEST, (word) => words.push(word));
    expect(words).toEqual(['Soap ', 'साबुन']);
    expect(message.stop_reason).toBe('end_turn');
    // 10 × 2 + 40 × 0.1 + 7 × 10.
    expect(costOf(message.usage)).toMatchObject({ outputTokens: 7, costMicroUsd: 94 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: '/v1/messages', body: { ...REQUEST, stream: true } });
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('knows a request that was refused, which costs nothing, from one that broke', async () => {
    const refused = await serve(null).then((model) =>
      model.respond(REQUEST, () => undefined).catch((error: unknown) => error),
    );
    expect(refused).toBeInstanceOf(ModelError);
    expect(refused).toMatchObject({ mayBeBilled: false });
    server?.close();
    const broken = await serve(START + text(['So']), true).then((model) =>
      model.respond(REQUEST, () => undefined).catch((error: unknown) => error),
    );
    expect(broken).toMatchObject({ mayBeBilled: true });
    // Neither says the key.
    for (const error of [refused, broken]) expect(describeError(error)).not.toContain(KEY);
  });

  it('asks once: a second try after a timeout could be billed without being counted', async () => {
    seen = [];
    server = createServer((request, response) => {
      seen.push({ url: request.url, headers: request.headers, body: null });
      response.writeHead(529, { 'retry-after': '0' }).end();
    });
    const failed = await listening().then((model) =>
      model.respond(REQUEST, () => undefined).catch((error: unknown) => error),
    );
    expect(failed).toMatchObject({ mayBeBilled: false });
    expect(seen).toHaveLength(1);
  });

  it('gives up on an answer that stops coming, which may be billed', async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(START);
      // Still talking, never finishing: only a limit on the whole answer ends this.
      const ping = setInterval(() => response.write(event('ping', {})), 20);
      response.on('close', () => {
        clearInterval(ping);
      });
    });
    const failed = await listening(200).then((model) =>
      model.respond(REQUEST, () => undefined).catch((error: unknown) => error),
    );
    expect(failed).toBeInstanceOf(ModelError);
    expect(failed).toMatchObject({ mayBeBilled: true });
  });

  it('knows a request that never left this server, which costs nothing', async () => {
    server = createServer();
    const model = await listening();
    await new Promise((resolve) => server?.close(resolve));
    const failed = await model.respond(REQUEST, () => undefined).catch((error: unknown) => error);
    expect(failed).toMatchObject({ mayBeBilled: false });
  });

  it('needs a key', () => {
    expect(modelFromEnvironment({})).toBeNull();
    expect(modelFromEnvironment({ ANTHROPIC_API_KEY: ' ' })).toBeNull();
    expect(modelFromEnvironment({ ANTHROPIC_API_KEY: KEY })).toBeInstanceOf(ClaudeModel);
  });
});

describe('highestCost', () => {
  it('is never below what a call can cost', () => {
    // Hindi has the most tokens for its length; still no more tokens than bytes.
    const request = { ...REQUEST, messages: [{ role: 'user', content: 'क'.repeat(1000) }] };
    expect(highestCost(request)).toBeGreaterThan(3000 * 2.5 + 4000 * 10);
  });
});

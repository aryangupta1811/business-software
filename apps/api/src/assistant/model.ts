// The one place that talks to Anthropic (ADR 0015). Tests pass a stand-in instead.
import Anthropic from '@anthropic-ai/sdk';

export type ModelRequest = Anthropic.MessageStreamParams;

export interface ChatModel {
  /** One call. `onText` gets the answer's words as they come. */
  respond(request: ModelRequest, onText: (text: string) => void): Promise<Anthropic.Message>;
}

/** The call didn't work. */
export class ModelError extends Error {
  constructor(
    cause: unknown,
    /** False only when Anthropic refused the request before it began, which costs nothing. */
    readonly mayBeBilled: boolean,
  ) {
    super(cause instanceof Error ? cause.message : 'unknown', { cause });
    this.name = 'ModelError';
  }
}

/** Longer than any normal answer; a person at a counter won't wait more. */
const TIMEOUT_MS = 60_000;

export class ClaudeModel implements ChatModel {
  private readonly client: Anthropic;

  constructor(apiKey: string, baseURL?: string) {
    this.client = new Anthropic({
      apiKey,
      // Only the key we were given, not another sign-in the SDK finds on this computer.
      authToken: null,
      ...(baseURL !== undefined && { baseURL }),
      timeout: TIMEOUT_MS,
      // Its log lines would hold what people ask about their shop.
      logLevel: 'off',
    });
  }

  async respond(request: ModelRequest, onText: (text: string) => void): Promise<Anthropic.Message> {
    try {
      const stream = this.client.messages.stream(request);
      stream.on('text', onText);
      return await stream.finalMessage();
    } catch (error) {
      const refused = error instanceof Anthropic.APIError && typeof error.status === 'number';
      throw new ModelError(error, !refused);
    }
  }
}

/** Without a key the assistant says it isn't set up on this server. */
export function modelFromEnvironment(env: NodeJS.ProcessEnv): ChatModel | null {
  const key = env.ANTHROPIC_API_KEY?.trim();
  return key === undefined || key === '' ? null : new ClaudeModel(key, env.ANTHROPIC_BASE_URL);
}

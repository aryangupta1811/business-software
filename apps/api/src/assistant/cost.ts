// What a call to Claude costs (P3.5; `09` #19), in millionths of a US dollar: $1 for a million
// tokens is exactly 1 for each token.
import type Anthropic from '@anthropic-ai/sdk';

/** The owner's choice (ADR 0015, D3). A change of model changes the prices below too. */
export const MODEL = 'claude-sonnet-5-5';

/** Anthropic's prices for MODEL, checked on 2026-12-25. Cached text is kept for five minutes. */
const PRICE = { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 };

/** The longest answer, thinking included. */
export const MAX_OUTPUT_TOKENS = 4_000;

export interface CallCost {
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

export function costOf(usage: Anthropic.Usage): CallCost {
  const tokens = {
    inputTokens: usage.input_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    outputTokens: usage.output_tokens,
  };
  return {
    ...tokens,
    costMicroUsd: Math.ceil(
      tokens.inputTokens * PRICE.input +
        tokens.cacheWriteTokens * PRICE.cacheWrite +
        tokens.cacheReadTokens * PRICE.cacheRead +
        tokens.outputTokens * PRICE.output,
    ),
  };
}

/** What Anthropic adds to a request that has tools, with room to spare. */
const HIDDEN_TOKENS = 2_000;

/**
 * The most a request could cost. A token is at least one byte, so the bytes are a ceiling: about
 * four times too high for English, but it can't be too low. The rest is given back afterwards.
 */
export function highestCost(request: unknown): number {
  const bytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
  return Math.ceil((bytes + HIDDEN_TOKENS) * PRICE.cacheWrite + MAX_OUTPUT_TOKENS * PRICE.output);
}

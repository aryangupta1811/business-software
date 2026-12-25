// What a lookup is (design section 2): one read-only question the assistant can ask about the
// shop, answered as the person who is asking.
import type { AssistantTool, LookupScope } from '@business-software/shared';
import type { z } from 'zod';
import type { Caller } from '../../http/session.js';

/** Plain JSON for the model: amounts and quantities already written out, no ids, no phones. */
export type LookupData = Record<string, unknown>;

export type LookupAnswer =
  | { refused: false; scope: LookupScope; data: LookupData }
  /** The person may not see this. Never says why (`09` #10). */
  | { refused: true };

export interface Lookup<Input = unknown> {
  name: AssistantTool;
  /** For the model: what it answers, and when to use it instead of another. */
  description: string;
  /** Checked before `run`; its JSON Schema is what the model gets. */
  input: z.ZodType<Input>;
  run(caller: Caller, input: Input, now: Date): Promise<LookupAnswer>;
}

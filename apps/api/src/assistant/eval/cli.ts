// `pnpm eval:assistant [--ask] [--only TEXT] [--report FILE]` (P3.4; docs/devops/assistant-eval.md).
// Without `--ask` it is free and never talks to Claude. With it, about 50 questions are paid for.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConsoleLogger } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { assertSeedAllowed } from '../../demo/reset.js';
import { runProcess } from '../../run.js';
import { modelFromEnvironment } from '../model.js';
import { runEval, type Marked } from './run.js';

/** `09` #22: at least this part exactly right, and no invented number. */
const PASS_SHARE = 0.9;
const logger = new ConsoleLogger('AssistantEval');

const section = (one: Marked) =>
  [
    `## ${one.mistakes.length === 0 ? 'Right' : 'WRONG'}: ${one.id}`,
    `**Question:** ${one.question}`,
    one.answer,
    ...one.mistakes.map((mistake) => `- ${mistake}`),
  ].join('\n\n');

await runProcess(
  'AssistantEval',
  async () => {
    // Strict: a misspelt option must not turn 3 paid questions into 50.
    const {
      ask: asking,
      only,
      report,
    } = parseArgs({
      options: {
        ask: { type: 'boolean', default: false },
        only: { type: 'string' },
        report: { type: 'string' },
      },
    }).values;
    // The demo shop on this computer, or a server marked as the demo: never a real shop's data.
    assertSeedAllowed(process.env);
    const model = asking ? modelFromEnvironment(process.env) : null;
    if (asking && model === null) throw new Error('--ask needs ANTHROPIC_API_KEY in .env');
    // pnpm runs this in apps/api; the path is meant from where the command was typed.
    const file =
      report === undefined
        ? undefined
        : path.resolve(process.env.INIT_CWD ?? process.cwd(), report);
    // A folder that isn't there shows now, not after paying.
    if (file !== undefined) await writeFile(file, '');

    const { marked, invented, costMicroUsd } = await runEval({
      config: loadConfig(process.env),
      model,
      ...(only !== undefined && { only }),
      log: (line) => {
        logger.log(line);
      },
    });
    const right = marked.filter((one) => one.mistakes.length === 0).length;
    for (const one of marked) {
      if (one.mistakes.length > 0) logger.warn(`${one.id}: ${one.mistakes.join('; ')}`);
    }
    const summary =
      `${String(right)} of ${String(marked.length)} right, ${String(invented)} invented numbers, ` +
      `$${(costMicroUsd / 1_000_000).toFixed(3)}`;
    logger.log(summary);
    if (file !== undefined) {
      await writeFile(file, `# ${summary}\n\n${marked.map(section).join('\n\n')}\n`);
    }
    if (marked.length === 0) throw new Error('No case has that text in its id');
    const needed = asking ? PASS_SHARE : 1;
    if (right < marked.length * needed || invented > 0) throw new Error('The eval did not pass');
  },
  logger,
);

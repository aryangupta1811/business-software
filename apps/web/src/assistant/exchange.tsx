// One question with its answer: a saved one, and the one that is being answered now.
import type { AssistantLookup, AssistantTurn } from '@business-software/shared';
import type { TFunction } from 'i18next';
import { ChevronRight, RotateCcw, TriangleAlert } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { useDateWords } from '../lib/dates';
import { closeBold } from './answer-blocks';
import { AnswerText } from './answer-text';
import type { Asking, AskProblem } from './ask';
import { lookupNames, scopeTexts } from './scope';

/** The question heads the card and the answer reads under it, like an entry in a register. */
function Exchange({ question, children }: { question: string; children: ReactNode }) {
  const id = useId();
  return (
    <Card role="article" aria-labelledby={id} className="flex flex-col gap-4 px-6 py-5">
      <h2 id={id} className="text-section font-semibold whitespace-pre-line wrap-anywhere">
        {question}
      </h2>
      {children}
    </Card>
  );
}

export function SavedExchange({
  turn,
  onAskAgain,
}: {
  turn: AssistantTurn;
  /** Left out when no question can be asked now. */
  onAskAgain?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const { answer, outcome, lookups, uncheckedNumbers } = turn;
  return (
    <Exchange question={turn.question}>
      {answer.trim() !== '' && <AnswerText text={answer} />}
      {outcome !== 'answered' && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-muted">{t(`assistant.outcome.${outcome}`)}</p>
          {outcome === 'failed' && onAskAgain !== undefined && (
            <Button variant="secondary" size="sm" onClick={onAskAgain}>
              <RotateCcw aria-hidden="true" />
              {t('assistant.askAgain')}
            </Button>
          )}
        </div>
      )}
      {uncheckedNumbers.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg bg-warning-soft px-4 py-3">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="font-medium text-warning tabular-nums wrap-anywhere">
              {t('assistant.check.numbers', { numbers: uncheckedNumbers.join(' · ') })}
            </p>
            <p className="text-label">{t('assistant.check.why')}</p>
          </div>
        </div>
      )}
      {lookups.length > 0 && <Sources lookups={lookups} />}
    </Exchange>
  );
}

/** What the answer was read from (`09` #12), folded. */
function Sources({ lookups }: { lookups: AssistantLookup[] }) {
  const { t } = useTranslation();
  const words = useDateWords();
  return (
    <details className="group border-t border-border pt-3 text-label">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-90 motion-safe:transition-transform"
        />
        {t('assistant.sources', { names: lookupNames(t, lookups) })}
      </summary>
      <ul className="mt-2 flex flex-col gap-1.5 pl-5.5">
        {lookups.map((lookup, index) => (
          <li key={index} className="grid grid-cols-[7rem_1fr] gap-x-4">
            <span className="font-medium">{t(`assistant.tools.${lookup.tool}.name`)}</span>
            <span className="min-w-0 text-muted wrap-anywhere">
              {lookup.refused
                ? t('assistant.notAvailable')
                : scopeTexts(t, words, lookup.scope).join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Codes with words of their own; any other failure is "couldn't get an answer". */
const PROBLEMS = ['network', 'busy', 'not_found'] as const;

export function PendingExchange({
  asking,
  onTryAgain,
  onNewChat,
}: {
  asking: Asking;
  onTryAgain: () => void;
  onNewChat: () => void;
}) {
  const { t } = useTranslation();
  const { text, tool, problem } = asking;
  const progress = asking.reconnecting
    ? t('assistant.working.reconnecting')
    : tool !== null
      ? t(`assistant.tools.${tool}.looking`)
      : t('assistant.working.thinking');
  return (
    <Exchange question={asking.question}>
      {problem === null ? (
        <>
          {/* Read out once, when it is finished and saved, not a few letters at a time. */}
          {text !== '' && (
            <div aria-live="off" aria-busy="true">
              <AnswerText text={closeBold(text)} />
            </div>
          )}
          {(text === '' || tool !== null) && (
            <p className="flex items-center gap-2.5 text-muted">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full bg-accent motion-safe:animate-pulse"
              />
              {progress}
            </p>
          )}
        </>
      ) : (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-danger">{problemText(t, problem)}</p>
          {problem.code === 'not_found' ? (
            <Button variant="secondary" size="sm" onClick={onNewChat}>
              {t('assistant.chats.new')}
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={onTryAgain}>
              <RotateCcw aria-hidden="true" />
              {t('assistant.tryAgain')}
            </Button>
          )}
        </div>
      )}
    </Exchange>
  );
}

function problemText(t: TFunction, { code, minutes }: AskProblem): string {
  if (code === 'forbidden') return t('errors.forbidden');
  if (code === 'too_many_questions') {
    return t('assistant.problems.too_many_questions', { count: minutes });
  }
  const known = PROBLEMS.find((one) => one === code);
  return t(`assistant.problems.${known ?? 'failed'}`);
}

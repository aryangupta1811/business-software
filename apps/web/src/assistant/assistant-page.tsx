import {
  addMonth,
  businessDate,
  CAP_WARNING_PERCENT,
  CHAT_DAYS,
  type ActiveSession,
  type AssistantBlock,
  type AssistantChat,
  type AssistantTurn,
} from '@business-software/shared';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Kbd, KbdGroup } from '../components/ui/kbd';
import { useDateWords } from '../lib/dates';
import { keyLabels } from '../shortcuts/keys';
import { useShortcut } from '../shortcuts/use-shortcut';
import { LoadGate } from '../staff/load-gate';
import { useAssistantChat, useAssistantStatus } from './api';
import { isWorking, useAsk, type Asking } from './ask';
import { examplesFor } from './examples';
import { PendingExchange, SavedExchange } from './exchange';
import { QuestionBox } from './question-box';

const NEW_CHAT_KEYS = 'Alt+N';

/**
 * The assistant (P3 design section 6; Module 09): this person's past chats at the side, the open
 * one in the middle, and the question box, which stays in view at the bottom.
 */
export function AssistantPage({
  session,
  chat,
}: {
  session: ActiveSession;
  /** The open chat; undefined for a new one. */
  chat: string | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const status = useAssistantStatus();
  const { asking, startedChat, ask, dismiss } = useAsk();
  const box = useRef<HTMLTextAreaElement>(null);

  const newChat = () => {
    dismiss();
    void navigate({ to: '/assistant', search: {} });
    box.current?.focus();
  };
  useShortcut({
    keys: NEW_CHAT_KEYS,
    description: 'assistant.shortcuts.new',
    group: 'general',
    action: newChat,
  });

  // A failed refresh keeps what is already on the screen.
  const view = status.data;
  if (view === undefined) return <LoadGate queries={[status]}>{() => null}</LoadGate>;

  const onAsk = (question: string) => {
    void ask({ requestKey: crypto.randomUUID(), chatId: chat ?? null, question });
    box.current?.focus();
  };
  return (
    // As tall as the space under the top bar, so the box sits at the bottom of an empty chat too.
    <div className="-mb-6 grid min-h-[calc(100dvh-5.125rem)] grid-cols-[13rem_minmax(0,1fr)] gap-8 xl:grid-cols-[15rem_minmax(0,1fr)]">
      <ChatList chats={view.chats} onNew={newChat} />
      <div className="flex max-w-3xl min-w-0 flex-col gap-5">
        {/* The key keeps the live region while a new chat gets its address, so its first answer
            is read out; opening another chat makes a new region, so an old chat isn't. */}
        <Conversation
          key={chat === startedChat ? 'new' : (chat ?? 'new')}
          chat={chat}
          session={session}
          asking={asking !== null && asking.chatId === (chat ?? null) ? asking : null}
          canAsk={view.block === null}
          busy={isWorking(asking)}
          onAsk={onAsk}
          onTryAgain={() => {
            if (asking === null) return;
            const { requestKey, chatId, question, problem } = asking;
            // The same key, so a question that was answered after all isn't answered twice.
            const spent = problem?.code === 'key_reused';
            void ask({ requestKey: spent ? crypto.randomUUID() : requestKey, chatId, question });
            box.current?.focus();
          }}
          onNewChat={newChat}
        />
        {view.block === null ? (
          // Wider than the cards, so their shadows pass behind it too.
          <div className="sticky bottom-0 -mx-4 mt-auto flex flex-col gap-3 bg-background px-4 pt-1 pb-5">
            {view.usedPercent !== null && view.usedPercent >= CAP_WARNING_PERCENT && (
              <p role="status" className="rounded-lg bg-warning-soft px-4 py-2.5 text-label">
                {t('assistant.budget', { percent: Math.floor(view.usedPercent) })}
              </p>
            )}
            <QuestionBox box={box} working={isWorking(asking)} onAsk={onAsk} />
          </div>
        ) : (
          <Blocked block={view.block} isOwner={session.user.role === 'owner'} />
        )}
      </div>
    </div>
  );
}

function ChatList({ chats, onNew }: { chats: AssistantChat[]; onNew: () => void }) {
  const { t, i18n } = useTranslation();
  const words = useDateWords();
  const today = businessDate(new Date());
  /** The time of today's chats, the day of older ones. */
  const when = (at: string) => {
    const day = businessDate(new Date(at));
    return day === today
      ? new Date(at).toLocaleTimeString(i18n.language, {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Kolkata',
        })
      : words.day(day);
  };
  return (
    <div className="sticky top-20 flex max-h-[calc(100dvh-6.5rem)] flex-col gap-4 self-start">
      <Button
        variant="secondary"
        aria-keyshortcuts={NEW_CHAT_KEYS}
        className="justify-start px-3"
        onClick={onNew}
      >
        <Plus aria-hidden="true" />
        <span className="flex-1 text-left">{t('assistant.chats.new')}</span>
        <KbdGroup aria-hidden="true">
          {keyLabels(NEW_CHAT_KEYS).map((label) => (
            <Kbd key={label}>{label}</Kbd>
          ))}
        </KbdGroup>
      </Button>
      <nav aria-label={t('assistant.chats.title')} className="-mx-1 min-h-0 overflow-y-auto px-1">
        {chats.length === 0 ? (
          <p className="px-3 text-label text-muted">{t('assistant.chats.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {chats.map((one) => (
              <li key={one.id}>
                <Link
                  to="/assistant"
                  search={{ chat: one.id }}
                  resetScroll={false}
                  className="flex flex-col rounded-lg px-3 py-2 hover:bg-surface-muted data-[status=active]:bg-surface-muted"
                >
                  <span className="line-clamp-2 wrap-anywhere">{one.title}</span>
                  <span className="text-label text-muted">{when(one.lastAskedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <p className="px-3 text-label text-muted">{t('assistant.chats.note', { days: CHAT_DAYS })}</p>
    </div>
  );
}

function Conversation({
  chat,
  session,
  asking,
  canAsk,
  busy,
  onAsk,
  onTryAgain,
  onNewChat,
}: {
  chat: string | undefined;
  session: ActiveSession;
  asking: Asking | null;
  canAsk: boolean;
  busy: boolean;
  onAsk: (question: string) => void;
  onTryAgain: () => void;
  onNewChat: () => void;
}) {
  const { t } = useTranslation();
  const saved = useAssistantChat(chat);
  const turns = chat === undefined ? [] : saved.data?.turns;
  useFollow(turns, asking);

  if (turns === undefined) {
    if (saved.error instanceof ApiError && saved.error.status === 404) {
      return (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p>{t('assistant.problems.not_found')}</p>
          <Button variant="secondary" onClick={onNewChat}>
            {t('assistant.chats.new')}
          </Button>
        </div>
      );
    }
    return <LoadGate queries={[saved]}>{() => null}</LoadGate>;
  }
  return (
    <>
      {turns.length === 0 && asking === null && canAsk && (
        <Start session={session} busy={busy} onAsk={onAsk} />
      )}
      <div
        role="log"
        aria-label={t('assistant.conversation')}
        className="flex flex-col gap-5 empty:hidden"
      >
        {turns.map((turn) => (
          <SavedExchange
            key={turn.id}
            turn={turn}
            onAskAgain={
              canAsk && !busy
                ? () => {
                    onAsk(turn.question);
                  }
                : undefined
            }
          />
        ))}
        {asking !== null && (
          <PendingExchange asking={asking} onTryAgain={onTryAgain} onNewChat={onNewChat} />
        )}
      </div>
    </>
  );
}

/** How near the bottom still counts as reading the newest words. */
const NEAR_PX = 120;

/**
 * Opens a chat at its newest answer, and follows an answer as it grows unless the person has
 * scrolled up to read something.
 */
function useFollow(turns: AssistantTurn[] | undefined, asking: Asking | null) {
  const following = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      const { scrollHeight, clientHeight, scrollTop } = document.documentElement;
      following.current = scrollHeight - clientHeight - scrollTop < NEAR_PX;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  const requestKey = asking?.requestKey;
  // A new question is always shown, wherever the page was.
  useEffect(() => {
    if (requestKey !== undefined) following.current = true;
  }, [requestKey]);
  const count = turns?.length ?? 0;
  useEffect(() => {
    if (following.current && (count > 0 || asking !== null)) {
      window.scrollTo({ top: document.documentElement.scrollHeight });
    }
  }, [count, asking]);
}

/** An empty chat: what it is for, and questions this person can ask. */
function Start({
  session,
  busy,
  onAsk,
}: {
  session: ActiveSession;
  busy: boolean;
  onAsk: (question: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-6 pt-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-figure font-semibold">{t('assistant.start.title')}</h2>
        <p className="max-w-prose text-muted">{t('assistant.start.lead')}</p>
      </div>
      <ul
        aria-label={t('assistant.start.examples')}
        className="flex flex-col divide-y divide-border border-y border-border"
      >
        {examplesFor(session).map((key) => {
          const question = t(`assistant.examples.${key}`);
          return (
            <li key={key}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onAsk(question);
                }}
                className="group flex w-full items-center gap-3 px-1 py-3 text-left hover:text-accent disabled:opacity-50"
              >
                <span className="flex-1">{question}</span>
                <ArrowUpRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted group-hover:text-accent"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Why there is no question box (`09` #17, #20). */
function Blocked({ block, isOwner }: { block: AssistantBlock; isOwner: boolean }) {
  const { t } = useTranslation();
  const words = useDateWords();
  const nextMonth = `${addMonth(businessDate(new Date()).slice(0, 7), 1)}-01`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(`assistant.block.${block}.title`)}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 text-muted">
        {block === 'off' ? (
          <>
            <p>{t(isOwner ? 'assistant.block.off.owner' : 'assistant.block.off.staff')}</p>
            {isOwner && (
              <Link
                to="/settings"
                hash="assistant"
                className="text-accent underline-offset-4 hover:underline"
              >
                {t('assistant.block.off.link')}
              </Link>
            )}
          </>
        ) : block === 'month_used_up' ? (
          <p>{t('assistant.block.month_used_up.body', { date: words.day(nextMonth) })}</p>
        ) : (
          <p>{t('assistant.block.not_set_up.body')}</p>
        )}
      </CardContent>
    </Card>
  );
}

import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { useSession } from '../../api/session';
import { AssistantPage } from '../../assistant/assistant-page';
import { LoadGate } from '../../staff/load-gate';

const chatId = z.uuid();

/** Questions about the shop in plain words (P3 design section 6; Module 09). */
export const Route = createFileRoute('/_app/assistant')({
  component: Assistant,
  staticData: { titleKey: 'assistant.title', permission: 'assistant.use' },
  // Always names `chat`: a parameter left out here would reach the page as it was typed.
  validateSearch: (search: Record<string, unknown>): { chat?: string | undefined } => ({
    chat: chatId.safeParse(search.chat).data,
  }),
});

function Assistant() {
  const { chat } = Route.useSearch();
  const session = useSession();
  // A locked session keeps its page, under the lock screen.
  if (session.data === undefined || session.data.state === 'none') {
    return <LoadGate queries={[session]}>{() => null}</LoadGate>;
  }
  return <AssistantPage session={session.data} chat={chat} />;
}

// The assistant's routes (P3 design section 6; Module 09) as queries. Asking is in `ask.ts`.
import type { AssistantChatView, AssistantStatus } from '@business-software/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';

export const STATUS_KEY = ['assistant', 'status'] as const;
export const chatKey = (id: string) => ['assistant', 'chat', id] as const;

/** Whether a question can be asked now, how much of the month is used, and this person's chats. */
export const useAssistantStatus = () =>
  useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiRequest<AssistantStatus>('GET', '/api/assistant'),
    retry: false,
  });

/** One chat's questions and answers, oldest first. */
export const useAssistantChat = (id: string | undefined) =>
  useQuery({
    queryKey: chatKey(id ?? ''),
    queryFn: () => apiRequest<AssistantChatView>('GET', `/api/assistant/chats/${id ?? ''}`),
    enabled: id !== undefined,
    // A saved answer never changes, and a new one is added here as it arrives.
    staleTime: 30_000,
    retry: false,
  });

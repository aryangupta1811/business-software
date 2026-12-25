import type { HeldBillView } from '@business-software/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';

export const HELD_KEY = ['billing', 'held'] as const;

/** The open held bills of the branch this computer is in, newest first (`02` #8). */
export const useHeldBills = (enabled = true) =>
  useQuery({
    queryKey: HELD_KEY,
    queryFn: () => apiRequest<HeldBillView[]>('GET', '/api/held-bills'),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });

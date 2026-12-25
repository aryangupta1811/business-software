// The dashboard's routes (P2.9, P2.10; Module 08): one query per widget, so one that fails shows
// its own error and the others keep working (#16), refreshed every 60 seconds (#13).
import type {
  DashboardLayout,
  DashboardRange,
  DashboardWidget,
  MySalesWidget,
} from '@business-software/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';

export const DASHBOARD_REFRESH_MS = 60_000;

export interface DashboardParams {
  range: DashboardRange;
  from?: string;
  to?: string;
  /** One branch's id, or `all`; undefined without a switcher (one branch, or a staff login). */
  branch?: string | undefined;
}

export const dashboardKey = (widget: string, params?: DashboardParams) =>
  ['dashboard', widget, params ?? null] as const;

function queryString(params: DashboardParams): string {
  const search = new URLSearchParams({ range: params.range });
  if (params.range === 'custom') {
    if (params.from !== undefined) search.set('from', params.from);
    if (params.to !== undefined) search.set('to', params.to);
  }
  if (params.branch !== undefined) search.set('branch', params.branch);
  return search.toString();
}

/** A widget's numbers, for the range and branch, kept fresh while the page is open. */
export function useWidget<T>(
  widget: Exclude<DashboardWidget, 'top_items'> | 'top-items',
  params: DashboardParams,
  enabled: boolean,
) {
  return useQuery({
    queryKey: dashboardKey(widget, params),
    queryFn: () => apiRequest<T>('GET', `/api/dashboard/${widget}?${queryString(params)}`),
    enabled,
    refetchInterval: DASHBOARD_REFRESH_MS,
    // A failed widget says so and offers Try again; it doesn't retry behind the person's back.
    retry: false,
  });
}

/** What the person at the counter sold today (08 #10). */
export function useMySales(enabled: boolean) {
  return useQuery({
    queryKey: ['dashboard', 'my-sales'],
    queryFn: () => apiRequest<MySalesWidget>('GET', '/api/dashboard/my-sales'),
    enabled,
    refetchInterval: DASHBOARD_REFRESH_MS,
    retry: false,
  });
}

const LAYOUT_KEY = ['dashboard', 'layout'] as const;

/** The widgets this person hid, saved on the server (08 #12). */
export function useLayout() {
  return useQuery({
    queryKey: LAYOUT_KEY,
    queryFn: () => apiRequest<DashboardLayout>('GET', '/api/dashboard/layout'),
    retry: false,
  });
}

export async function saveLayout(
  queryClient: QueryClient,
  hidden: DashboardWidget[],
): Promise<void> {
  queryClient.setQueryData(LAYOUT_KEY, { hidden });
  try {
    queryClient.setQueryData(
      LAYOUT_KEY,
      await apiRequest<DashboardLayout>('PUT', '/api/dashboard/layout', { hidden }),
    );
  } catch (error) {
    // Not saved: read what the server has, so the page doesn't show a choice that won't stay.
    await queryClient.invalidateQueries({ queryKey: LAYOUT_KEY });
    throw error;
  }
}

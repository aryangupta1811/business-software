import type { GstExportQuery, GstSummaryView } from '@business-software/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiDownload, apiRequest } from '../api/client';

/** The GST summary (P1.17; `02` #18). The last answer stays while another period loads. */
export function useGstSummary(query: GstExportQuery) {
  const { month, span, gstin } = query;
  const search = new URLSearchParams({ month, span, ...(gstin !== undefined && { gstin }) });
  return useQuery({
    queryKey: ['gst', month, span, gstin ?? null],
    queryFn: () => apiRequest<GstSummaryView>('GET', `/api/gst/summary?${search.toString()}`),
    placeholderData: keepPreviousData,
  });
}

/** Makes the Excel file and saves it to the browser's downloads. Answers its name. */
export const downloadGstFile = (query: GstExportQuery) => apiDownload('/api/gst/export', query);

import {
  businessDate,
  gstPeriod,
  GST_SPANS,
  NO_GSTIN,
  type GstExportQuery,
  type GstSpan,
  type GstSummaryView,
} from '@business-software/shared';
import { useMutation } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Select } from '../components/ui/select';
import { cn } from '../lib/cn';
import { shiftMonth, useDateWords } from '../lib/dates';
import { LoadGate } from '../staff/load-gate';
import { downloadGstFile, useGstSummary } from './api';
import { DocumentsCard, Figures, PurchasesCard, SalesTable } from './gst-tables';

/** What the address holds, so a reload keeps the period. */
export interface GstSearch {
  month?: string | undefined;
  span?: GstSpan | undefined;
  gstin?: string | undefined;
}

/**
 * The GST summary (P1.17 design §8): pick a month or quarter, see what was sold and charged, and
 * download the Excel file for the accountant.
 */
export function GstPage({
  search,
  onSearch,
}: {
  search: GstSearch;
  onSearch: (search: GstSearch) => void;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const today = businessDate(new Date());
  const { month = today.slice(0, 7), span = 'month', gstin } = search;
  const query: GstExportQuery = { month, span, ...(gstin !== undefined && { gstin }) };
  const { from, to } = gstPeriod(month, span);
  const summary = useGstSummary(query);
  const view = summary.data;
  const shown = view !== undefined && !summary.isPlaceholderData;

  const download = useMutation({ mutationFn: downloadGstFile });
  // What was said about the last file isn't about another period.
  const go = (change: GstSearch) => {
    download.reset();
    onSearch({ ...search, ...change });
  };
  const step = (by: 1 | -1) => {
    go({ month: shiftMonth(from.slice(0, 7), by * (span === 'quarter' ? 3 : 1)) });
  };

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <p className="max-w-2xl text-muted">{t('gst.lead')}</p>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div role="group" aria-label={t('gst.span.label')} className="flex gap-1.5">
          {GST_SPANS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={span === option}
              onClick={() => {
                go({ span: option });
              }}
              className={cn(
                'h-10 rounded-lg px-3 font-medium',
                span === option
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface text-foreground shadow-card hover:bg-surface-muted',
              )}
            >
              {t(`gst.span.${option}`)}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            aria-label={t('gst.previous')}
            onClick={() => {
              step(-1);
            }}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <h2 aria-live="polite" className="min-w-40 text-center text-section font-semibold">
            {span === 'month'
              ? words.month(month)
              : t('gst.quarter', {
                  from: words.shortMonth(from.slice(0, 7)),
                  to: words.shortMonth(to.slice(0, 7)),
                })}
          </h2>
          <Button
            variant="secondary"
            aria-label={t('gst.next')}
            disabled={to >= today}
            onClick={() => {
              step(1);
            }}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
        {view !== undefined && view.registrations.length > 1 && (
          <Field label={t('gst.gstin')}>
            {(props) => (
              <Select
                {...props}
                className="w-72"
                value={gstin ?? view.gstin ?? NO_GSTIN}
                onChange={(event) => {
                  go({ gstin: event.target.value });
                }}
              >
                {view.registrations.map((registration) => (
                  <option
                    key={registration.gstin ?? NO_GSTIN}
                    value={registration.gstin ?? NO_GSTIN}
                  >
                    {registration.branchNames.length === 0
                      ? (registration.gstin ?? t('gst.noGstin'))
                      : t('gst.gstinOption', {
                          gstin: registration.gstin ?? t('gst.noGstin'),
                          branches: registration.branchNames.join(', '),
                        })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex max-w-xl min-w-64 flex-1 flex-col gap-0.5">
          <h2 className="text-section font-semibold">{t('gst.checkTitle')}</h2>
          <p className="text-muted">{t('gst.check')}</p>
          <p role="status" className="text-success empty:hidden">
            {download.isSuccess && t('gst.downloaded', { name: download.data })}
          </p>
          {download.isError && (
            <p role="alert" className="text-danger">
              {t(
                download.error instanceof ApiError && download.error.code === 'network'
                  ? 'gst.offline'
                  : 'gst.downloadFailed',
              )}
            </p>
          )}
        </div>
        <Button
          disabled={!shown || download.isPending}
          onClick={() => {
            // The GSTIN on the screen, also when the server chose it.
            download.mutate({ month, span, gstin: view?.gstin ?? NO_GSTIN });
          }}
        >
          <Download aria-hidden="true" />
          {t(download.isPending ? 'gst.preparing' : 'gst.download')}
        </Button>
      </Card>

      <LoadGate queries={[summary]}>
        {() =>
          shown ? <Summary view={view} /> : <p className="text-muted">{t('staff.loading')}</p>
        }
      </LoadGate>
    </div>
  );
}

function Summary({ view }: { view: GstSummaryView }) {
  const { t } = useTranslation();
  const { filesReturn, gstStatus, documents } = view;
  return (
    <>
      {!view.finished && (
        <p className="rounded-lg bg-warning-soft px-4 py-3 text-warning">{t('gst.unfinished')}</p>
      )}
      {!filesReturn && gstStatus !== 'regular' && (
        <p className="text-muted">{t(`gst.${gstStatus}`)}</p>
      )}
      {documents.length === 0 ? (
        <p className="text-muted">{t(filesReturn ? 'gst.empty' : 'gst.emptyPlain')}</p>
      ) : (
        <Figures view={view} />
      )}
      {filesReturn && documents.length > 0 && <SalesTable report={view.report} />}
      <div className="grid gap-5 lg:grid-cols-2">
        <DocumentsCard runs={documents} />
        <PurchasesCard purchases={view.purchases} />
      </div>
    </>
  );
}

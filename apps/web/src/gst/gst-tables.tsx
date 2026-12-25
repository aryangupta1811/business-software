// The GST summary's figures (P1.17 design §8). Every amount comes added up from the server; the
// page only shows it (ADR 0008).
import {
  formatPaise,
  type GstDocumentRun,
  type GstNet,
  type GstPurchaseTotals,
  type GstReport,
  type GstSection,
  type GstSummaryView,
  type TaxAmounts,
} from '@business-software/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';

const gstOf = (amounts: TaxAmounts) => amounts.cgstPaise + amounts.sgstPaise + amounts.igstPaise;

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col gap-0.5 px-5 py-4">
      <dt className="text-label text-muted">{label}</dt>
      <dd className="text-section font-semibold tabular-nums xl:text-title">{value}</dd>
      {note !== undefined && <dd className="text-label text-muted">{note}</dd>}
    </div>
  );
}

/** What the period came to, less what came back. */
export function Figures({ view }: { view: GstSummaryView }) {
  const { t } = useTranslation();
  const { sections, taxInvoices, otherBills } = view.report;
  const count = (net: GstNet) => (
    <Figure
      label={t('gst.figures.bills')}
      value={String(net.bills)}
      note={t('gst.figures.returns', { count: net.creditNotes })}
    />
  );
  const net = t('gst.figures.net');
  return (
    <Card>
      {view.filesReturn ? (
        <dl className="grid grid-cols-2 divide-border md:grid-cols-4 md:divide-x">
          <Figure
            label={t('gst.figures.taxable')}
            value={formatPaise(taxInvoices.taxablePaise - sections.nil.taxablePaise)}
            note={net}
          />
          <Figure label={t('gst.figures.gst')} value={formatPaise(gstOf(taxInvoices))} note={net} />
          <Figure
            label={t('gst.figures.nil')}
            value={formatPaise(sections.nil.taxablePaise)}
            note={net}
          />
          {count(taxInvoices)}
        </dl>
      ) : (
        <dl className="grid grid-cols-2 divide-x divide-border">
          <Figure
            label={t('gst.figures.sales')}
            value={formatPaise(otherBills.totalPaise)}
            note={net}
          />
          {count(otherBills)}
        </dl>
      )}
    </Card>
  );
}

const TABLES: { section: GstSection; number: string }[] = [
  { section: 'b2b', number: '4' },
  { section: 'b2cl', number: '5' },
  { section: 'b2cs', number: '7' },
  { section: 'nil', number: '8' },
  { section: 'cdnr', number: '9B' },
  { section: 'cdnur', number: '9B' },
];

/** What was sold, by GSTR-1 table. Credit notes are taken off, so the rows add up to the total. */
export function SalesTable({ report }: { report: GstReport }) {
  const { t } = useTranslation();
  const { otherBills } = report;
  const cells = (amounts: TaxAmounts, sign: 1 | -1 = 1) =>
    [
      amounts.taxablePaise,
      amounts.igstPaise,
      amounts.cgstPaise,
      amounts.sgstPaise,
      amounts.totalPaise,
    ].map((paise, index) => (
      <td key={index} className="px-2 py-2.5 text-right whitespace-nowrap last:pr-5">
        {paise === 0 ? <span className="text-muted">0</span> : formatPaise(sign * paise)}
      </td>
    ));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('gst.sales.title')}</CardTitle>
      </CardHeader>
      <div className="overflow-x-auto pt-2">
        <table className="w-full text-left text-label tabular-nums">
          <caption className="sr-only">{t('gst.sales.title')}</caption>
          <thead className="border-b border-border text-muted">
            <tr>
              <th scope="col" className="py-2 pr-2 pl-5 font-medium">
                {t('gst.sales.table')}
              </th>
              {[t('gst.sales.taxable'), 'IGST', 'CGST', 'SGST', t('gst.sales.total')].map(
                (name) => (
                  <th key={name} scope="col" className="px-2 py-2 text-right font-medium last:pr-5">
                    {name}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {TABLES.map(({ section, number }) => (
              <tr key={section}>
                <th scope="row" className="min-w-44 py-2.5 pr-2 pl-5 font-normal">
                  <span className="block text-body">{t(`gst.sales.${section}`)}</span>
                  <span className="text-muted">{t('gst.sales.number', { number })}</span>
                </th>
                {cells(report.sections[section], number === '9B' ? -1 : 1)}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-border font-semibold">
            <tr>
              <th scope="row" className="py-3 pr-2 pl-5 text-body">
                {t('gst.sales.net')}
              </th>
              {cells(report.taxInvoices)}
            </tr>
          </tfoot>
        </table>
      </div>
      {otherBills.bills + otherBills.creditNotes > 0 && (
        <p className="border-t border-border px-5 py-3 text-muted">
          {t('gst.sales.plain', {
            count: otherBills.bills,
            amount: formatPaise(otherBills.totalPaise),
          })}
        </p>
      )}
    </Card>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function DocumentsCard({ runs }: { runs: GstDocumentRun[] }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('gst.documents.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {runs.length === 0 ? (
          <p className="text-muted">{t('gst.documents.none')}</p>
        ) : (
          <dl className="divide-y divide-border">
            {runs.map((run) => (
              <Row
                key={`${run.source} ${run.from}`}
                label={t(
                  run.source === 'bill' ? 'gst.documents.bills' : 'gst.documents.creditNotes',
                )}
                value={
                  <>
                    <span className="block">
                      {run.total === 1
                        ? run.from
                        : t('gst.documents.run', { from: run.from, to: run.to })}
                    </span>
                    <span className="block text-label font-normal text-muted">
                      {t('gst.documents.count', { total: run.total, cancelled: run.cancelled })}
                    </span>
                  </>
                }
              />
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

export function PurchasesCard({ purchases }: { purchases: GstPurchaseTotals }) {
  const { t } = useTranslation();
  const { bills, cancelled, claimable, notClaimable } = purchases;
  const blocked = gstOf(notClaimable);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('gst.purchases.title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {bills + cancelled === 0 ? (
          <p className="text-muted">{t('gst.purchases.none')}</p>
        ) : (
          <>
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-title font-semibold tabular-nums">
                {formatPaise(gstOf(claimable))}
              </span>
              <span className="text-label text-muted">{t('gst.purchases.caption')}</span>
            </p>
            <dl className="divide-y divide-border">
              <Row
                label={t('gst.purchases.taxable')}
                value={formatPaise(claimable.taxablePaise + notClaimable.taxablePaise)}
              />
              <Row label={t('gst.purchases.bills')} value={bills} />
              {cancelled > 0 && <Row label={t('gst.purchases.cancelled')} value={cancelled} />}
              {blocked !== 0 && (
                <Row label={t('gst.purchases.blocked')} value={formatPaise(blocked)} />
              )}
            </dl>
            {gstOf(claimable) !== 0 && (
              <p className="text-label text-muted">{t('gst.purchases.note')}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

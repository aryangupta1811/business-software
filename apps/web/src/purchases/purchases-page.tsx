import { formatPaise, type PurchaseListItem, type SupplierView } from '@business-software/shared';
import { Link, useNavigate } from '@tanstack/react-router';
import { PackagePlus, Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../api/session';
import { useBranchScope } from '../branches/branch-scope-context';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { buttonVariants } from '../components/ui/button-variants';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Kbd } from '../components/ui/kbd';
import { useDateWords } from '../lib/dates';
import { cn } from '../lib/cn';
import { useShortcut } from '../shortcuts/use-shortcut';
import { LoadGate } from '../staff/load-gate';
import { usePurchases } from './api';
import { SupplierPicker } from './supplier-picker';
import { PurchaseTabs } from './tabs';
import { useSettled } from './use-settled';

/**
 * Every supplier bill entered at the branch, newest first (P2.1 design §8): what it came to,
 * what was left on credit and until when, and which ones were cancelled.
 */
export function PurchasesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const session = useSession().data;
  const seesCosts = session?.state === 'active' && session.permissions.includes('items.view_cost');
  const branch = useBranchScope().param;
  const searchRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const [typed, setTyped] = useState('');
  const [supplierText, setSupplierText] = useState('');
  const [supplier, setSupplier] = useState<SupplierView | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useSettled(typed);
  // Dates the wrong way round would only be refused, so nothing is asked until they're fixed.
  const backwards = from !== '' && to !== '' && from > to;
  const list = usePurchases({ q, supplier: supplier?.id ?? null, from, to, branch }, !backwards);
  const rows = list.data?.pages.flatMap((page) => page.purchases) ?? [];
  const showBranch = rows.some((row) => row.branchId !== rows[0]?.branchId);
  const filtered =
    typed.trim() !== '' || supplier !== null || supplierText !== '' || from !== '' || to !== '';

  const clear = () => {
    setTyped('');
    setSupplier(null);
    setSupplierText('');
    setFrom('');
    setTo('');
    searchRef.current?.focus();
  };

  useShortcut({
    keys: '/',
    description: 'purchases.shortcuts.search',
    group: 'general',
    action: () => searchRef.current?.focus(),
  });
  useShortcut({
    keys: 'Alt+N',
    description: 'purchases.shortcuts.new',
    group: 'general',
    action: () => void navigate({ to: '/purchases/new' }),
  });

  const newLink = (
    <Link to="/purchases/new" aria-keyshortcuts="Alt+N" className={cn(buttonVariants())}>
      <PackagePlus aria-hidden="true" />
      {t('purchases.new')}
      <Kbd aria-hidden="true">Alt+N</Kbd>
    </Link>
  );

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PurchaseTabs />
        {newLink}
      </div>
      <p className="text-muted">{t(seesCosts ? 'purchases.lead' : 'purchases.leadOwn')}</p>
      <div className="flex flex-wrap items-start gap-3">
        <div className="relative min-w-40 flex-1">
          <label htmlFor={searchId} className="mb-1.5 block text-label font-medium">
            {t('purchases.list.search')}
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-3 left-3 size-4 text-muted"
            />
            <Input
              ref={searchRef}
              id={searchId}
              type="search"
              aria-keyshortcuts="/"
              className="pl-9"
              placeholder={t('purchases.list.searchHint')}
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
          </div>
        </div>
        <div className="w-52">
          <Field label={t('purchases.fields.supplier')}>
            {(props) => (
              <SupplierPicker
                {...props}
                placeholder={t('purchases.list.everySupplier')}
                picked={supplier !== null}
                text={supplierText}
                onText={(text) => {
                  setSupplierText(text);
                  setSupplier(null);
                }}
                onPick={(picked) => {
                  setSupplier(picked);
                  setSupplierText(picked.name);
                }}
              />
            )}
          </Field>
        </div>
        <Field label={t('purchases.list.from')}>
          {(props) => (
            <Input
              {...props}
              type="date"
              className="w-38 px-2"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('purchases.list.to')}
          error={backwards ? t('purchases.list.backwards') : undefined}
        >
          {(props) => (
            <Input
              {...props}
              type="date"
              className="w-38 px-2"
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
              }}
            />
          )}
        </Field>
      </div>

      {!backwards && (
        <LoadGate queries={[list]}>
          {() =>
            rows.length === 0 ? (
              <Card className="flex flex-col items-center gap-4 px-6 py-12 text-center">
                <div className="flex max-w-md flex-col gap-1">
                  <h2 className="text-section font-semibold">
                    {t(filtered ? 'purchases.list.noMatch.title' : 'purchases.list.empty.title')}
                  </h2>
                  <p className="text-muted">
                    {t(filtered ? 'purchases.list.noMatch.body' : 'purchases.list.empty.body')}
                  </p>
                </div>
                {filtered ? (
                  <Button variant="secondary" onClick={clear}>
                    {t('purchases.list.clearFilters')}
                  </Button>
                ) : (
                  newLink
                )}
              </Card>
            ) : (
              <>
                <Card className="overflow-hidden">
                  <table className="w-full text-left">
                    <caption className="sr-only">{t('purchases.title')}</caption>
                    <thead className="border-b border-border text-label text-muted">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-medium">
                          {t('purchases.fields.supplier')}
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
                          {t('purchases.fields.billDate')}
                        </th>
                        <th scope="col" className="px-4 py-3 text-right font-medium">
                          {t('purchases.fields.billTotal')}
                        </th>
                        <th scope="col" className="px-4 py-3 text-right font-medium">
                          {t('purchases.list.unpaid')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {rows.map((row) => (
                        <Row key={row.id} row={row} showBranch={showBranch} />
                      ))}
                    </tbody>
                  </table>
                </Card>
                {list.hasNextPage && (
                  <Button
                    variant="secondary"
                    className="self-center"
                    disabled={list.isFetchingNextPage}
                    onClick={() => void list.fetchNextPage()}
                  >
                    {t('purchases.list.more')}
                  </Button>
                )}
              </>
            )
          }
        </LoadGate>
      )}
    </div>
  );
}

function Row({ row, showBranch }: { row: PurchaseListItem; showBranch: boolean }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  return (
    <tr className="hover:bg-surface-muted">
      <td className="px-4 py-2.5">
        <Link
          to="/purchases/$id"
          params={{ id: row.id }}
          className="font-medium text-foreground hover:underline"
        >
          {row.supplierName}
        </Link>
        <div className="flex flex-wrap items-center gap-2 text-label text-muted">
          {t('purchases.list.bill', { number: row.billNumber })}
          {showBranch && <Badge tone="info">{row.branchCode}</Badge>}
          {row.cancelled && <Badge tone="danger">{t('purchases.cancelled')}</Badge>}
        </div>
      </td>
      <td className="px-4 py-2.5">
        {dates.day(row.billDate)}
        {row.businessDate !== row.billDate && (
          <div className="text-label text-muted">
            {t('purchases.list.stockIn', { date: dates.day(row.businessDate) })}
          </div>
        )}
      </td>
      <td
        className={cn(
          'px-4 py-2.5 text-right font-medium',
          row.cancelled && 'font-normal text-muted line-through',
        )}
      >
        {formatPaise(row.billTotalPaise)}
      </td>
      <td className="px-4 py-2.5 text-right">
        {row.cancelled ? (
          <span className="text-muted">—</span>
        ) : row.unpaidPaise === 0 ? (
          <span className="text-muted">{t('purchases.list.paid')}</span>
        ) : (
          <>
            <span className="font-medium">{formatPaise(row.unpaidPaise)}</span>
            {row.dueDate !== null && (
              <div className="text-label text-muted">
                {t('purchases.due', { date: dates.day(row.dueDate) })}
              </div>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

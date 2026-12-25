import type { SupplierView } from '@business-software/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Input } from '../components/ui/input';
import { Kbd } from '../components/ui/kbd';
import { useItemsContext } from '../items/api';
import { useShortcut } from '../shortcuts/use-shortcut';
import { LoadGate } from '../staff/load-gate';
import { purchaseKeys, setSupplierArchived, suppliersQuery } from './api';
import { useStateName } from './state-name';
import { SupplierDialog } from './supplier-dialog';
import { PurchaseTabs } from './tabs';
import { useSettled } from './use-settled';

/** The API answers at most this many; past it, the search is the way to the rest. */
const MOST = 50;

/** Who the shop buys from (`04` #1): add, edit, archive and restore. Never deleted. */
export function SuppliersPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const stateCode = useItemsContext().data?.branchStateCode ?? null;
  const searchRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const [typed, setTyped] = useState('');
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<{ supplier: SupplierView | null } | null>(null);
  const [archiving, setArchiving] = useState<SupplierView | null>(null);
  const [notice, setNotice] = useState<{ tone: 'done' | 'failed'; text: string } | null>(null);
  const q = useSettled(typed);
  const list = useQuery(suppliersQuery(q, archived));
  const rows = list.data ?? [];

  const add = () => {
    setNotice(null);
    setEditing({ supplier: null });
  };
  useShortcut({
    keys: '/',
    description: 'suppliers.shortcuts.search',
    group: 'general',
    action: () => searchRef.current?.focus(),
  });
  useShortcut({
    keys: 'Alt+N',
    description: 'suppliers.shortcuts.new',
    group: 'general',
    action: add,
  });

  async function move(supplier: SupplierView, toArchive: boolean) {
    setNotice(null);
    try {
      await setSupplierArchived(supplier.id, toArchive);
      setNotice({
        tone: 'done',
        text: t(toArchive ? 'suppliers.archivedNow' : 'suppliers.restoredNow', {
          name: supplier.name,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: purchaseKeys.suppliers });
    } catch (error) {
      const taken = error instanceof ApiError && error.code === 'gstin_taken';
      setNotice({
        tone: 'failed',
        text: t(taken ? 'suppliers.restoreTaken' : 'suppliers.changeFailed', {
          name: supplier.name,
        }),
      });
    }
    // The row the button was on is gone.
    searchRef.current?.focus();
  }

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PurchaseTabs />
        <Button aria-keyshortcuts="Alt+N" onClick={add}>
          <Plus aria-hidden="true" />
          {t('suppliers.add')}
          <Kbd aria-hidden="true">Alt+N</Kbd>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="relative min-w-72 flex-1">
          <label htmlFor={searchId} className="sr-only">
            {t('suppliers.search')}
          </label>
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
            placeholder={t('suppliers.searchHint')}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </div>
        <label className="flex h-10 items-center gap-2 text-muted">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={archived}
            onChange={(event) => {
              setArchived(event.target.checked);
            }}
          />
          {t('suppliers.showArchived')}
        </label>
      </div>

      <p
        role={notice?.tone === 'failed' ? 'alert' : 'status'}
        className={
          notice === null
            ? 'sr-only'
            : notice.tone === 'failed'
              ? 'rounded-lg bg-danger-soft px-4 py-3 text-danger'
              : 'rounded-lg bg-success-soft px-4 py-3 text-success'
        }
      >
        {notice?.text}
      </p>

      <LoadGate queries={[list]}>
        {() =>
          rows.length === 0 ? (
            <Card className="flex flex-col items-center gap-4 px-6 py-12 text-center">
              <div className="flex max-w-md flex-col gap-1">
                <h2 className="text-section font-semibold">
                  {t(
                    q !== ''
                      ? 'suppliers.noMatch.title'
                      : archived
                        ? 'suppliers.noneArchived.title'
                        : 'suppliers.empty.title',
                  )}
                </h2>
                <p className="text-muted">
                  {t(
                    q !== ''
                      ? 'suppliers.noMatch.body'
                      : archived
                        ? 'suppliers.noneArchived.body'
                        : 'suppliers.empty.body',
                  )}
                </p>
              </div>
              {q === '' && !archived && (
                <Button onClick={add}>
                  <Plus aria-hidden="true" />
                  {t('suppliers.add')}
                </Button>
              )}
            </Card>
          ) : (
            <>
              <Card className="overflow-hidden">
                <table className="w-full text-left">
                  <caption className="sr-only">{t('suppliers.title')}</caption>
                  <thead className="border-b border-border text-label text-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('suppliers.columns.name')}
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('suppliers.columns.gstin')}
                      </th>
                      <th scope="col" className="px-4 py-3 text-right font-medium">
                        {t('suppliers.columns.creditDays')}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        <span className="sr-only">{t('suppliers.columns.actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((row) => (
                      <SupplierRow
                        key={row.id}
                        row={row}
                        onEdit={() => {
                          setNotice(null);
                          setEditing({ supplier: row });
                        }}
                        onArchive={() => {
                          setArchiving(row);
                        }}
                        onRestore={() => void move(row, false)}
                      />
                    ))}
                  </tbody>
                </table>
              </Card>
              {rows.length >= MOST && (
                <p className="text-center text-muted">{t('suppliers.first', { count: MOST })}</p>
              )}
            </>
          )
        }
      </LoadGate>

      <SupplierDialog
        open={editing !== null}
        supplier={editing?.supplier ?? null}
        name={editing?.supplier === null ? typed.trim() : ''}
        stateCode={stateCode}
        onSaved={(supplier) => {
          setEditing(null);
          setNotice({ tone: 'done', text: t('suppliers.saved', { name: supplier.name }) });
          void queryClient.invalidateQueries({ queryKey: purchaseKeys.suppliers });
        }}
        onClose={() => {
          setEditing(null);
        }}
      />
      <ConfirmDialog
        open={archiving !== null}
        title={t('suppliers.archive.title', { name: archiving?.name ?? '' })}
        body={t('suppliers.archive.body')}
        confirm={t('suppliers.archive.confirm')}
        onConfirm={() => {
          if (archiving !== null) void move(archiving, true);
        }}
        onClose={() => {
          setArchiving(null);
        }}
      />
    </div>
  );
}

function SupplierRow({
  row,
  onEdit,
  onArchive,
  onRestore,
}: {
  row: SupplierView;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const stateName = useStateName();
  return (
    <tr className="hover:bg-surface-muted">
      <td className="px-4 py-2.5">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {row.name}
          {row.archived && <Badge>{t('suppliers.archivedBadge')}</Badge>}
        </span>
        {row.phone !== null && (
          <span className="block text-label tabular-nums text-muted">{row.phone}</span>
        )}
      </td>
      <td className="px-4 py-2.5">
        {row.gstin === null ? (
          <span className="text-muted">{t('suppliers.noGstin')}</span>
        ) : (
          <span className="tabular-nums">{row.gstin}</span>
        )}
        <span className="block text-label text-muted">{stateName(row.stateCode)}</span>
      </td>
      <td className="px-4 py-2.5 text-right tabular-nums">
        {t('suppliers.days', { count: row.creditDays })}
      </td>
      <td className="px-4 py-2.5">
        <span className="flex justify-end gap-1">
          {row.archived ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('suppliers.restoreNamed', { name: row.name })}
              onClick={onRestore}
            >
              {t('suppliers.restore')}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('suppliers.editNamed', { name: row.name })}
                onClick={onEdit}
              >
                {t('suppliers.edit')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('suppliers.archiveNamed', { name: row.name })}
                onClick={onArchive}
              >
                {t('suppliers.archive.confirm')}
              </Button>
            </>
          )}
        </span>
      </td>
    </tr>
  );
}

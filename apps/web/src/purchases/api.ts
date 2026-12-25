// The supplier and purchase routes (P2.1 design §11), as queries and the writes the screens make.
import type {
  BarcodeMatch,
  CancelPurchaseInput,
  ItemPage,
  ItemRow,
  ItemView,
  PurchaseListPage,
  PurchaseView,
  SupplierInput,
  SupplierUpdateInput,
  SupplierView,
} from '@business-software/shared';
import { queryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ApiError, apiRequest } from '../api/client';

export const purchaseKeys = {
  all: ['purchases'] as const,
  list: (filters: object) => ['purchases', 'list', filters] as const,
  one: (id: string) => ['purchases', 'one', id] as const,
  suppliers: ['suppliers'] as const,
};

// A 401 or a 500 won't fix itself in a second; the page shows Try again instead.
const once = { retry: false } as const;

export interface PurchaseFilters {
  q: string;
  supplier: string | null;
  from: string;
  to: string;
  /** The owner's branch picker: one branch's id or `all`; undefined without a choice. */
  branch: string | undefined;
}

export const usePurchases = (filters: PurchaseFilters, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: purchaseKeys.list(filters),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (filters.q !== '') params.set('q', filters.q);
      if (filters.supplier !== null) params.set('supplier', filters.supplier);
      if (filters.from !== '') params.set('from', filters.from);
      if (filters.to !== '') params.set('to', filters.to);
      if (filters.branch !== undefined) params.set('branch', filters.branch);
      if (pageParam !== '') params.set('after', pageParam);
      const query = params.toString();
      return apiRequest<PurchaseListPage>(
        'GET',
        `/api/purchases${query === '' ? '' : `?${query}`}`,
      );
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.next ?? undefined,
    enabled,
    ...once,
  });

export const usePurchase = (id: string) =>
  useQuery({
    queryKey: purchaseKeys.one(id),
    queryFn: () => apiRequest<PurchaseView>('GET', `/api/purchases/${encodeURIComponent(id)}`),
    ...once,
  });

export const cancelPurchase = (id: string, input: CancelPurchaseInput) =>
  apiRequest<PurchaseView>('POST', `/api/purchases/${encodeURIComponent(id)}/cancel`, input);

/** Suppliers by name, phone or GSTIN; the API answers at most 50. */
export const suppliersQuery = (q: string, archived = false) =>
  queryOptions({
    queryKey: [...purchaseKeys.suppliers, { q, archived }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (q !== '') params.set('q', q);
      if (archived) params.set('archived', 'true');
      const query = params.toString();
      return apiRequest<SupplierView[]>('GET', `/api/suppliers${query === '' ? '' : `?${query}`}`);
    },
    ...once,
  });

export const readSupplier = (id: string) =>
  apiRequest<SupplierView>('GET', `/api/suppliers/${encodeURIComponent(id)}`);

export const createSupplier = (input: SupplierInput) =>
  apiRequest<SupplierView>('POST', '/api/suppliers', input);

export const updateSupplier = (id: string, input: SupplierUpdateInput) =>
  apiRequest<SupplierView>('PUT', `/api/suppliers/${encodeURIComponent(id)}`, input);

export const setSupplierArchived = (id: string, archived: boolean) =>
  apiRequest<SupplierView>(
    'POST',
    `/api/suppliers/${encodeURIComponent(id)}/${archived ? 'archive' : 'restore'}`,
  );

// The items routes need `items.view`, which `purchases.enter` depends on, so everyone here may
// use them; the counter's catalogue copy needs `billing.sell`, which they may not have.

export const itemSearchQuery = (q: string) =>
  queryOptions({
    queryKey: ['items', 'purchase-search', q],
    queryFn: async (): Promise<ItemRow[]> =>
      (await apiRequest<ItemPage>('GET', `/api/items?${new URLSearchParams({ q }).toString()}`))
        .items,
    ...once,
  });

export const readItem = (id: string) =>
  apiRequest<ItemView>('GET', `/api/items/${encodeURIComponent(id)}`);

/** The item a barcode is on, or null when no item has it. */
export async function itemByBarcode(code: string): Promise<BarcodeMatch | null> {
  try {
    return await apiRequest<BarcodeMatch>('GET', `/api/items/barcode/${encodeURIComponent(code)}`);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'unknown_barcode') return null;
    throw error;
  }
}

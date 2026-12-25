import { createFileRoute } from '@tanstack/react-router';
import { SuppliersPage } from '../../purchases/suppliers-page';

/** Module 04: who the shop buys from (`04` #1). */
export const Route = createFileRoute('/_app/purchases/suppliers')({
  component: SuppliersPage,
  staticData: { titleKey: 'suppliers.title', permission: 'purchases.enter' },
});

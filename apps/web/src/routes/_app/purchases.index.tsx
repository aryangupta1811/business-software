import { createFileRoute } from '@tanstack/react-router';
import { PurchasesPage } from '../../purchases/purchases-page';

/** Module 04: every supplier bill entered, and the way to a new one (P2.1 design §8). */
export const Route = createFileRoute('/_app/purchases/')({
  component: PurchasesPage,
  staticData: { titleKey: 'purchases.title', permission: 'purchases.enter', branchPicker: true },
});

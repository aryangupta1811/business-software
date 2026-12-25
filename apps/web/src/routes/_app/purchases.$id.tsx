import { createFileRoute } from '@tanstack/react-router';
import { PurchasePage } from '../../purchases/purchase-page';

/** One supplier bill as entered, with Cancel purchase (P2.1 design §8). */
export const Route = createFileRoute('/_app/purchases/$id')({
  component: Purchase,
  staticData: { titleKey: 'purchases.page.title', permission: 'purchases.enter' },
});

function Purchase() {
  const { id } = Route.useParams();
  // Another purchase gets a fresh page: no open dialog or request key carries over.
  return <PurchasePage key={id} id={id} />;
}

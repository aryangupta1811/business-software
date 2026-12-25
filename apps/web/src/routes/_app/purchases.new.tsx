import { createFileRoute } from '@tanstack/react-router';
import { useSession } from '../../api/session';
import { useItemsContext } from '../../items/api';
import { EntryForm } from '../../purchases/entry-form';
import { LoadGate } from '../../staff/load-gate';

/** Module 04: a supplier's bill typed in as the goods arrive (P2.1 design §8). */
export const Route = createFileRoute('/_app/purchases/new')({
  component: NewPurchase,
  staticData: { titleKey: 'purchases.newTitle', permission: 'purchases.enter' },
});

function NewPurchase() {
  const session = useSession().data;
  const active = session?.state === 'active' ? session : null;
  const context = useItemsContext();
  // Once it is open the form stays, even when reading the context again fails: with no internet
  // the gate would take away a half-typed supplier and "it may be saved already".
  if (active !== null && context.data) return <EntryForm session={active} context={context.data} />;
  return <LoadGate queries={[context]}>{() => null}</LoadGate>;
}

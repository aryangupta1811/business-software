import { createFileRoute } from '@tanstack/react-router';
import { useSession } from '../../api/session';
import { useBillingContext } from '../../billing/use-catalogue';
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
  // The shop's state (CGST + SGST or IGST) is only in the counter's context. Without it the
  // page still works: it says "GST", and the server works out which one.
  const billing = useBillingContext(active?.permissions.includes('billing.sell') === true);
  return (
    <LoadGate queries={[context]}>
      {() =>
        active !== null &&
        context.data &&
        !billing.isLoading && (
          <EntryForm
            session={active}
            context={context.data}
            branchStateCode={billing.data?.branchStateCode ?? null}
          />
        )
      }
    </LoadGate>
  );
}

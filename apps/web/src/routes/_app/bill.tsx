import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../api/session';
import { Button } from '../../components/ui/button';
import { Counter } from '../../billing/counter';
import { useBillingContext, useCatalogue } from '../../billing/use-catalogue';
import { QueryGate } from '../../items/query-gate';

/** The billing counter (P1.13): Module 02 #1–#8, design `2026-11-20-p1.13-billing-design.md`. */
export const Route = createFileRoute('/_app/bill')({
  component: Billing,
  staticData: { titleKey: 'nav.billing', permission: 'billing.sell' },
  validateSearch: (search: Record<string, unknown>): { held?: true | undefined } => ({
    held: search.held === true ? true : undefined,
  }),
});

function Billing() {
  const { t } = useTranslation();
  const session = useSession().data;
  const context = useBillingContext();
  const catalogue = useCatalogue();
  const navigate = useNavigate();
  const { held } = Route.useSearch();
  // "Open the held bills" on the home page asks once: a reload later shows only the counter.
  const [showHeld] = useState(held === true);
  useEffect(() => {
    if (held === true) void navigate({ to: '/bill', search: {}, replace: true });
  }, [held, navigate]);

  return (
    <QueryGate queries={[context]}>
      {() => {
        if (context.data === undefined || session === undefined || session.state === 'none') {
          return null;
        }
        if (catalogue.status === 'loading') {
          return <p className="text-muted">{t('billing.loading')}</p>;
        }
        if (catalogue.status === 'error') {
          return (
            <div role="alert" className="flex items-center gap-4">
              <p>{t('billing.loadFailed')}</p>
              <Button variant="secondary" onClick={() => void catalogue.reload()}>
                {t('billing.tryAgain')}
              </Button>
            </div>
          );
        }
        return (
          <Counter
            session={session}
            context={context.data}
            copy={catalogue.copy}
            version={catalogue.version}
            onReload={catalogue.reload}
            showHeld={showHeld}
          />
        );
      }}
    </QueryGate>
  );
}

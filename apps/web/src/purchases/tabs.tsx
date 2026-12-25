import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

const TAB =
  'rounded-lg px-3 py-1.5 text-muted hover:bg-surface-muted data-[status=active]:bg-surface-muted data-[status=active]:font-semibold data-[status=active]:text-foreground';

/** Purchases and suppliers: two pages behind one sidebar entry. */
export function PurchaseTabs() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('purchases.tabs.label')} className="flex gap-1">
      <Link to="/purchases" activeOptions={{ exact: true }} className={TAB}>
        {t('purchases.title')}
      </Link>
      <Link to="/purchases/suppliers" className={TAB}>
        {t('suppliers.title')}
      </Link>
    </nav>
  );
}

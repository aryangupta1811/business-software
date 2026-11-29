import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../api/session';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { OwnerDashboard } from '../../dashboard/owner-dashboard';

/**
 * The home page (Module 08). The owner's dashboard shows every branch added up, with the
 * switcher in the top bar (#4); staff keep this welcome until their own dashboard (P2.10).
 */
export const Route = createFileRoute('/_app/')({
  component: Home,
  staticData: { titleKey: 'nav.home', branchPicker: true, branchPickerDefault: 'all' },
});

function Home() {
  const { t } = useTranslation();
  const session = useSession().data;
  if (session?.state === 'active' && session.user.role === 'owner') {
    return <OwnerDashboard session={session} />;
  }
  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{t('home.title')}</CardTitle>
      </CardHeader>
      <CardContent className="text-muted">{t('home.body')}</CardContent>
    </Card>
  );
}

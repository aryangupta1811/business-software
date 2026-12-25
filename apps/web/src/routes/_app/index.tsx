import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../api/session';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { OwnerDashboard } from '../../dashboard/owner-dashboard';
import { StaffDashboard } from '../../dashboard/staff-dashboard';

/**
 * The home page (Module 08): the owner's dashboard, every branch added up with the switcher in the
 * top bar (#4), or a staff login's own (#10).
 */
export const Route = createFileRoute('/_app/')({
  component: Home,
  staticData: { titleKey: 'nav.home', branchPicker: true, branchPickerDefault: 'all' },
});

function Home() {
  const { t } = useTranslation();
  const session = useSession().data;
  if (session?.state === 'active') {
    return session.user.role === 'owner' ? (
      <OwnerDashboard session={session} />
    ) : (
      <StaffDashboard session={session} />
    );
  }
  // The server didn't say who is here (it is down): nothing to show yet.
  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{t('home.title')}</CardTitle>
      </CardHeader>
      <CardContent className="text-muted">{t('home.body')}</CardContent>
    </Card>
  );
}

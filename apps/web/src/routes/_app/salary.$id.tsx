import { isMonth } from '@business-software/shared';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { SalaryPersonPage } from '../../salary/person-page';

/**
 * One person's salary (P2.4 design section 8): your own is always yours; anyone else's needs
 * "See salaries", which the server checks (`05` #26).
 */
export const Route = createFileRoute('/_app/salary/$id')({
  component: PersonSalary,
  staticData: { titleKey: 'salary.person.title', permission: 'session.own' },
  validateSearch: (search: Record<string, unknown>): { month?: string } =>
    typeof search.month === 'string' && isMonth(search.month) ? { month: search.month } : {},
});

function PersonSalary() {
  const { id } = Route.useParams();
  const { month } = Route.useSearch();
  const navigate = useNavigate();
  // Another person gets a fresh page: no notice or open dialog carries over.
  return (
    <SalaryPersonPage
      key={id}
      id={id}
      month={month}
      onMonth={(next) =>
        void navigate({
          to: '/salary/$id',
          params: { id },
          search: { month: next },
          replace: true,
        })
      }
    />
  );
}

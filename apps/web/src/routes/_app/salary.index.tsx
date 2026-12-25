import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { monthOf } from '../../lib/search';
import { SalaryPage } from '../../salary/salary-page';

/** Everyone's salary for a month (P2.4 design section 8; Module 05 #18–#25). */
export const Route = createFileRoute('/_app/salary/')({
  component: Salary,
  staticData: {
    titleKey: 'nav.salary',
    permission: 'salary.view',
    branchPicker: true,
    branchPickerDefault: 'all',
  },
  validateSearch: (search: Record<string, unknown>): { month?: string | undefined } => ({
    month: monthOf(search.month),
  }),
});

function Salary() {
  const { month } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <SalaryPage
      month={month}
      onMonth={(next) => void navigate({ to: '/salary', search: { month: next }, replace: true })}
    />
  );
}

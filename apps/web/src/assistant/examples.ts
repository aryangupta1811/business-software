// The questions an empty chat starts with: only ones this person's lookups can answer.
import type { ActiveSession, Permission } from '@business-software/shared';

interface Example {
  key:
    | 'salesToday'
    | 'topItem'
    | 'topCustomer'
    | 'whoOwes'
    | 'lowStock'
    | 'onLeave'
    | 'notSold'
    | 'myDaysOff'
    | 'mySalary'
    | 'myAdvance'
    | 'diwali';
  /** What its lookup needs (P3 design section 2). */
  needs: readonly Permission[];
  /** About the person's own attendance or salary, which the owner has none of. */
  staffOnly?: true;
}

const EXAMPLES: readonly Example[] = [
  { key: 'salesToday', needs: ['dashboard.sales'] },
  { key: 'topItem', needs: ['dashboard.sales'] },
  { key: 'topCustomer', needs: ['dashboard.sales', 'customers.view'] },
  { key: 'whoOwes', needs: ['dashboard.udhaar'] },
  { key: 'lowStock', needs: ['items.view', 'stock.view'] },
  { key: 'onLeave', needs: ['attendance.view_all'] },
  { key: 'notSold', needs: ['items.view', 'stock.view'] },
  { key: 'myDaysOff', needs: [], staffOnly: true },
  { key: 'mySalary', needs: [], staffOnly: true },
  { key: 'myAdvance', needs: [], staffOnly: true },
  { key: 'diwali', needs: [] },
];
const MOST = 6;

export function examplesFor({
  user,
  permissions,
}: Pick<ActiveSession, 'user' | 'permissions'>): Example['key'][] {
  return EXAMPLES.filter(
    ({ needs, staffOnly }) =>
      needs.every((permission) => permissions.includes(permission)) &&
      (staffOnly !== true || user.role === 'staff'),
  )
    .slice(0, MOST)
    .map(({ key }) => key);
}

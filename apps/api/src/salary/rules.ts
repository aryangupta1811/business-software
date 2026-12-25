// Who may see or change whose salary (`05` #25, #26; P2.4 design section 7). The routes name the
// switch; these are the rules a switch can't say.
import { ForbiddenException } from '@nestjs/common';
import type { Caller } from '../http/session.js';

/** Nobody but the owner acts on their own salary, whatever switches they hold. */
export function refuseOwnSalary(caller: Caller, userId: string): void {
  if (caller.role !== 'owner' && caller.userId === userId) {
    throw new ForbiddenException({ code: 'own_salary' });
  }
}

/** Staff reach only the people of the branch they are logged in at, as with attendance. */
export function refuseOtherBranch(caller: Caller, homeBranchId: string | null): void {
  if (caller.role !== 'owner' && caller.branchId !== homeBranchId) {
    throw new ForbiddenException({ code: 'other_branch' });
  }
}

/** Your own salary is always yours to read; anyone else's needs the switch. */
export function refuseUnseenSalary(caller: Caller, userId: string): void {
  if (
    caller.role !== 'owner' &&
    caller.userId !== userId &&
    !caller.permissions.includes('salary.view')
  ) {
    throw new ForbiddenException({ code: 'forbidden' });
  }
}

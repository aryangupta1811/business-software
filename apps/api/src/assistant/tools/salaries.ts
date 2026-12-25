// `09` #4: pay, what is still due and advances left, from the Salary page's own reads. One's own
// finalized months are always one's own; the rest needs `salary.view` (`05` #25, #26).
import type { Database } from '@business-software/db';
import {
  addMonth,
  businessDate,
  daysInMonth,
  isMonth,
  salaryTotals,
  type SalaryPersonView,
  type SalarySlip,
} from '@business-software/shared';
import { z } from 'zod';
import type { SalaryService } from '../../salary/salary.service.js';
import {
  at,
  branchInput,
  inReadOnly,
  isMe,
  may,
  money,
  nameInput,
  NOT_STARTED,
  OWNER_IS_NOT_STAFF,
  pick,
  pickBranch,
  readSelf,
  REFUSED,
  say,
  sumOf,
  top,
} from './common.js';
import type { Lookup, LookupData } from './lookup.js';

const input = z.strictObject({
  month: z
    .string()
    .refine(isMonth, { error: 'Write a month as YYYY-MM' })
    .optional()
    .describe('YYYY-MM. Leave out for the last finished month, the one paid now.'),
  person: nameInput(
    'One staff member\'s name, or "me" for the person asking. Leave out for all staff.',
  ).optional(),
  by: z
    .enum(['pay', 'due', 'advance'])
    .optional()
    .describe('For all staff, who comes first: highest pay (default), most still due, or advance'),
  branch: branchInput.optional(),
});

const BALANCES_NOTE =
  'stillDueInAll and advanceLeft are as of now and cover every month, not only this one.';

export function salariesLookup(
  database: Database,
  salaries: SalaryService,
): Lookup<z.infer<typeof input>> {
  return {
    name: 'salaries',
    description:
      "Salaries of staff for a month: pay, what is still to be paid, and the advance each person still has to return, for one person with the slip's parts, or for all staff. For leave and lateness use attendance.",
    input,
    async run(caller, { month: asked, person, by = 'pay', branch }, now) {
      const place = await inReadOnly(database, caller, (tx) => pickBranch(tx, caller, branch));
      if ('answer' in place) return place.answer;
      const thisMonth = businessDate(now).slice(0, 7);
      const month = asked ?? addMonth(thisMonth, -1);
      const dates = { from: `${month}-01`, to: `${month}-${String(daysInMonth(month))}` };

      const seesOthers = may(caller, 'salary.view');
      const own =
        person === undefined ? null : await readSelf(database, caller, person, seesOthers);
      if (own !== null) {
        return say(
          { ...dates, name: own.name },
          ownSlip(await salaries.person(caller, own.id), month),
        );
      }
      if (!seesOthers) return REFUSED;
      if (person !== undefined && isMe(person)) return OWNER_IS_NOT_STAFF;
      const where = { ...dates, ...at(place.one) };
      if (month > thisMonth) return say(where, NOT_STARTED);

      const { people } = await salaries.month(caller, month, { branch: place.one.id });
      if (person !== undefined) {
        const found = pick(people, person);
        if ('answer' in found) return found.answer;
        const { name, slip, duePaise, advancePaise } = found.one;
        return say(
          { ...dates, name },
          { person: name, ...slipParts(slip), ...balances({ duePaise, advancePaise }) },
        );
      }
      const totals = salaryTotals(people);
      const rank = {
        pay: (row: (typeof people)[number]) => row.slip.payablePaise,
        due: (row: (typeof people)[number]) => row.duePaise,
        advance: (row: (typeof people)[number]) => row.advancePaise,
      }[by];
      const ranked = people.toSorted((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
      return say(
        { ...where, by },
        {
          payOfTheMonth: money(sumOf(people, (row) => row.slip.payablePaise)),
          stillDueInAll: money(totals.duePaise),
          peopleStillDue: totals.peopleDue,
          advancesLeft: money(totals.advancePaise),
          notFinalized: totals.toFinalize,
          ...top(ranked, ({ name, slip, duePaise, advancePaise }) => ({
            person: name,
            status: statusOf(slip),
            pay: money(slip.payablePaise),
            stillDueInAll: money(duePaise),
            advanceLeft: money(advancePaise),
          })),
          notes: [BALANCES_NOTE],
        },
      );
    },
  };
}

const statusOf = (slip: SalarySlip) => {
  if (slip.id !== null) return 'finalized';
  return slip.rate === null ? 'draft, no salary set' : 'draft, can still change';
};

const balances = ({ duePaise, advancePaise }: { duePaise: number; advancePaise: number }) => ({
  stillDueInAll: money(duePaise),
  advanceLeft: money(advancePaise),
  notes: [BALANCES_NOTE],
});

const slipParts = (slip: SalarySlip): LookupData => ({
  status: statusOf(slip),
  pay: money(slip.payablePaise),
  ...(slip.id !== null && { stillDueForThisMonth: money(slip.unpaidPaise) }),
  parts: {
    basic: money(slip.basicPaise),
    cutForAbsence: money(slip.absentPaise),
    workOnOffDays: money(slip.offDayWorkPaise),
    overtime: money(slip.overtimePaise),
    additions: money(slip.additionsPaise),
    deductions: money(slip.deductionsPaise),
    fines: money(slip.finesPaise),
    advanceTakenBack: money(slip.recoveryPaise),
    roundOff: money(slip.roundOffPaise),
  },
});

/** `05` #26: a person's own page shows finalized months only, and so does this. */
function ownSlip(view: SalaryPersonView, month: string): LookupData {
  const slip = view.slips.find((row) => row.month === month);
  return {
    person: view.name,
    ...(slip === undefined ? { status: 'this month is not finalized' } : slipParts(slip)),
    ...balances(view),
  };
}

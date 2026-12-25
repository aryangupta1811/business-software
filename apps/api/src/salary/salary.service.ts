// Salary months, advances and payments (P2.4 design; Module 05 #3, #4, #10–#27; ADR 0054). Every
// change locks the person first, then their salary account, and commits together with its ledger
// entries and its log row. A retry with the same key answers what the first one did.
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  attendanceMarks,
  desc,
  eq,
  inArray,
  lockSalaryAccount,
  moveSalary,
  recordEntry,
  salaryAccounts,
  salaryAdjustments,
  salaryEntries,
  salaryMonths,
  salaryRates,
  SalaryRuleError,
  sql,
  users,
  type Database,
  type MoveSalaryInput,
  type SalaryAccountRow,
  type SalaryEntryRow,
  type Transaction,
} from '@business-software/db';
import {
  addMonth,
  businessDate,
  dayTotals,
  daysInMonth,
  DEFAULT_RECOVERY_CAP_PERCENT,
  finalizeBlock,
  isSettlement,
  monthCounts,
  monthPay,
  payWarnings,
  salaryDays,
  salaryRateFor,
  unpaidMonths,
  type AdjustmentKind,
  type AdvanceWriteOffInput,
  type FinalizeBlock,
  type FinalizeMonthInput,
  type MarkedDay,
  type RecoveryPlan,
  type SalaryAdjustmentInput,
  type SalaryAdjustmentView,
  type SalaryDay,
  type SalaryEntryKind,
  type SalaryEntryView,
  type SalaryKind,
  type SalaryMoneyInput,
  type SalaryMonthQuery,
  type SalaryMonthView,
  type SalaryPaymentMode,
  type SalaryPersonView,
  type SalaryRate,
  type SalaryReversalInput,
  type SalaryRow,
  type SalarySlip,
  type SalarySlipPaper,
  type SalaryStanding,
} from '@business-software/shared';
import { liveHolidays } from '../attendance/holidays.service.js';
import {
  breaksOf,
  MARK,
  markedDay,
  PERSON,
  registerPerson,
  staffPerson,
  type PersonRow,
} from '../attendance/people.js';
import { CLOCK, type Clock } from '../auth/clock.js';
import { SESSION_SERVICE, type SessionService } from '../auth/session.service.js';
import { branchScope } from '../branches/scope.js';
import { DATABASE } from '../database.module.js';
import { shopOnPaper } from '../documents/shop.js';
import type { Caller } from '../http/session.js';
import { inBusiness } from '../items/conflicts.js';
import { refuseOtherBranch, refuseOwnSalary, refuseUnseenSalary } from './rules.js';

type MonthRow = typeof salaryMonths.$inferSelect;
type AdjustmentRow = typeof salaryAdjustments.$inferSelect;
type Balances = Pick<
  SalaryAccountRow,
  'advancePaise' | 'duePaise' | 'recoveryPaise' | 'recoveryCapPercent'
>;

/** Someone with no salary entry yet has no account row. */
const NO_ACCOUNT: Balances = {
  advancePaise: 0,
  duePaise: 0,
  recoveryPaise: null,
  recoveryCapPercent: DEFAULT_RECOVERY_CAP_PERCENT,
};

const MONEY_ACTIONS = {
  salary_paid: 'salary.paid',
  advance_given: 'salary.advance_given',
  advance_repaid: 'salary.advance_repaid',
} as const;

const planOf = (account: Balances): RecoveryPlan => ({
  perMonthPaise: account.recoveryPaise,
  capPercent: account.recoveryCapPercent,
});

const leftOn = (person: PersonRow) =>
  person.deactivatedAt === null ? null : businessDate(person.deactivatedAt);

function homeOf(person: PersonRow): string {
  if (person.homeBranchId === null) throw new Error('Staff row has no home branch');
  return person.homeBranchId;
}

function standingOf(person: PersonRow, account: Balances): SalaryStanding {
  return {
    userId: person.id,
    name: person.name ?? '',
    homeBranchId: homeOf(person),
    joiningDate: person.joiningDate ?? '',
    leftOn: leftOn(person),
    advancePaise: account.advancePaise,
    duePaise: account.duePaise,
    plan: planOf(account),
  };
}

function toAdjustmentView(row: AdjustmentRow): SalaryAdjustmentView {
  return {
    id: row.id,
    kind: row.kind as AdjustmentKind,
    amountPaise: row.amountPaise,
    reason: row.reason ?? '',
  };
}

function toEntryView(row: SalaryEntryRow, month: string | null): SalaryEntryView {
  return {
    id: row.id,
    kind: row.kind as SalaryEntryKind,
    advancePaise: row.advancePaise,
    duePaise: row.duePaise,
    advanceAfterPaise: row.advanceAfterPaise,
    dueAfterPaise: row.dueAfterPaise,
    month: month?.slice(0, 7) ?? null,
    mode: row.mode as SalaryPaymentMode | null,
    reason: row.reason,
    reversesEntryId: row.reversesEntryId,
    businessDate: row.businessDate,
  };
}

/** A finalized month's slip: every amount as saved, never worked out again. */
function savedSlip(
  row: MonthRow,
  adjustments: readonly AdjustmentRow[],
  unpaidPaise: number,
): SalarySlip {
  const month = row.month.slice(0, 7);
  const totals = dayTotals(row.days, row.paidLeavesPerMonth);
  const lines = {
    daysOnRegister: totals.daysOnRegister,
    absentHalfDays: totals.absentHalfDays,
    extraHalfDays: totals.extraHalfDays,
    leaveBeyondQuota: totals.leaveBeyondQuota,
    overtimeMinutes: totals.overtimeMinutes,
    daysInMonth: daysInMonth(month),
    basicPaise: row.basicPaise,
    absentPaise: row.absentPaise,
    offDayWorkPaise: row.offDayWorkPaise,
    overtimePaise: row.overtimePaise,
    additionsPaise: row.additionsPaise,
    deductionsPaise: row.deductionsPaise,
    finesPaise: row.finesPaise,
    recoveryPaise: row.recoveryPaise,
    roundOffPaise: row.roundOffPaise,
    payablePaise: row.payablePaise,
    overDeductedPaise: 0,
  };
  return {
    ...lines,
    warnings: payWarnings(lines, row.overtimeRatePaise),
    id: row.id,
    month,
    rate: { kind: row.rateKind as SalaryKind, amountPaise: row.ratePaise },
    overtimeRatePaise: row.overtimeRatePaise,
    paidLeavesPerMonth: row.paidLeavesPerMonth,
    counts: monthCounts(row.days),
    settlement: row.settlement,
    adjustments: adjustments.map(toAdjustmentView),
    advanceAfterPaise: row.advanceAfterPaise,
    unpaidPaise,
  };
}

/** A person's month as it stands: the slip, its days, and why it can't be finalized (if so). */
interface MonthState {
  person: PersonRow;
  account: Balances;
  slip: SalarySlip;
  days: SalaryDay[];
  block: FinalizeBlock | null;
}

/** What a rule of the ledger refused, as the screen's answer. */
function answerRule(error: unknown): never {
  if (error instanceof SalaryRuleError) {
    const { code, availablePaise } = error;
    switch (code) {
      case 'more_than_due':
      case 'more_than_advance':
        throw new UnprocessableEntityException({ code, availablePaise });
      case 'already_reversed':
      case 'already_used':
      case 'not_reversible':
        throw new ConflictException({ code });
    }
  }
  throw error;
}

@Injectable()
export class SalaryService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(SESSION_SERVICE) private readonly sessions: SessionService,
  ) {}

  /** Everyone with something in this month, and whoever still has a balance (`05` #4). */
  month(caller: Caller, month: string, query: SalaryMonthQuery): Promise<SalaryMonthView> {
    const branchId = branchScope(caller, query.branch, 'all');
    return inBusiness(this.database, caller, async (tx) => {
      const people = await tx
        .select(PERSON)
        .from(users)
        .where(
          and(
            eq(users.role, 'staff'),
            branchId === 'all' ? undefined : eq(users.homeBranchId, branchId),
          ),
        )
        .orderBy(asc(users.name), asc(users.id));
      const states = await this.states(tx, people, month);
      const rows = states
        .filter(
          ({ account, slip }) =>
            slip.id !== null ||
            slip.daysOnRegister > 0 ||
            slip.adjustments.length > 0 ||
            account.advancePaise > 0 ||
            account.duePaise > 0,
        )
        .map(({ person, account, slip, block }): SalaryRow => ({
          ...standingOf(person, account),
          slip,
          block,
        }));
      return { month, people: rows };
    });
  }

  /** `05` #26: your own is always yours, finalized months only; anyone else's needs the switch. */
  person(caller: Caller, id: string): Promise<SalaryPersonView> {
    refuseUnseenSalary(caller, id);
    return inBusiness(this.database, caller, async (tx) => {
      const person = await staffPerson(tx, id);
      if (id !== caller.userId) refuseOtherBranch(caller, person.homeBranchId);
      const account = (await this.accounts(tx, [id])).get(id) ?? NO_ACCOUNT;
      const months = await tx
        .select()
        .from(salaryMonths)
        .where(eq(salaryMonths.userId, id))
        .orderBy(asc(salaryMonths.month));
      const unpaid = unpaidMonths(
        months.map((row) => ({ id: row.id, amountPaise: row.payablePaise })),
        account.duePaise,
      );
      const adjustments = await this.adjustments(tx, [id]);
      const entries = await tx
        .select({ entry: salaryEntries, month: salaryMonths.month })
        .from(salaryEntries)
        .leftJoin(salaryMonths, eq(salaryMonths.id, salaryEntries.salaryMonthId))
        .where(eq(salaryEntries.userId, id))
        .orderBy(desc(salaryEntries.id));
      return {
        ...standingOf(person, account),
        slips: months.toReversed().map((row) =>
          savedSlip(
            row,
            adjustments.filter((adjustment) => adjustment.month === row.month),
            unpaid.get(row.id) ?? 0,
          ),
        ),
        entries: entries.map(({ entry, month }) => toEntryView(entry, month)),
      };
    });
  }

  /** A finalized month for its PDF (`05` #24, #25), seen by whoever may open the page it is on. */
  async slipPaper(tx: Transaction, caller: Caller, id: string): Promise<SalarySlipPaper> {
    const [row] = await tx.select().from(salaryMonths).where(eq(salaryMonths.id, id));
    if (row === undefined) throw new NotFoundException({ code: 'not_found' });
    refuseUnseenSalary(caller, row.userId);
    if (row.userId !== caller.userId) {
      refuseOtherBranch(caller, (await staffPerson(tx, row.userId)).homeBranchId);
    }
    const month = row.month.slice(0, 7);
    const saved = savedSlip(row, await this.adjustments(tx, [row.userId], month), 0);
    const slip: SalarySlipPaper['slip'] & Partial<SalarySlip> = { ...saved };
    delete slip.id;
    delete slip.unpaidPaise;
    delete slip.warnings;
    return { ...(await shopOnPaper(tx, row.branchId)), personName: row.personName, slip };
  }

  /** `05` #16: a bonus, deduction or fine, with its reason, on a month that isn't finalized. */
  addAdjustment(
    caller: Caller,
    id: string,
    input: SalaryAdjustmentInput,
  ): Promise<SalaryAdjustmentView> {
    return this.withPerson(caller, id, async (tx, person) => {
      const month = `${input.month}-01`;
      const [replay] = await tx
        .select()
        .from(salaryAdjustments)
        .where(eq(salaryAdjustments.requestKey, input.requestKey));
      if (replay !== undefined) {
        const same =
          replay.userId === id &&
          replay.month === month &&
          replay.kind === input.kind &&
          replay.amountPaise === input.amountPaise &&
          replay.reason === input.reason;
        if (!same) throw new UnprocessableEntityException({ code: 'key_reused' });
        return toAdjustmentView(replay);
      }
      const joined = person.joiningDate?.slice(0, 7) ?? '';
      if (input.month < joined || input.month > addMonth(this.today().slice(0, 7), 1)) {
        throw new BadRequestException({ code: 'invalid_body', fields: { month: 'invalid' } });
      }
      await this.refuseFinalized(tx, id, month);
      const [row] = await tx
        .insert(salaryAdjustments)
        .values({
          userId: id,
          month,
          kind: input.kind,
          amountPaise: input.amountPaise,
          reason: input.reason,
          requestKey: input.requestKey,
          createdBy: caller.userId,
        })
        .returning();
      if (row === undefined) throw new Error('No salary adjustment returned');
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.adjustment_added',
        entityType: 'user',
        entityId: id,
        branchId: homeOf(person),
        reason: input.reason,
        after: {
          adjustmentId: row.id,
          month: input.month,
          kind: input.kind,
          amountPaise: input.amountPaise,
        },
      });
      return toAdjustmentView(row);
    });
  }

  /** Takes one off before the month is finalized; it stays on record. Twice is harmless. */
  async removeAdjustment(caller: Caller, adjustmentId: string): Promise<void> {
    const found = await inBusiness(this.database, caller, async (tx) => {
      const [row] = await tx
        .select()
        .from(salaryAdjustments)
        .where(eq(salaryAdjustments.id, adjustmentId));
      if (row?.removesId !== null) throw new NotFoundException({ code: 'not_found' });
      return row;
    });
    await this.withPerson(caller, found.userId, async (tx, person) => {
      const [removed] = await tx
        .select({ id: salaryAdjustments.id })
        .from(salaryAdjustments)
        .where(eq(salaryAdjustments.removesId, adjustmentId));
      if (removed !== undefined) return;
      await this.refuseFinalized(tx, found.userId, found.month);
      await tx.insert(salaryAdjustments).values({
        userId: found.userId,
        month: found.month,
        kind: found.kind,
        amountPaise: found.amountPaise,
        removesId: adjustmentId,
        createdBy: caller.userId,
      });
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.adjustment_removed',
        entityType: 'user',
        entityId: found.userId,
        branchId: homeOf(person),
        before: {
          adjustmentId,
          month: found.month.slice(0, 7),
          kind: found.kind,
          amountPaise: found.amountPaise,
          reason: found.reason,
        },
      });
    });
  }

  /**
   * `05` #19: saves the month as it stands, takes the advance off and owes the rest to the
   * person. The pay is worked out again here; if it isn't what the screen showed, nothing is
   * saved. The person's lock keeps out every change the pay depends on (design section 5).
   */
  finalize(
    caller: Caller,
    id: string,
    month: string,
    input: FinalizeMonthInput,
  ): Promise<SalarySlip> {
    return this.withPerson(caller, id, async (tx, person) => {
      const account = await lockSalaryAccount(tx, id);
      const [replay] = await tx
        .select()
        .from(salaryMonths)
        .where(eq(salaryMonths.requestKey, input.requestKey));
      if (replay !== undefined) {
        const same =
          replay.userId === id &&
          replay.month === `${month}-01` &&
          replay.payablePaise === input.payablePaise;
        if (!same) throw new UnprocessableEntityException({ code: 'key_reused' });
        return (await this.state(tx, person, month)).slip;
      }
      const { slip, days, block } = await this.state(tx, person, month);
      if (block === 'already_finalized') throw new ConflictException({ code: block });
      if (block !== null) throw new UnprocessableEntityException({ code: block });
      if (slip.payablePaise !== input.payablePaise) {
        throw new ConflictException({ code: 'changed' });
      }
      if (slip.rate === null) throw new Error('A month without a salary is blocked');
      const branchId = homeOf(person);
      const lines = {
        basicPaise: slip.basicPaise,
        absentPaise: slip.absentPaise,
        offDayWorkPaise: slip.offDayWorkPaise,
        overtimePaise: slip.overtimePaise,
        additionsPaise: slip.additionsPaise,
        deductionsPaise: slip.deductionsPaise,
        finesPaise: slip.finesPaise,
        recoveryPaise: slip.recoveryPaise,
        roundOffPaise: slip.roundOffPaise,
        payablePaise: slip.payablePaise,
        advanceAfterPaise: account.advancePaise - slip.recoveryPaise,
      };
      const [saved] = await tx
        .insert(salaryMonths)
        .values({
          userId: id,
          branchId,
          month: `${month}-01`,
          personName: person.name ?? '',
          rateKind: slip.rate.kind,
          ratePaise: slip.rate.amountPaise,
          overtimeRatePaise: slip.overtimeRatePaise,
          paidLeavesPerMonth: slip.paidLeavesPerMonth,
          days,
          settlement: slip.settlement,
          ...lines,
          requestKey: input.requestKey,
          createdBy: caller.userId,
        })
        .returning({ id: salaryMonths.id });
      if (saved === undefined) throw new Error('No salary month returned');
      const entry = {
        userId: id,
        branchId,
        actorId: caller.userId,
        businessDate: this.today(),
        salaryMonthId: saved.id,
      };
      if (slip.recoveryPaise > 0) {
        await moveSalary(tx, {
          ...entry,
          kind: 'advance_recovered',
          amountPaise: slip.recoveryPaise,
        });
      }
      if (slip.payablePaise > 0) {
        await moveSalary(tx, { ...entry, kind: 'salary_earned', amountPaise: slip.payablePaise });
      }
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.month_finalized',
        entityType: 'user',
        entityId: id,
        branchId,
        after: { salaryMonthId: saved.id, month, settlement: slip.settlement, ...lines },
      });
      return (await this.state(tx, person, month)).slip;
    });
  }

  /** `05` #20, #23: a salary paid, an advance given, or money of it paid back. */
  moveMoney(
    caller: Caller,
    id: string,
    kind: keyof typeof MONEY_ACTIONS,
    input: SalaryMoneyInput,
  ): Promise<SalaryEntryView> {
    const { amountPaise, mode, requestKey } = input;
    return this.withPerson(caller, id, async (tx, person) => {
      const replay = await this.replay(
        tx,
        requestKey,
        (row) =>
          row.userId === id &&
          row.kind === kind &&
          Math.abs(row.advancePaise + row.duePaise) === amountPaise &&
          row.mode === mode,
      );
      if (replay !== null) return replay;
      const row = await this.move(tx, caller, person, { kind, amountPaise, mode, requestKey });
      await recordEntry(tx, {
        actorId: caller.userId,
        action: MONEY_ACTIONS[kind],
        entityType: 'user',
        entityId: id,
        branchId: row.branchId,
        after: {
          entryId: row.id,
          amountPaise,
          mode,
          advanceAfterPaise: row.advanceAfterPaise,
          dueAfterPaise: row.dueAfterPaise,
        },
      });
      return toEntryView(row, null);
    });
  }

  /** `05` #21: how much comes off each month, and the most a month's recovery may take. */
  setRecovery(caller: Caller, id: string, input: RecoveryPlan): Promise<RecoveryPlan> {
    return this.withPerson(caller, id, async (tx, person) => {
      const before = planOf(await lockSalaryAccount(tx, id));
      if (before.perMonthPaise === input.perMonthPaise && before.capPercent === input.capPercent) {
        return before;
      }
      await tx
        .update(salaryAccounts)
        .set({
          recoveryPaise: input.perMonthPaise,
          recoveryCapPercent: input.capPercent,
          updatedAt: this.clock.now(),
        })
        .where(eq(salaryAccounts.userId, id));
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.recovery_changed',
        entityType: 'user',
        entityId: id,
        branchId: homeOf(person),
        before: { ...before },
        after: { ...input },
      });
      return input;
    });
  }

  /** `05` #4: an advance that will never come back. Needs the owner's password and a reason. */
  async writeOff(
    caller: Caller,
    id: string,
    input: AdvanceWriteOffInput,
  ): Promise<SalaryEntryView> {
    await this.sessions.requireOwnerPassword(caller, input.ownerPassword);
    const { amountPaise, reason, requestKey } = input;
    return this.withPerson(caller, id, async (tx, person) => {
      const replay = await this.replay(
        tx,
        requestKey,
        (row) =>
          row.userId === id &&
          row.kind === 'advance_written_off' &&
          row.advancePaise === -amountPaise &&
          row.reason === reason,
      );
      if (replay !== null) return replay;
      const row = await this.move(tx, caller, person, {
        kind: 'advance_written_off',
        amountPaise,
        reason,
        requestKey,
      });
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.advance_written_off',
        entityType: 'user',
        entityId: id,
        branchId: row.branchId,
        reason,
        after: { entryId: row.id, amountPaise, advanceAfterPaise: row.advanceAfterPaise },
      });
      return toEntryView(row, null);
    });
  }

  /** A payment or an advance typed by mistake: the entry stays, and a new one takes it back. */
  async reverse(
    caller: Caller,
    entryId: string,
    input: SalaryReversalInput,
  ): Promise<SalaryEntryView> {
    await this.sessions.requireOwnerPassword(caller, input.ownerPassword);
    const { reason, requestKey } = input;
    const found = await inBusiness(this.database, caller, async (tx) => {
      const [row] = await tx.select().from(salaryEntries).where(eq(salaryEntries.id, entryId));
      if (row === undefined) throw new NotFoundException({ code: 'not_found' });
      return row;
    });
    return this.withPerson(caller, found.userId, async (tx, person) => {
      const replay = await this.replay(
        tx,
        requestKey,
        (row) => row.reversesEntryId === entryId && row.reason === reason,
      );
      if (replay !== null) return replay;
      const row = await this.move(tx, caller, person, {
        kind: 'reversal',
        reversesEntryId: entryId,
        reason,
        requestKey,
      });
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'salary.entry_reversed',
        entityType: 'user',
        entityId: found.userId,
        branchId: row.branchId,
        reason,
        after: {
          entryId: row.id,
          reversesEntryId: entryId,
          kind: found.kind,
          advancePaise: row.advancePaise,
          duePaise: row.duePaise,
          advanceAfterPaise: row.advanceAfterPaise,
          dueAfterPaise: row.dueAfterPaise,
        },
      });
      return toEntryView(row, null);
    });
  }

  // ---------------------------------------------------------------------------------------

  private today(): string {
    return businessDate(this.clock.now());
  }

  /** `work` with the person locked, if the caller may act on their salary. */
  private withPerson<T>(
    caller: Caller,
    id: string,
    work: (tx: Transaction, person: PersonRow) => Promise<T>,
  ): Promise<T> {
    refuseOwnSalary(caller, id);
    return inBusiness(this.database, caller, async (tx) => {
      const person = await staffPerson(tx, id, true);
      refuseOtherBranch(caller, person.homeBranchId);
      return work(tx, person);
    });
  }

  private async refuseFinalized(tx: Transaction, userId: string, month: string): Promise<void> {
    const [row] = await tx
      .select({ id: salaryMonths.id })
      .from(salaryMonths)
      .where(and(eq(salaryMonths.userId, userId), eq(salaryMonths.month, month)));
    if (row !== undefined) throw new ConflictException({ code: 'month_finalized' });
  }

  /** The entry a request key already made (ADR 0007 rule 7), if it is the same request. */
  private async replay(
    tx: Transaction,
    requestKey: string,
    same: (row: SalaryEntryRow) => boolean,
  ): Promise<SalaryEntryView | null> {
    const [row] = await tx
      .select()
      .from(salaryEntries)
      .where(eq(salaryEntries.requestKey, requestKey));
    if (row === undefined) return null;
    if (!same(row)) throw new UnprocessableEntityException({ code: 'key_reused' });
    return toEntryView(row, null);
  }

  /** One ledger entry at the person's home branch, on today's business day. */
  private async move(
    tx: Transaction,
    caller: Caller,
    person: PersonRow,
    entry: NewEntry,
  ): Promise<SalaryEntryRow> {
    try {
      return await moveSalary(tx, {
        userId: person.id,
        branchId: homeOf(person),
        actorId: caller.userId,
        businessDate: this.today(),
        ...entry,
      });
    } catch (error) {
      return answerRule(error);
    }
  }

  private async accounts(tx: Transaction, ids: string[]): Promise<Map<string, SalaryAccountRow>> {
    const rows = await tx.select().from(salaryAccounts).where(inArray(salaryAccounts.userId, ids));
    return new Map(rows.map((row) => [row.userId, row]));
  }

  /** The adjustments that still stand, oldest first; of one month if it is given. */
  private async adjustments(
    tx: Transaction,
    ids: string[],
    month?: string,
  ): Promise<AdjustmentRow[]> {
    const rows = await tx
      .select()
      .from(salaryAdjustments)
      .where(
        and(
          inArray(salaryAdjustments.userId, ids),
          month === undefined ? undefined : eq(salaryAdjustments.month, `${month}-01`),
        ),
      )
      .orderBy(asc(salaryAdjustments.id));
    const removed = new Set(rows.map((row) => row.removesId));
    return rows.filter((row) => row.removesId === null && !removed.has(row.id));
  }

  private async state(tx: Transaction, person: PersonRow, month: string): Promise<MonthState> {
    const [state] = await this.states(tx, [person], month);
    if (state === undefined) throw new Error('One person has one month');
    return state;
  }

  /** Each person's month, finalized or worked out from what is saved now. */
  private async states(
    tx: Transaction,
    people: readonly PersonRow[],
    month: string,
  ): Promise<MonthState[]> {
    const ids = people.map((person) => person.id);
    if (ids.length === 0) return [];
    const today = this.today();
    const [first, last] = [`${month}-01`, `${month}-${String(daysInMonth(month))}`];
    const accounts = await this.accounts(tx, ids);
    const adjustments = await this.adjustments(tx, ids, month);
    const breaks = await breaksOf(tx, ids);
    const holidays = await liveHolidays(tx, first, last);
    const saved = await tx
      .select()
      .from(salaryMonths)
      .where(and(inArray(salaryMonths.userId, ids), eq(salaryMonths.month, first)));
    // Every finalized month's pay says which of them is still unpaid.
    const pays = await tx
      .select({
        id: salaryMonths.id,
        userId: salaryMonths.userId,
        amountPaise: salaryMonths.payablePaise,
      })
      .from(salaryMonths)
      .where(inArray(salaryMonths.userId, ids))
      .orderBy(asc(salaryMonths.month));
    const marks = await tx
      .select(MARK)
      .from(attendanceMarks)
      .where(
        and(
          inArray(attendanceMarks.userId, ids),
          sql`${attendanceMarks.date} between ${first} and ${last}`,
        ),
      );
    const rates = await tx
      .select()
      .from(salaryRates)
      .where(inArray(salaryRates.userId, ids))
      .orderBy(asc(salaryRates.createdAt), asc(salaryRates.id));

    return people.map((person): MonthState => {
      const own = <Row extends { userId: string }>(rows: readonly Row[]) =>
        rows.filter((row) => row.userId === person.id);
      const account = accounts.get(person.id) ?? NO_ACCOUNT;
      const adjusted = own(adjustments);
      const [finalized] = own(saved);
      if (finalized !== undefined) {
        const unpaid = unpaidMonths(own(pays), account.duePaise).get(finalized.id) ?? 0;
        return {
          person,
          account,
          slip: savedSlip(finalized, adjusted, unpaid),
          days: finalized.days,
          block: 'already_finalized',
        };
      }
      const marked = new Map<string, MarkedDay>();
      for (const mark of own(marks)) {
        const day = markedDay(mark);
        if (day !== null) marked.set(mark.date, day);
      }
      const days = salaryDays(
        registerPerson(person, breaks.get(person.id) ?? []),
        month,
        holidays,
        marked,
        today,
      );
      const rate = salaryRateFor(
        own(rates).map((row): SalaryRate => ({ ...row, kind: row.kind as SalaryKind })),
        month,
      );
      const settlement = isSettlement(month, leftOn(person));
      const pay = monthPay({
        month,
        days,
        // With no salary set the month can't be finalized; its additions still show.
        rate: rate ?? { kind: 'monthly', amountPaise: 0 },
        overtimeRatePaise: person.overtimeRatePaise,
        paidLeavesPerMonth: person.paidLeavesPerMonth,
        adjustments: adjusted.map(toAdjustmentView),
        advancePaise: account.advancePaise,
        plan: planOf(account),
        settlement,
      });
      return {
        person,
        account,
        days,
        slip: {
          ...pay,
          id: null,
          month,
          rate: rate === null ? null : { kind: rate.kind, amountPaise: rate.amountPaise },
          overtimeRatePaise: person.overtimeRatePaise,
          paidLeavesPerMonth: person.paidLeavesPerMonth,
          counts: monthCounts(days),
          settlement,
          adjustments: adjusted.map(toAdjustmentView),
          advanceAfterPaise: account.advancePaise - pay.recoveryPaise,
          unpaidPaise: 0,
        },
        block: finalizeBlock({
          month,
          today,
          leftOn: leftOn(person),
          finalized: false,
          hasRate: rate !== null,
          hasAdjustments: adjusted.length > 0,
          daysOnRegister: days.length,
          overDeductedPaise: pay.overDeductedPaise,
        }),
      };
    });
  }
}

/** What `move` fills in for every kind of entry. */
type EntryBase = 'userId' | 'branchId' | 'actorId' | 'businessDate';
type NewEntry = MoveSalaryInput extends infer Input
  ? Input extends MoveSalaryInput
    ? Omit<Input, EntryBase>
    : never
  : never;

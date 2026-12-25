import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  billCancellations,
  billLines,
  billPayments,
  bills,
  eq,
  lockBill,
  moveStock,
  moveUdhaar,
  recordEntry,
  type Database,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  cancelBlock,
  type BillCancellationView,
  type CancelBillInput,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { brokenUniqueKey, inBusiness } from '../items/conflicts.js';
import { billsVisibleTo, cancellationOf, creditNotesOf } from './bills-read.service.js';

/**
 * Cancelling a bill on its own day (P1.16; `02` #13, #35, #36; ADR 0051): one transaction that
 * writes the cancellation, brings the stock back, takes the bill's udhaar and advance off the
 * customer's account and logs it. The bill itself is never touched.
 */
@Injectable()
export class CancelBillService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async cancel(
    caller: Caller,
    billId: string,
    input: CancelBillInput,
  ): Promise<BillCancellationView> {
    try {
      return await inBusiness(this.database, caller, (tx) => this.once(tx, caller, billId, input));
    } catch (error) {
      // Two bills sent with one key at the same moment: each holds only its own bill's lock, so
      // the key's unique index is what stops the second.
      if (brokenUniqueKey(error) === 'bill_cancellations_request_key_unique') {
        throw new UnprocessableEntityException({ code: 'key_reused' });
      }
      throw error;
    }
  }

  private async once(
    tx: Transaction,
    caller: Caller,
    billId: string,
    { requestKey, reason }: CancelBillInput,
  ): Promise<BillCancellationView> {
    const [bill] = await tx
      .select({
        number: bills.number,
        branchId: bills.branchId,
        businessDate: bills.businessDate,
        customerId: bills.customerId,
        grandTotalPaise: bills.grandTotalPaise,
      })
      .from(bills)
      .where(and(eq(bills.id, billId), billsVisibleTo(caller)));
    if (bill === undefined) throw new NotFoundException({ code: 'not_found' });

    // Whoever else is cancelling or returning this bill finishes first; only then is it worth looking.
    await lockBill(tx, billId);
    const [replayed] = await tx
      .select({ billId: billCancellations.billId })
      .from(billCancellations)
      .where(eq(billCancellations.requestKey, requestKey));
    if (replayed !== undefined && replayed.billId !== billId) {
      throw new UnprocessableEntityException({ code: 'key_reused' });
    }
    const payments = await tx
      .select({ mode: billPayments.mode, amountPaise: billPayments.amountPaise })
      .from(billPayments)
      .where(eq(billPayments.billId, billId));
    const done = await cancellationOf(tx, billId, payments);
    if (replayed !== undefined && done !== null) return done;

    const now = this.clock.now();
    const today = businessDate(now);
    const block = cancelBlock({
      cancelled: done !== null,
      hasCreditNotes: (await creditNotesOf(tx, billId)).length > 0,
      billDate: bill.businessDate,
      today,
      sameBranch: bill.branchId === caller.branchId,
    });
    if (block !== null) throw new ConflictException({ code: block });

    await tx.insert(billCancellations).values({
      billId,
      branchId: bill.branchId,
      businessDate: today,
      requestKey,
      reason,
      createdBy: caller.userId,
      createdAt: now,
    });
    const cancellation = await cancellationOf(tx, billId, payments);
    if (cancellation === null) throw new Error('No cancellation row returned');
    const { udhaarPaise, advancePaise } = cancellation;

    const who = { branchId: bill.branchId, actorId: caller.userId, businessDate: today, billId };
    // Each line at the cost it left at, so the profit is undone exactly. A service took no stock.
    const lines = await tx
      .select({
        itemId: billLines.itemId,
        stockQuantity: billLines.stockQuantity,
        unitCost: billLines.unitCost,
      })
      .from(billLines)
      .where(eq(billLines.billId, billId))
      .orderBy(asc(billLines.lineNo));
    await moveStock(tx, {
      ...who,
      belowZero: 'warn',
      lines: lines.flatMap(({ itemId, stockQuantity, unitCost }) =>
        stockQuantity === null
          ? []
          : [{ itemId, kind: 'sale_cancelled' as const, quantity: stockQuantity, unitCost }],
      ),
    });
    // The customer's account last, as in a sale (ADR 0050). Below zero is an advance (`03` #6).
    if (bill.customerId !== null && udhaarPaise + advancePaise > 0) {
      await moveUdhaar(tx, {
        ...who,
        customerId: bill.customerId,
        kind: 'bill_cancelled',
        amountPaise: -(udhaarPaise + advancePaise),
      });
    }
    await recordEntry(tx, {
      actorId: caller.userId,
      action: 'bill.cancelled',
      entityType: 'bill',
      entityId: billId,
      branchId: bill.branchId,
      reason,
      after: {
        number: bill.number,
        businessDate: bill.businessDate,
        grandTotalPaise: bill.grandTotalPaise,
        udhaarPaise,
        advancePaise,
      },
    });
    return cancellation;
  }
}

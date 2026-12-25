import { createHash } from 'node:crypto';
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
  branches,
  businesses,
  creditNoteLines,
  creditNoteRefunds,
  creditNotes,
  eq,
  lockBill,
  lockUdhaarAccount,
  moveStock,
  moveUdhaar,
  recordEntry,
  sql,
  takeCreditNoteSequence,
  udhaarAccounts,
  users,
  type Database,
  type StockLine,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  creditNoteBlock,
  creditNoteNumber,
  financialYear,
  priceCreditNote,
  refundSplit,
  returnQuantityProblem,
  type BillBuyerView,
  type BillDocument,
  type BillLanguage,
  type BillSellerView,
  type CreditNoteDraft,
  type CreditNoteView,
  type RefundMode,
  type ReprintView,
  type ReturnOptionsView,
  type ReturnReason,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { brokenUniqueKey, inBusiness } from '../items/conflicts.js';
import { billsVisibleTo } from './bills-read.service.js';
import { labelNow } from './invoice-labels.js';

/** A retry must be the same request, for the same bill, to get the credit note back. */
function hashOf(billId: string, draft: CreditNoteDraft): string {
  return createHash('sha256').update(JSON.stringify({ billId, draft })).digest('hex');
}

/**
 * Returns and credit notes (P1.16 PR 2, design
 * `docs/plans/2026-12-25-p1.16-cancel-and-returns-design.md`; `02` #15, #37-#42; ADR 0051): one
 * transaction that writes the credit note, brings the goods back, takes the refund off the
 * customer's udhaar and logs it. The bill is never touched, and every amount is
 * `priceCreditNote`'s share of what the bill saved.
 */
@Injectable()
export class CreditNotesService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** What the Return items box opens with. */
  options(caller: Caller, billId: string): Promise<ReturnOptionsView> {
    return inBusiness(this.database, caller, async (tx) => {
      const { bill, block, lines, ...udhaar } = await this.returnable(tx, caller, billId);
      const [account] =
        bill.customerId === null
          ? []
          : await tx
              .select({ balancePaise: udhaarAccounts.balancePaise })
              .from(udhaarAccounts)
              .where(eq(udhaarAccounts.customerId, bill.customerId));
      return {
        billId,
        billNumber: bill.number,
        block,
        // Named one by one: the bill line's cost stays on the server.
        lines: lines.map((line) => ({
          lineNo: line.lineNo,
          itemName: line.itemName,
          itemHindiName: line.itemHindiName,
          unit: line.unit,
          quantityThousandths: line.quantityThousandths,
          returnedThousandths: line.returnedThousandths,
          stockQuantity: line.stockQuantity,
          taxablePaise: line.taxablePaise,
          cgstPaise: line.cgstPaise,
          sgstPaise: line.sgstPaise,
          igstPaise: line.igstPaise,
        })),
        ...udhaar,
        balancePaise: account?.balancePaise ?? 0,
        hasCustomer: bill.customerId !== null,
      };
    });
  }

  async create(caller: Caller, billId: string, draft: CreditNoteDraft): Promise<CreditNoteView> {
    try {
      return await inBusiness(this.database, caller, (tx) => this.once(tx, caller, billId, draft));
    } catch (error) {
      // Two bills sent with one key at the same moment: each holds only its own bill's lock, so
      // the key's unique index is what stops the second.
      if (brokenUniqueKey(error) === 'credit_notes_request_key_unique') {
        throw new UnprocessableEntityException({ code: 'key_reused' });
      }
      throw error;
    }
  }

  /** One credit note, as the printout draws it. */
  one(caller: Caller, id: string): Promise<CreditNoteView> {
    return inBusiness(this.database, caller, (tx) => this.view(tx, caller, id));
  }

  /** Logs that a credit note was printed again and says when, as for a bill (`02` #32, #33). */
  reprint(caller: Caller, id: string): Promise<ReprintView> {
    return inBusiness(this.database, caller, async (tx) => {
      const { number } = await this.view(tx, caller, id);
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'credit_note.reprinted',
        entityType: 'credit_note',
        entityId: id,
        branchId: caller.branchId,
        after: { number },
      });
      return { reprintedAt: this.clock.now().toISOString() };
    });
  }

  private async once(
    tx: Transaction,
    caller: Caller,
    billId: string,
    draft: CreditNoteDraft,
  ): Promise<CreditNoteView> {
    // Whoever else is returning or cancelling this bill finishes first, a copy of this request
    // included; only then is it worth looking at what is left.
    await lockBill(tx, billId);
    const requestHash = hashOf(billId, draft);
    const [replayed] = await tx
      .select({
        id: creditNotes.id,
        branchId: creditNotes.branchId,
        requestHash: creditNotes.requestHash,
      })
      .from(creditNotes)
      .where(eq(creditNotes.requestKey, draft.requestKey));
    if (replayed !== undefined) {
      if (replayed.requestHash !== requestHash || replayed.branchId !== caller.branchId) {
        throw new UnprocessableEntityException({ code: 'key_reused' });
      }
      return this.view(tx, caller, replayed.id);
    }

    const { bill, block, lines, ...udhaar } = await this.returnable(tx, caller, billId);
    if (block !== null) throw new ConflictException({ code: block });
    const returning = draft.lines.map((asked) => {
      const line = lines.find(({ lineNo }) => lineNo === asked.lineNo);
      if (line === undefined) {
        throw new UnprocessableEntityException({ code: 'unknown_line', lineNo: asked.lineNo });
      }
      return { line, asked, left: line.quantityThousandths - line.returnedThousandths };
    });
    const short = returning.filter(({ asked, left }) => asked.quantityThousandths > left);
    if (short.length > 0) {
      throw new ConflictException({
        code: 'quantity_changed',
        lines: short.map(({ line, left }) => ({ lineNo: line.lineNo, leftThousandths: left })),
      });
    }
    for (const { line, asked } of returning) {
      const reason = returnQuantityProblem(line.unit, asked.quantityThousandths);
      if (reason !== null) {
        throw new UnprocessableEntityException({
          code: 'invalid_quantity',
          lineNo: line.lineNo,
          reason,
        });
      }
    }
    const priced = priceCreditNote(
      lines,
      new Map(draft.lines.map((line) => [line.lineNo, line.quantityThousandths])),
    );
    if (priced.refundPaise !== draft.shownRefundPaise) {
      throw new ConflictException({ code: 'refund_changed', refundPaise: priced.refundPaise });
    }

    // The number, then stock, then the customer's account: ADR 0051's order, so a return and a
    // sale can never wait on each other. A refusal further down gives the number back.
    const now = this.clock.now();
    const today = businessDate(now);
    const year = financialYear(today);
    const [selling] = await tx
      .select({ prefix: businesses.invoicePrefix, branchCode: branches.code })
      .from(branches)
      .innerJoin(businesses, eq(businesses.id, branches.businessId))
      .where(eq(branches.id, bill.branchId));
    if (selling === undefined) throw new Error("The bill's branch is missing");
    const label = await labelNow(tx, selling);
    const sequence = await takeCreditNoteSequence(tx, {
      branchId: bill.branchId,
      financialYear: year,
    });
    const number = creditNoteNumber({ label, financialYear: year, sequence });
    const [saved] = await tx
      .insert(creditNotes)
      .values({
        billId,
        branchId: bill.branchId,
        requestKey: draft.requestKey,
        requestHash,
        financialYear: year,
        sequence,
        number,
        businessDate: today,
        reason: draft.reason,
        note: draft.note,
        taxablePaise: priced.taxablePaise,
        cgstPaise: priced.cgstPaise,
        sgstPaise: priced.sgstPaise,
        igstPaise: priced.igstPaise,
        totalPaise: priced.totalPaise,
        roundOffPaise: priced.roundOffPaise,
        refundPaise: priced.refundPaise,
        createdBy: caller.userId,
        createdAt: now,
      })
      .returning({ id: creditNotes.id });
    if (saved === undefined) throw new Error('No credit note row returned');
    const creditNoteId = saved.id;
    const back = priced.lines.map(({ lineNo, ...amounts }) => {
      const found = returning.find(({ line }) => line.lineNo === lineNo);
      if (found === undefined) throw new Error(`Line ${String(lineNo)} not checked`);
      return { ...amounts, line: found.line, toShelf: found.asked.toShelf };
    });
    await tx.insert(creditNoteLines).values(
      back.map(({ line, toShelf, stockQuantity, ...amounts }) => ({
        ...amounts,
        creditNoteId,
        billLineId: line.id,
        stockQuantity,
        toShelf: stockQuantity === null ? null : toShelf,
        createdAt: now,
      })),
    );

    const who = { branchId: bill.branchId, actorId: caller.userId, businessDate: today };
    await moveStock(tx, {
      ...who,
      creditNoteId,
      // A damaged return leaves the shelf as it was, even one that is already below zero.
      belowZero: 'warn',
      lines: back.flatMap(({ line: { itemId, unitCost }, stockQuantity, toShelf }): StockLine[] => {
        // A service has no stock, and a very small part of a pack can round to none.
        if (stockQuantity === null || stockQuantity === 0) return [];
        const returned = {
          itemId,
          kind: 'sale_return',
          quantity: stockQuantity,
          unitCost,
        } as const;
        if (toShelf) return [returned];
        return [
          returned,
          {
            itemId,
            kind: 'adjustment',
            quantity: -stockQuantity,
            reason: 'damaged',
            note: number,
          },
        ];
      }),
    });

    // Decided on the balance now locked: a payment since the box opened moves some of the refund
    // from udhaar to cash (`02` #38).
    const { customerId } = bill;
    const { udhaarPaise, restPaise } = refundSplit({
      refundPaise: priced.refundPaise,
      ...udhaar,
      balancePaise:
        customerId !== null && udhaar.billUdhaarPaise > udhaar.creditedUdhaarPaise
          ? await lockUdhaarAccount(tx, customerId)
          : 0,
    });
    const refunds: { mode: RefundMode; amountPaise: number; reference: string | null }[] = [];
    if (udhaarPaise > 0) {
      refunds.push({ mode: 'udhaar', amountPaise: udhaarPaise, reference: null });
    }
    if (restPaise > 0) {
      if (draft.restMode === null) {
        throw new UnprocessableEntityException({ code: 'rest_mode_required' });
      }
      if (draft.restMode === 'advance' && customerId === null) {
        throw new UnprocessableEntityException({ code: 'customer_required' });
      }
      refunds.push({ mode: draft.restMode, amountPaise: restPaise, reference: draft.reference });
    }
    if (refunds.length > 0) {
      await tx
        .insert(creditNoteRefunds)
        .values(refunds.map((refund) => ({ ...refund, creditNoteId, createdAt: now })));
    }
    const offAccountPaise = refunds
      .filter(({ mode }) => mode === 'udhaar' || mode === 'advance')
      .reduce((sum, { amountPaise }) => sum + amountPaise, 0);
    if (customerId !== null && offAccountPaise > 0) {
      await moveUdhaar(tx, {
        ...who,
        customerId,
        billId,
        creditNoteId,
        kind: 'credit_note',
        amountPaise: -offAccountPaise,
      });
    }
    await recordEntry(tx, {
      actorId: caller.userId,
      action: 'credit_note.created',
      entityType: 'credit_note',
      entityId: creditNoteId,
      branchId: bill.branchId,
      reason: draft.reason,
      after: {
        number,
        billId,
        billNumber: bill.number,
        businessDate: today,
        lineCount: back.length,
        taxablePaise: priced.taxablePaise,
        refundPaise: priced.refundPaise,
        refunds,
        note: draft.note,
      },
    });
    return this.view(tx, caller, creditNoteId);
  }

  /**
   * A bill the caller may open, what has come back of it so far, and why no more can. Inside
   * `once` it is read after `lockBill`, so nobody changes the answer before the credit note is saved.
   */
  private async returnable(tx: Transaction, caller: Caller, billId: string) {
    const [bill] = await tx
      .select({
        number: bills.number,
        document: bills.document,
        branchId: bills.branchId,
        businessDate: bills.businessDate,
        customerId: bills.customerId,
      })
      .from(bills)
      .where(and(eq(bills.id, billId), billsVisibleTo(caller)));
    if (bill === undefined) throw new NotFoundException({ code: 'not_found' });
    const returned = await tx
      .select({
        billLineId: creditNoteLines.billLineId,
        quantity: sql`sum(${creditNoteLines.quantityThousandths})`.mapWith(Number),
      })
      .from(creditNoteLines)
      .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
      .where(eq(creditNotes.billId, billId))
      .groupBy(creditNoteLines.billLineId);
    const stored = await tx
      .select({
        id: billLines.id,
        itemId: billLines.itemId,
        unitCost: billLines.unitCost,
        lineNo: billLines.lineNo,
        itemName: billLines.itemName,
        itemHindiName: billLines.itemHindiName,
        unit: billLines.unit,
        quantityThousandths: billLines.quantityThousandths,
        stockQuantity: billLines.stockQuantity,
        taxablePaise: billLines.taxablePaise,
        cgstPaise: billLines.cgstPaise,
        sgstPaise: billLines.sgstPaise,
        igstPaise: billLines.igstPaise,
      })
      .from(billLines)
      .where(eq(billLines.billId, billId))
      .orderBy(asc(billLines.lineNo));
    const lines = stored.map((line) => ({
      ...line,
      returnedThousandths: returned.find((row) => row.billLineId === line.id)?.quantity ?? 0,
    }));
    const [cancellation] = await tx
      .select({ id: billCancellations.id })
      .from(billCancellations)
      .where(eq(billCancellations.billId, billId));
    const [given] = await tx
      .select({ paise: sql`coalesce(sum(${billPayments.amountPaise}), 0)`.mapWith(Number) })
      .from(billPayments)
      .where(and(eq(billPayments.billId, billId), eq(billPayments.mode, 'udhaar')));
    const [credited] = await tx
      .select({ paise: sql`coalesce(sum(${creditNoteRefunds.amountPaise}), 0)`.mapWith(Number) })
      .from(creditNoteRefunds)
      .innerJoin(creditNotes, eq(creditNotes.id, creditNoteRefunds.creditNoteId))
      .where(and(eq(creditNotes.billId, billId), eq(creditNoteRefunds.mode, 'udhaar')));
    return {
      bill,
      lines,
      block: creditNoteBlock({
        cancelled: cancellation !== undefined,
        sameBranch: bill.branchId === caller.branchId,
        allReturned: lines.every((line) => line.returnedThousandths === line.quantityThousandths),
        document: bill.document as BillDocument,
        billDate: bill.businessDate,
        today: businessDate(this.clock.now()),
      }),
      billUdhaarPaise: given?.paise ?? 0,
      creditedUdhaarPaise: credited?.paise ?? 0,
    };
  }

  /**
   * Read back from what was stored, so a retry, a reprint and a PDF get the same; `404` if this
   * login may not open its bill.
   */
  async view(tx: Transaction, caller: Caller, id: string): Promise<CreditNoteView> {
    const [row] = await tx
      .select({
        note: creditNotes,
        bill: bills,
        cashierName: sql<string | null>`coalesce(${users.name}, ${users.username})`,
        language: businesses.billLanguage,
        footerNote: businesses.billFooterNote,
      })
      .from(creditNotes)
      .innerJoin(bills, eq(bills.id, creditNotes.billId))
      .innerJoin(users, eq(users.id, creditNotes.createdBy))
      .innerJoin(businesses, eq(businesses.id, creditNotes.businessId))
      .where(and(eq(creditNotes.id, id), billsVisibleTo(caller)));
    if (row === undefined) throw new NotFoundException({ code: 'not_found' });
    const { note, bill } = row;
    const lines = await tx
      .select({
        lineNo: billLines.lineNo,
        itemName: billLines.itemName,
        itemHindiName: billLines.itemHindiName,
        unit: billLines.unit,
        hsn: billLines.hsn,
        rateBasisPoints: billLines.rateBasisPoints,
        quantityThousandths: creditNoteLines.quantityThousandths,
        taxablePaise: creditNoteLines.taxablePaise,
        cgstPaise: creditNoteLines.cgstPaise,
        sgstPaise: creditNoteLines.sgstPaise,
        igstPaise: creditNoteLines.igstPaise,
        totalPaise: creditNoteLines.totalPaise,
      })
      .from(creditNoteLines)
      .innerJoin(billLines, eq(billLines.id, creditNoteLines.billLineId))
      .where(eq(creditNoteLines.creditNoteId, id))
      .orderBy(asc(billLines.lineNo));
    const refunds = await tx
      .select({
        mode: creditNoteRefunds.mode,
        amountPaise: creditNoteRefunds.amountPaise,
        reference: creditNoteRefunds.reference,
      })
      .from(creditNoteRefunds)
      .where(eq(creditNoteRefunds.creditNoteId, id))
      .orderBy(asc(creditNoteRefunds.id));
    return {
      id: note.id,
      number: note.number,
      billId: bill.id,
      billNumber: bill.number,
      billDate: bill.businessDate,
      document: bill.document as BillDocument,
      businessDate: note.businessDate,
      createdAt: note.createdAt.toISOString(),
      cashierName: row.cashierName,
      seller: bill.seller as BillSellerView,
      buyer: bill.buyer as BillBuyerView | null,
      tax: bill.tax as CreditNoteView['tax'],
      placeOfSupplyStateCode: bill.placeOfSupplyStateCode,
      reason: note.reason as ReturnReason,
      note: note.note,
      lines,
      taxablePaise: note.taxablePaise,
      cgstPaise: note.cgstPaise,
      sgstPaise: note.sgstPaise,
      igstPaise: note.igstPaise,
      totalPaise: note.totalPaise,
      roundOffPaise: note.roundOffPaise,
      refundPaise: note.refundPaise,
      refunds: refunds.map((refund) => ({ ...refund, mode: refund.mode as RefundMode })),
      language: row.language as BillLanguage,
      footerNote: row.footerNote,
    };
  }
}

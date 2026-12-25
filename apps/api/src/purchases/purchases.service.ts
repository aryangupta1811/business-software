import { createHash } from 'node:crypto';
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
  branches,
  businesses,
  eq,
  inArray,
  isNull,
  items,
  itemUnits,
  moveStock,
  or,
  purchaseCancellations,
  purchaseLines,
  purchasePayments,
  purchases,
  recordEntry,
  sql,
  units,
  type Database,
  type Transaction,
} from '@business-software/db';
import {
  addDays,
  BillError,
  businessDate,
  financialYear,
  MAX_PAISE,
  newPriceProblems,
  pricePurchase,
  purchaseTaxKind,
  stockQuantity,
  stockQuantityProblem,
  type BuiltInUnit,
  type FieldErrors,
  type PricedPurchase,
  type PurchaseDraft,
  type PurchaseInput,
  type PurchaseView,
  type TaxScheme,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { brokenUniqueKey, changes, inBusiness } from '../items/conflicts.js';
import { purchaseView } from './purchases-read.service.js';
import { lockSupplier } from './suppliers.service.js';

type ItemRecord = typeof items.$inferSelect;
interface Pack {
  id: string;
  itemId: string;
  unitCode: BuiltInUnit | null;
  unitName: string | null;
  size: number;
  sellingPrice: number | null;
  mrp: number | null;
  boughtAsPack: boolean;
}

/** As in items: far above any stock, far below 2^53. */
const MAX_STOCK_THOUSANDTHS = 1_000_000_000_000;

/** A retry must be the same request to get the saved entry back (ADR 0007 rule 7). */
function hashOf(draft: PurchaseDraft): string {
  return createHash('sha256').update(JSON.stringify(draft)).digest('hex');
}

const refuseFields = (fields: FieldErrors) =>
  new BadRequestException({ code: 'invalid_body', fields });

/** The shared sums, or a field error for what a person can mistype and the arithmetic refuses. */
function priceOrRefuse(input: PurchaseInput): PricedPurchase {
  try {
    return pricePurchase(input);
  } catch (error) {
    if (error instanceof BillError && error.code === 'line_discount_too_big') {
      throw refuseFields({
        [`lines.${String((error.line ?? 1) - 1)}.discount`]: 'discount_too_big',
      });
    }
    // Everything else in the draft was checked, so only its size is left to be wrong.
    if (error instanceof RangeError) throw refuseFields({ billTotalPaise: 'too_big' });
    throw error;
  }
}

/** Rows locked for update in id order, the order everyone takes items in (ADR 0007 rule 6). */
export async function lockItems(
  tx: Transaction,
  ids: readonly string[],
): Promise<Map<string, ItemRecord>> {
  const rows = await tx
    .select()
    .from(items)
    .where(inArray(items.id, [...new Set(ids)]))
    .orderBy(asc(items.id))
    .for('update');
  return new Map(rows.map((row) => [row.id, row]));
}

/** A change to the item's prices; its version goes up so an open editor can't overwrite it. */
export async function writeItemPrices(
  tx: Transaction,
  itemId: string,
  prices: Partial<Pick<ItemRecord, 'purchasePrice' | 'sellingPrice' | 'mrp'>>,
): Promise<void> {
  await tx
    .update(items)
    .set({ ...prices, version: sql`${items.version} + 1`, updatedAt: new Date() })
    .where(eq(items.id, itemId));
}

/**
 * Saving a supplier's bill (P2.1, design `docs/plans/2026-12-25-p2.1-purchases-design.md`
 * section 6; ADR 0052): one transaction that prices it again, stores it for good, brings the
 * stock in at its real cost, updates the items' prices and logs it.
 *
 * The items are locked for update before `moveStock` takes its shared lock on them: two purchases
 * of one item would otherwise both hold the shared one, both try to change its price, and deadlock.
 */
@Injectable()
export class PurchasesService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async save(caller: Caller, draft: PurchaseDraft): Promise<PurchaseView> {
    try {
      return await inBusiness(this.database, caller, (tx) => this.once(tx, caller, draft));
    } catch (error) {
      // Two suppliers' bills sent with one key at the same moment: each holds only its own
      // supplier's row, so the key's unique index is what stops the second.
      if (brokenUniqueKey(error) === 'purchases_request_key_unique') {
        throw new UnprocessableEntityException({ code: 'key_reused' });
      }
      throw error;
    }
  }

  private async once(tx: Transaction, caller: Caller, draft: PurchaseDraft): Promise<PurchaseView> {
    const supplier = await lockSupplier(tx, draft.supplierId);
    const requestHash = hashOf(draft);
    const [saved] = await tx
      .select({
        id: purchases.id,
        requestHash: purchases.requestHash,
        branchId: purchases.branchId,
        createdBy: purchases.createdBy,
      })
      .from(purchases)
      .where(eq(purchases.requestKey, draft.requestKey));
    if (saved !== undefined) {
      const same =
        saved.requestHash === requestHash &&
        saved.branchId === caller.branchId &&
        saved.createdBy === caller.userId;
      if (!same) throw new UnprocessableEntityException({ code: 'key_reused' });
      return purchaseView(tx, caller, saved.id);
    }

    if (
      draft.lines.some((line) => line.newPrices !== undefined) &&
      !caller.permissions.includes('items.manage')
    ) {
      throw new ForbiddenException({ code: 'forbidden' });
    }
    if (supplier.archivedAt !== null) {
      throw new ConflictException({ code: 'archived', supplierId: supplier.id });
    }
    const now = this.clock.now();
    const today = businessDate(now);
    if (draft.billDate > today) throw new UnprocessableEntityException({ code: 'future_date' });
    const year = financialYear(draft.billDate);
    await this.refuseDuplicate(tx, supplier, year, draft.billNumber);

    const [business] = await tx.select({ gstStatus: businesses.gstStatus }).from(businesses);
    const [branch] = await tx
      .select({ stateCode: branches.stateCode })
      .from(branches)
      .where(eq(branches.id, caller.branchId));
    if (business === undefined || branch === undefined) {
      throw new Error("The caller's business or branch is missing");
    }

    const locked = await lockItems(
      tx,
      draft.lines.map((line) => line.itemId),
    );
    const lines = await this.checkLines(tx, draft, locked);
    const tax = purchaseTaxKind({
      supplierGstin: supplier.gstin,
      supplierStateCode: supplier.stateCode,
      branchStateCode: branch.stateCode,
    });
    // A supplier who can't charge GST has no rate to store, whatever was sent.
    const rateOf = (rateBasisPoints: number) => (tax === 'none' ? 0 : rateBasisPoints);
    const priced = priceOrRefuse({
      // GST_STATUSES and the engine's schemes are the same three words.
      scheme: business.gstStatus as TaxScheme,
      tax,
      pricesIncludeTax: draft.pricesIncludeTax,
      lines: lines.map(({ line, stock }) => ({
        quantityThousandths: line.quantityThousandths,
        unitCostPaise: line.unitCostPaise,
        discount: line.discount,
        rateBasisPoints: rateOf(line.rateBasisPoints),
        stockQuantity: stock,
      })),
      otherCharges: draft.otherCharges && {
        amountPaise: draft.otherCharges.amountPaise,
        rateBasisPoints: rateOf(draft.otherCharges.rateBasisPoints),
      },
      billTotalPaise: draft.billTotalPaise,
    });
    if (!priced.matches) {
      throw new ConflictException({
        code: 'total_mismatch',
        calculatedPaise: priced.calculatedPaise,
      });
    }

    // The cost becomes the item's purchase price, which has the item form's limit.
    const costly = priced.lines.findIndex((line) => line.costPerStockUnitPaise > MAX_PAISE);
    if (costly !== -1) {
      throw refuseFields({ [`lines.${String(costly)}.unitCostPaise`]: 'too_big' });
    }

    const paidPaise = draft.payments.reduce((sum, payment) => sum + payment.amountPaise, 0);
    const charges = priced.otherCharges;
    const [purchase] = await tx
      .insert(purchases)
      .values({
        branchId: caller.branchId,
        supplierId: supplier.id,
        requestKey: draft.requestKey,
        requestHash,
        supplierName: supplier.name,
        supplierGstin: supplier.gstin,
        supplierStateCode: supplier.stateCode,
        billNumber: draft.billNumber,
        billDate: draft.billDate,
        financialYear: year,
        businessDate: today,
        gstStatus: business.gstStatus,
        tax,
        pricesIncludeTax: draft.pricesIncludeTax,
        ...(charges !== null && {
          chargesRateBasisPoints: rateOf(draft.otherCharges?.rateBasisPoints ?? 0),
          chargesTaxablePaise: charges.taxablePaise,
          chargesCgstPaise: charges.cgstPaise,
          chargesSgstPaise: charges.sgstPaise,
          chargesIgstPaise: charges.igstPaise,
          chargesTotalPaise: charges.totalPaise,
        }),
        taxablePaise: priced.taxablePaise,
        cgstPaise: priced.cgstPaise,
        sgstPaise: priced.sgstPaise,
        igstPaise: priced.igstPaise,
        totalPaise: priced.calculatedPaise,
        roundOffPaise: priced.roundOffPaise,
        billTotalPaise: draft.billTotalPaise,
        dueDate:
          paidPaise < draft.billTotalPaise ? addDays(draft.billDate, supplier.creditDays) : null,
        createdBy: caller.userId,
        createdAt: now,
      })
      .returning({ id: purchases.id });
    if (purchase === undefined) throw new Error('No purchase row returned');
    const purchaseId = purchase.id;

    // Each line remembers the price it replaces; the last line of an item sets its price.
    const purchasePrice = new Map([...locked].map(([id, item]) => [id, item.purchasePrice]));
    const rows = lines.map(({ line, item, pack, stock }, index) => {
      const sums = priced.lines[index];
      if (sums === undefined) throw new Error('A line without its sums');
      const previousPurchasePrice = purchasePrice.get(item.id) ?? null;
      purchasePrice.set(item.id, sums.costPerStockUnitPaise);
      return {
        purchaseId,
        lineNo: index + 1,
        itemId: item.id,
        packId: line.packId,
        itemName: item.name,
        itemHindiName: item.hindiName,
        unit: pack === null ? item.stockUnit : (pack.unitCode ?? pack.unitName ?? 'pack'),
        hsn: item.hsn ?? '',
        quantityThousandths: line.quantityThousandths,
        freeThousandths: line.freeThousandths,
        unitCostPaise: line.unitCostPaise,
        rateBasisPoints: rateOf(line.rateBasisPoints),
        stockQuantity: stock,
        previousPurchasePrice,
        ...sums,
      };
    });
    await tx.insert(purchaseLines).values(rows);
    if (draft.payments.length > 0) {
      await tx
        .insert(purchasePayments)
        .values(draft.payments.map((payment) => ({ purchaseId, ...payment })));
    }
    await moveStock(tx, {
      branchId: caller.branchId,
      actorId: caller.userId,
      businessDate: today,
      belowZero: 'warn',
      purchaseId,
      lines: rows.map((row) => ({
        itemId: row.itemId,
        kind: 'purchase' as const,
        quantity: row.stockQuantity,
        unitCost: row.costPerStockUnitPaise,
      })),
    });
    await this.updatePrices(tx, caller, draft, locked, purchasePrice);
    await recordEntry(tx, {
      actorId: caller.userId,
      action: 'purchase.created',
      entityType: 'purchase',
      entityId: purchaseId,
      branchId: caller.branchId,
      after: {
        supplierId: supplier.id,
        supplierName: supplier.name,
        billNumber: draft.billNumber,
        billDate: draft.billDate,
        businessDate: today,
        billTotalPaise: draft.billTotalPaise,
        paidPaise,
        lines: rows.length,
      },
    });
    return purchaseView(tx, caller, purchaseId);
  }

  /**
   * `04` #7: one supplier's bill number once per financial year, cancelled entries aside. The
   * supplier's lock is held, so no other save of theirs can slip in between this and the insert.
   * A GSTIN is the same supplier even when they were archived and added again.
   */
  private async refuseDuplicate(
    tx: Transaction,
    supplier: { id: string; gstin: string | null },
    year: string,
    billNumber: string,
  ): Promise<void> {
    const [entered] = await tx
      .select({ id: purchases.id })
      .from(purchases)
      .leftJoin(purchaseCancellations, eq(purchaseCancellations.purchaseId, purchases.id))
      .where(
        and(
          supplier.gstin === null
            ? eq(purchases.supplierId, supplier.id)
            : or(
                eq(purchases.supplierId, supplier.id),
                eq(purchases.supplierGstin, supplier.gstin),
              ),
          eq(purchases.financialYear, year),
          sql`lower(${purchases.billNumber}) = lower(${billNumber})`,
          isNull(purchaseCancellations.id),
        ),
      )
      .limit(1);
    if (entered !== undefined) throw new ConflictException({ code: 'duplicate_bill' });
  }

  /** Each line with its item and pack, and what it adds to stock; or why the bill can't be saved. */
  private async checkLines(
    tx: Transaction,
    draft: PurchaseDraft,
    locked: ReadonlyMap<string, ItemRecord>,
  ) {
    const packs: Pack[] = await tx
      .select({
        id: itemUnits.id,
        itemId: itemUnits.itemId,
        unitCode: sql<BuiltInUnit | null>`${itemUnits.unitCode}`,
        unitName: units.name,
        size: itemUnits.size,
        sellingPrice: itemUnits.sellingPrice,
        mrp: itemUnits.mrp,
        boughtAsPack: itemUnits.boughtAsPack,
      })
      .from(itemUnits)
      .leftJoin(units, eq(units.id, itemUnits.unitId))
      .where(and(inArray(itemUnits.itemId, [...locked.keys()]), isNull(itemUnits.archivedAt)));

    const errors: FieldErrors = {};
    const lines = draft.lines.map((line, index) => {
      const item = locked.get(line.itemId);
      if (item === undefined) {
        throw new NotFoundException({ code: 'not_found', itemId: line.itemId });
      }
      if (item.archivedAt !== null) {
        throw new ConflictException({ code: 'archived', itemId: item.id });
      }
      if (line.newPrices !== undefined && line.newPrices.itemVersion !== item.version) {
        throw new ConflictException({ code: 'item_changed', itemId: item.id });
      }
      const refuse = (field: string, code: string | null | undefined) => {
        if (code) errors[`lines.${String(index)}.${field}`] ??= code;
      };
      if (item.kind !== 'goods') refuse('itemId', 'service_has_no_stock');
      const pack = packs.find(
        ({ id, itemId, boughtAsPack }) => id === line.packId && itemId === item.id && boughtAsPack,
      );
      if (line.packId !== null && pack === undefined) refuse('packId', 'not_found');

      // The owner's own pack units are counted whole, as at the counter.
      const unit = pack === undefined ? (item.stockUnit as BuiltInUnit) : (pack.unitCode ?? 'pack');
      const { quantityThousandths: quantity, freeThousandths: free } = line;
      refuse('quantityThousandths', stockQuantityProblem(unit, quantity));
      if (free > 0) refuse('freeThousandths', stockQuantityProblem(unit, free));
      const stock = stockQuantity(quantity + free, pack?.size ?? null);
      if (stock > MAX_STOCK_THOUSANDTHS) refuse('quantityThousandths', 'too_big');
      else
        refuse('quantityThousandths', stockQuantityProblem(item.stockUnit as BuiltInUnit, stock));

      if (line.newPrices !== undefined) {
        const own = packs.filter(({ itemId }) => itemId === item.id);
        const problems = newPriceProblems({ ...item, packs: own }, line.newPrices);
        refuse('newPrices.sellingPricePaise', problems.sellingPricePaise);
        refuse('newPrices.mrpPaise', problems.mrpPaise);
      }
      return { line, item, pack: pack ?? null, stock };
    });
    if (Object.keys(errors).length > 0) throw refuseFields(errors);
    return lines;
  }

  /** `04` #9, #10: the last purchase price, and the new MRP and selling price a line brought. */
  private async updatePrices(
    tx: Transaction,
    caller: Caller,
    draft: PurchaseDraft,
    locked: ReadonlyMap<string, ItemRecord>,
    purchasePrice: ReadonlyMap<string, number | null>,
  ): Promise<void> {
    for (const [itemId, item] of locked) {
      const wanted = draft.lines.find(
        (line) => line.itemId === itemId && line.newPrices !== undefined,
      )?.newPrices;
      const before = { sellingPrice: item.sellingPrice, mrp: item.mrp };
      const after =
        wanted === undefined
          ? before
          : { sellingPrice: wanted.sellingPricePaise, mrp: wanted.mrpPaise };
      const changed = changes(before, after);
      const cost = purchasePrice.get(itemId) ?? null;
      if (changed === null && cost === item.purchasePrice) continue;
      await writeItemPrices(tx, itemId, { ...after, purchasePrice: cost });
      // The purchase's own row says what it did to the cost; new prices are an edit of the item.
      if (changed === null) continue;
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'item.updated',
        entityType: 'item',
        entityId: itemId,
        ...changed,
      });
    }
  }
}

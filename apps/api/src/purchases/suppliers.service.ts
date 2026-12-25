import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  recordEntry,
  sql,
  suppliers,
  type Database,
  type Transaction,
} from '@business-software/db';
import type {
  SupplierInput,
  SuppliersQuery,
  SupplierUpdateInput,
  SupplierView,
} from '@business-software/shared';
import { DATABASE } from '../database.module.js';
import { likeText } from '../http/like.js';
import type { Caller } from '../http/session.js';
import { changes, inBusiness } from '../items/conflicts.js';

type SupplierRecord = typeof suppliers.$inferSelect;

/** At most this many answers; the search narrows them. */
const LIST_LIMIT = 50;

function toView(row: SupplierRecord): SupplierView {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    gstin: row.gstin,
    stateCode: row.stateCode,
    creditDays: row.creditDays,
    archived: row.archivedAt !== null,
    version: row.version,
  };
}

/** The columns a supplier form sets: also what the entry log records. */
function columns({
  name,
  phone,
  gstin,
  stateCode,
  creditDays,
}: Pick<SupplierView, 'name' | 'phone' | 'gstin' | 'stateCode' | 'creditDays'>) {
  return { name, phone, gstin, stateCode, creditDays };
}

/**
 * The supplier's row, held until the transaction ends; 404 if there is none. Saving and cancelling
 * a purchase take it before anything else, so one supplier's bills go one at a time (ADR 0052).
 */
export async function lockSupplier(tx: Transaction, id: string): Promise<SupplierRecord> {
  const [row] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).for('update');
  if (row === undefined) throw new NotFoundException({ code: 'not_found', supplierId: id });
  return row;
}

/** Suppliers (P2.1; `04` #1). Archived, never deleted. */
@Injectable()
export class SuppliersService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  find(caller: Caller, query: SuppliersQuery): Promise<SupplierView[]> {
    const { archivedAt, name, phone, gstin } = suppliers;
    return inBusiness(this.database, caller, async (tx) => {
      const like = query.q == null ? null : likeText(query.q);
      const rows = await tx
        .select()
        .from(suppliers)
        .where(
          and(
            query.archived === 'true' ? isNotNull(archivedAt) : isNull(archivedAt),
            like === null
              ? undefined
              : sql`(${name} ilike ${like} or ${phone} like ${like} or ${gstin} ilike ${like})`,
          ),
        )
        .orderBy(sql`${name} collate item_name`, asc(suppliers.id))
        .limit(LIST_LIMIT);
      return rows.map(toView);
    });
  }

  one(caller: Caller, id: string): Promise<SupplierView> {
    return inBusiness(this.database, caller, async (tx) => {
      const [row] = await tx.select().from(suppliers).where(eq(suppliers.id, id));
      if (row === undefined) throw new NotFoundException({ code: 'not_found' });
      return toView(row);
    });
  }

  create(caller: Caller, input: SupplierInput): Promise<SupplierView> {
    return inBusiness(this.database, caller, async (tx) => {
      const [row] = await tx.insert(suppliers).values(columns(input)).returning();
      if (row === undefined) throw new Error('No supplier row returned');
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'supplier.created',
        entityType: 'supplier',
        entityId: row.id,
        after: columns(input),
      });
      return toView(row);
    });
  }

  /** The whole supplier, saved from the copy at `version`; someone else's newer save wins (409). */
  update(caller: Caller, id: string, input: SupplierUpdateInput): Promise<SupplierView> {
    return inBusiness(this.database, caller, async (tx) => {
      const current = await lockSupplier(tx, id);
      if (current.archivedAt !== null) throw new ConflictException({ code: 'archived' });
      if (current.version !== input.version) throw new ConflictException({ code: 'stale' });
      const changed = changes(columns(toView(current)), columns(input));
      if (changed === null) return toView(current);
      const saved = await this.write(tx, id, columns(input));
      await recordEntry(tx, {
        actorId: caller.userId,
        action: 'supplier.updated',
        entityType: 'supplier',
        entityId: id,
        ...changed,
      });
      return saved;
    });
  }

  /** Restoring checks that the GSTIN is still free (409 gstin_taken). */
  setArchived(caller: Caller, id: string, archive: boolean): Promise<SupplierView> {
    return inBusiness(this.database, caller, async (tx) => {
      const current = await lockSupplier(tx, id);
      // Already as asked: nothing to change or log.
      if ((current.archivedAt !== null) === archive) return toView(current);
      const saved = await this.write(tx, id, { archivedAt: archive ? new Date() : null });
      await recordEntry(tx, {
        actorId: caller.userId,
        action: archive ? 'supplier.archived' : 'supplier.restored',
        entityType: 'supplier',
        entityId: id,
        before: { archived: !archive },
        after: { archived: archive },
      });
      return saved;
    });
  }

  private async write(
    tx: Transaction,
    id: string,
    values: Partial<SupplierRecord>,
  ): Promise<SupplierView> {
    const [row] = await tx
      .update(suppliers)
      .set({ ...values, version: sql`${suppliers.version} + 1`, updatedAt: new Date() })
      .where(eq(suppliers.id, id))
      .returning();
    if (row === undefined) throw new Error('No supplier row updated');
    return toView(row);
  }
}

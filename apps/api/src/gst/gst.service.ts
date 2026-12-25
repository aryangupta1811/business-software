// The GST summary and its Excel file (P1.17; `02` #18, `04` #12). Both are read from one snapshot
// of the database, so a bill saved meanwhile can't make two parts of them disagree.
import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import {
  branches,
  businesses,
  eq,
  recordEntry,
  withBusinessSnapshot,
  type Database,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  gstPeriod,
  gstReport,
  NO_GSTIN,
  type GstExportQuery,
  type GstStatus,
  type GstSummaryView,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { inBusiness } from '../items/conflicts.js';
import {
  documentRows,
  documentRuns,
  documentTotals,
  lineGroups,
  purchaseRows,
  purchaseTotals,
  registrations,
} from './gst-queries.js';
import { gstWorkbook } from './gst-workbook.js';

export interface GstFile {
  name: string;
  content: Buffer;
}

@Injectable()
export class GstService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  summary(caller: Caller, query: GstExportQuery): Promise<GstSummaryView> {
    return withBusinessSnapshot(this.database.db, caller.businessId, (tx) =>
      this.read(tx, caller, query),
    );
  }

  async export(caller: Caller, query: GstExportQuery): Promise<GstFile> {
    const { summary, content } = await withBusinessSnapshot(
      this.database.db,
      caller.businessId,
      async (tx) => {
        const read = await this.read(tx, caller, query);
        const [business] = await tx.select({ name: businesses.name }).from(businesses);
        return {
          summary: read,
          content: await gstWorkbook({
            businessName: business?.name ?? '',
            madeOn: businessDate(this.clock.now()),
            summary: read,
            documentRows: (section) => documentRows(tx, read, section),
            purchaseRows: () => purchaseRows(tx, read),
          }),
        };
      },
    );
    const { from, to, gstin } = summary;
    // The snapshot can't write. The file goes out only after this is saved (`06` #1).
    await inBusiness(this.database, caller, (tx) =>
      recordEntry(tx, {
        actorId: caller.userId,
        action: 'gst.exported',
        entityType: 'business',
        entityId: caller.businessId,
        after: { from, to, gstin },
      }),
    );
    return { name: `gst-${gstin ?? 'no-gstin'}-${from}-to-${to}.xlsx`, content };
  }

  private async read(
    tx: Transaction,
    caller: Caller,
    query: GstExportQuery,
  ): Promise<GstSummaryView> {
    const { from, to } = gstPeriod(query.month, query.span);
    const today = businessDate(this.clock.now());
    if (from > today) throw new UnprocessableEntityException({ code: 'future_period' });

    const [business] = await tx.select({ gstStatus: businesses.gstStatus }).from(businesses);
    const gstStatus = business?.gstStatus as GstStatus;
    const gstin = query.gstin === NO_GSTIN ? null : (query.gstin ?? (await ownGstin(tx, caller)));
    const scope = { from, to, gstin };
    // One after another: a transaction's one connection runs one query at a time.
    const known = await registrations(tx, scope);
    const report = gstReport(await lineGroups(tx, scope), await documentTotals(tx, scope));
    const { bills, creditNotes } = report.taxInvoices;
    return {
      ...scope,
      finished: today > to,
      registrations: known.some((registration) => registration.gstin === gstin)
        ? known
        : [...known, { gstin, branchNames: [] }],
      gstStatus,
      filesReturn: bills + creditNotes > 0 || (gstStatus === 'regular' && gstin !== null),
      report,
      documents: await documentRuns(tx, scope),
      purchases: await purchaseTotals(tx, scope),
    };
  }
}

/** The GSTIN of the branch this computer is in. */
async function ownGstin(tx: Transaction, caller: Caller): Promise<string | null> {
  const [branch] = await tx
    .select({ gstin: branches.gstin })
    .from(branches)
    .where(eq(branches.id, caller.branchId));
  return branch?.gstin ?? null;
}

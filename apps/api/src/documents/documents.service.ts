// Asking for a PDF and fetching it (P1.15 PR 2, design section 5; ADR 0055). The API never makes
// one: it stores what the paper prints and rings the worker's bell. Asking again for the same paper
// answers the PDF that is there; a bill that was cancelled, or a new bill language, is new content
// and so a new PDF.
import { createHash } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  bills,
  creditNotes,
  customers,
  documents,
  eq,
  ne,
  recordEntry,
  type Database,
  type EntryAction,
  type SQL,
  type Transaction,
} from '@business-software/db';
import type { DocumentData } from '@business-software/print';
import {
  billPaper,
  PAPER_VERSION,
  type DocumentKind,
  type DocumentRequestView,
  type DocumentStatus,
  type StatementPeriod,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { RateLimiter } from '../auth/rate-limit.js';
import { billsVisibleTo, BillsReadService } from '../bills/bills-read.service.js';
import { CreditNotesService } from '../bills/credit-notes.service.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { inBusiness } from '../items/conflicts.js';
import { SalaryService } from '../salary/salary.service.js';
import { UdhaarService } from '../udhaar/udhaar.service.js';
import { ringBell } from './bell.js';

/** New PDFs one business may ask for in an hour: far above a shop's day, for the public demo. */
export const NEW_DOCUMENTS_PER_HOUR = 100;

/** One paper to make: what it prints, its file name, and the entry-log row asking leaves. */
interface Paper<Kind extends DocumentKind> {
  kind: Kind;
  subjectId: string;
  data: DocumentData[Kind];
  fileName: string;
  entry: { action: EntryAction; entityType: string; after: Record<string, unknown> };
}

export interface DocumentFile {
  status: DocumentStatus;
  fileName: string;
  pdf: Buffer | null;
}

@Injectable()
export class DocumentsService {
  private readonly limit: RateLimiter;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) clock: Clock,
    @Inject(BillsReadService) private readonly bills: BillsReadService,
    @Inject(CreditNotesService) private readonly creditNotes: CreditNotesService,
    @Inject(UdhaarService) private readonly udhaar: UdhaarService,
    @Inject(SalaryService) private readonly salary: SalaryService,
  ) {
    this.limit = new RateLimiter(NEW_DOCUMENTS_PER_HOUR, 60 * 60 * 1000, clock);
  }

  bill(caller: Caller, id: string): Promise<DocumentRequestView> {
    return inBusiness(this.database, caller, async (tx) => {
      const data = billPaper(await this.bills.detail(tx, caller, id));
      return this.request(tx, caller, {
        kind: 'bill',
        subjectId: id,
        data,
        fileName: fileNameOf(data.number),
        entry: { action: 'bill.pdf_requested', entityType: 'bill', after: { number: data.number } },
      });
    });
  }

  billFile(caller: Caller, id: string, documentId: string): Promise<DocumentFile> {
    return this.file(caller, 'bill', id, documentId, (tx) =>
      tx
        .select({ id: bills.id })
        .from(bills)
        .where(and(eq(bills.id, id), billsVisibleTo(caller))),
    );
  }

  creditNote(caller: Caller, id: string): Promise<DocumentRequestView> {
    return inBusiness(this.database, caller, async (tx) => {
      const data = await this.creditNotes.view(tx, caller, id);
      const { number } = data;
      return this.request(tx, caller, {
        kind: 'credit_note',
        subjectId: id,
        data,
        fileName: fileNameOf(number),
        entry: {
          action: 'credit_note.pdf_requested',
          entityType: 'credit_note',
          after: { number },
        },
      });
    });
  }

  creditNoteFile(caller: Caller, id: string, documentId: string): Promise<DocumentFile> {
    return this.file(caller, 'credit_note', id, documentId, (tx) =>
      tx
        .select({ id: creditNotes.id })
        .from(creditNotes)
        .innerJoin(bills, eq(bills.id, creditNotes.billId))
        .where(and(eq(creditNotes.id, id), billsVisibleTo(caller))),
    );
  }

  statement(
    caller: Caller,
    customerId: string,
    period: StatementPeriod,
  ): Promise<DocumentRequestView> {
    return inBusiness(this.database, caller, async (tx) =>
      this.request(tx, caller, {
        kind: 'udhaar_statement',
        subjectId: customerId,
        data: await this.udhaar.statement(tx, caller, customerId, period),
        fileName: fileNameOf(`statement ${period.from} ${period.to}`),
        entry: {
          action: 'udhaar.statement_requested',
          entityType: 'customer',
          after: { ...period },
        },
      }),
    );
  }

  statementFile(caller: Caller, customerId: string, documentId: string): Promise<DocumentFile> {
    return this.file(caller, 'udhaar_statement', customerId, documentId, (tx) =>
      tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId)),
    );
  }

  salarySlip(caller: Caller, id: string): Promise<DocumentRequestView> {
    return inBusiness(this.database, caller, async (tx) => {
      const data = await this.salary.slipPaper(tx, caller, id);
      const { month } = data.slip;
      return this.request(tx, caller, {
        kind: 'salary_slip',
        subjectId: id,
        data,
        fileName: fileNameOf(`salary ${month} ${data.personName}`),
        entry: { action: 'salary.slip_requested', entityType: 'salary_month', after: { month } },
      });
    });
  }

  salarySlipFile(caller: Caller, id: string, documentId: string): Promise<DocumentFile> {
    return this.file(caller, 'salary_slip', id, documentId, async (tx) => [
      await this.salary.slipPaper(tx, caller, id),
    ]);
  }

  /** The PDF that is already there or on its way, or a new request, and the worker told. */
  private async request<Kind extends DocumentKind>(
    tx: Transaction,
    caller: Caller,
    { kind, subjectId, data, fileName, entry }: Paper<Kind>,
  ): Promise<DocumentRequestView> {
    const contentHash = createHash('sha256')
      .update(JSON.stringify([kind, PAPER_VERSION, data]))
      .digest('hex');
    const same = and(
      eq(documents.kind, kind),
      eq(documents.subjectId, subjectId),
      eq(documents.contentHash, contentHash),
      ne(documents.status, 'failed'),
    );
    let row = await this.find(tx, same);
    if (row === undefined) {
      if (!this.limit.hit(caller.businessId).allowed) {
        throw new HttpException({ code: 'too_many_documents' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      // Two counters at once: the second waits for the first here, then reads its row.
      await tx
        .insert(documents)
        .values({ kind, subjectId, contentHash, data, fileName, createdBy: caller.userId })
        .onConflictDoNothing();
      row = await this.find(tx, same);
      if (row === undefined) throw new Error('A document that was just stored is missing');
    }
    await recordEntry(tx, {
      ...entry,
      actorId: caller.userId,
      entityId: subjectId,
      branchId: caller.branchId,
    });
    if (row.status === 'waiting') await ringBell(tx, caller.businessId, row.id);
    return row;
  }

  private async find(
    tx: Transaction,
    where: SQL | undefined,
  ): Promise<DocumentRequestView | undefined> {
    const [row] = await tx
      .select({ id: documents.id, status: documents.status })
      .from(documents)
      .where(where);
    return row && { id: row.id, status: row.status as DocumentStatus };
  }

  /**
   * The file, for a caller who may see what it is about: `seen` finds that, with the same rule as
   * the page it is on. A failed one is `409 document_failed`; asking again makes a new try.
   */
  private file(
    caller: Caller,
    kind: DocumentKind,
    subjectId: string,
    documentId: string,
    seen: (tx: Transaction) => PromiseLike<unknown[]>,
  ): Promise<DocumentFile> {
    return inBusiness(this.database, caller, async (tx) => {
      const [row] =
        (await seen(tx)).length === 0
          ? []
          : await tx
              .select({
                status: documents.status,
                fileName: documents.fileName,
                pdf: documents.pdf,
              })
              .from(documents)
              .where(
                and(
                  eq(documents.id, documentId),
                  eq(documents.kind, kind),
                  eq(documents.subjectId, subjectId),
                ),
              );
      if (row === undefined) throw new NotFoundException({ code: 'not_found' });
      if (row.status === 'failed') throw new ConflictException({ code: 'document_failed' });
      // Rung again on every look, so a worker that was restarting when it was asked still hears.
      if (row.status === 'waiting') await ringBell(tx, caller.businessId, documentId);
      return { ...row, status: row.status as DocumentStatus };
    });
  }
}

/**
 * "HO/26-27/101" as a file name every computer takes: "HO-26-27-101.pdf". A name in Hindi letters
 * is left out of it.
 */
function fileNameOf(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 90);
  return `${plain.replace(/-+$/, '')}.pdf`;
}

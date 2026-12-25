// PDFs made by the worker (P1.15 PR 2, design section 5; ADR 0055). Each kind of document has its
// own printed data: what `packages/print` draws, kept with the request so that a retry prints the
// same thing. A new kind (a salary slip, P2.5) is a name here, its data in `packages/print`, and a
// route.
import type { BillDetailView } from './printing.js';

export const DOCUMENT_KINDS = ['bill', 'credit_note', 'udhaar_statement'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** `waiting` until the worker has made it; `failed` once every try is used up. */
export const DOCUMENT_STATUSES = ['waiting', 'ready', 'failed'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * Raise it when a template, its words or its stylesheet change what the paper looks like: papers
 * made from then on are new PDFs, and the ones already made stay as they were.
 */
export const PAPER_VERSION = 1;

/** What asking for a PDF answers; the file is at the same address plus `/<id>`. */
export interface DocumentRequestView {
  id: string;
  status: DocumentStatus;
}

/**
 * What of a saved bill is on its paper. The rest of `BillDetailView` is for the screen and changes
 * with the day and the login, which would make a second PDF of the same bill.
 */
export type BillPaper = Omit<BillDetailView, 'customerPhone' | 'cancelBlock' | 'creditNotes'>;

export function billPaper(bill: BillDetailView): BillPaper {
  const paper: BillPaper & Partial<BillDetailView> = { ...bill };
  delete paper.customerPhone;
  delete paper.cancelBlock;
  delete paper.creditNotes;
  return paper;
}

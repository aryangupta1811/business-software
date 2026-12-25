// PDFs made by the worker (P1.15 PR 2, design section 5; ADR 0055). Each kind of document has its
// own printed data: what `packages/print` draws, kept with the request so that a retry prints the
// same thing. A new kind is a name here, its data in `packages/print`, and a route.
import type { BillDetailView, BillLanguage, BillSellerView } from './printing.js';
import type { SalarySlip } from './salary-requests.js';

export const DOCUMENT_KINDS = ['bill', 'credit_note', 'udhaar_statement', 'salary_slip'] as const;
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

/**
 * What a finalized month's salary slip prints (`05` #22, #24): the month as it was locked. How much
 * of it is paid is left out, because that changes afterwards and the slip must not.
 */
export interface SalarySlipPaper {
  seller: BillSellerView;
  /** As it was when the month was finalized. */
  personName: string;
  slip: Omit<SalarySlip, 'id' | 'unpaidPaise' | 'warnings'>;
  language: BillLanguage;
}

// What the GST summary reads (P1.17, design `docs/plans/2026-12-25-p1.17-gst-export-design.md`).
// PostgreSQL adds up amounts that were saved with bills, credit notes and purchases; which table
// a group belongs in, and whether everything agrees, is `packages/shared/src/gst-export.ts`.
import { sql, type SQL, type Transaction } from '@business-software/db';
import {
  B2CL_OVER_PAISE,
  noAmounts,
  type BillDocument,
  type GstDocumentRun,
  type GstDocumentTotals,
  type GstLineGroup,
  type GstPurchaseTotals,
  type GstRegistration,
  type TaxAmounts,
} from '@business-software/shared';

/** Which records: a run of business dates (days in India) and one GSTIN, or bills without one. */
export interface GstScope {
  from: string;
  to: string;
  gstin: string | null;
}

/** Rows read at a time for the lists that can be long. */
const BATCH_ROWS = 1_000;

/** PostgreSQL sends sums and counts as text. */
function whole(value: string | number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError(`Not a whole number: ${String(value)}`);
  return number;
}

interface RawAmounts extends Record<string, unknown> {
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
}

function amountsOf(row: RawAmounts): TaxAmounts {
  return {
    taxablePaise: whole(row.taxable),
    cgstPaise: whole(row.cgst),
    sgstPaise: whole(row.sgst),
    igstPaise: whole(row.igst),
    totalPaise: whole(row.total),
  };
}

const SUMS = sql`sum(taxable) as taxable, sum(cgst) as cgst, sum(sgst) as sgst,
  sum(igst) as igst, sum(total) as total`;

const amountsFrom = (table: string) =>
  sql.raw(
    `${table}.taxable_paise as taxable, ${table}.cgst_paise as cgst, ${table}.sgst_paise as sgst,
     ${table}.igst_paise as igst, ${table}.total_paise as total`,
  );

const during = (column: string, { from, to }: Pick<GstScope, 'from' | 'to'>) =>
  sql`${sql.raw(column)} between ${from} and ${to}`;

/** The GSTIN printed on the bill, which is also its credit notes'. */
const ofSeller = ({ gstin }: GstScope) => sql`b.seller->>'gstin' is not distinct from ${gstin}`;

const CANCELLED = sql`exists (select 1 from bill_cancellations c where c.bill_id = b.id)`;

/**
 * Every line of the period's tax invoices, cancelled ones left out, and of its credit notes. A
 * credit note counts on its own day and is described by its bill, whenever that was.
 */
function taxedLines(scope: GstScope): SQL {
  const bill = sql`b.buyer->>'gstin' is not null as registered, b.tax = 'igst' as inter_state,
    b.grand_total_paise > ${B2CL_OVER_PAISE}::bigint as large,
    b.place_of_supply_state_code as state, l.rate_basis_points as rate, l.hsn, l.unit`;
  return sql`
    select 'bill' as source, b.id as document_id, ${bill}, l.quantity_thousandths as quantity,
      ${amountsFrom('l')}
    from bills b join bill_lines l on l.bill_id = b.id
    where b.document = 'tax_invoice' and ${during('b.business_date', scope)} and ${ofSeller(scope)}
      and not ${CANCELLED}
    union all
    select 'credit_note', n.id, ${bill}, r.quantity_thousandths, ${amountsFrom('r')}
    from credit_notes n join bills b on b.id = n.bill_id
      join credit_note_lines r on r.credit_note_id = n.id
      join bill_lines l on l.id = r.bill_line_id
    where b.document = 'tax_invoice' and ${during('n.business_date', scope)} and ${ofSeller(scope)}`;
}

export async function lineGroups(tx: Transaction, scope: GstScope): Promise<GstLineGroup[]> {
  const { rows } = await tx.execute<
    RawAmounts & {
      source: GstLineGroup['source'];
      registered: boolean;
      inter_state: boolean;
      large: boolean;
      state: string;
      rate: number;
      hsn: string;
      unit: string;
      quantity: string;
    }
  >(sql`
    select source, registered, inter_state, large, state, rate, hsn, unit,
      sum(quantity) as quantity, ${SUMS}
    from (${taxedLines(scope)}) lines
    group by source, registered, inter_state, large, state, rate, hsn, unit`);
  return rows.map((row) => ({
    source: row.source,
    registered: row.registered,
    interState: row.inter_state,
    large: row.large,
    placeOfSupplyStateCode: row.state,
    rateBasisPoints: row.rate,
    hsn: row.hsn,
    unit: row.unit,
    quantityThousandths: whole(row.quantity),
    ...amountsOf(row),
  }));
}

export async function documentTotals(
  tx: Transaction,
  scope: GstScope,
): Promise<GstDocumentTotals[]> {
  const { rows } = await tx.execute<
    RawAmounts & {
      source: GstDocumentTotals['source'];
      document: BillDocument;
      count: string;
      round_off: string;
      grand_total: string;
    }
  >(sql`
    select source, document, count(*) as count, sum(round_off) as round_off,
      sum(grand_total) as grand_total, ${SUMS}
    from (
      select 'bill' as source, b.document, b.round_off_paise as round_off,
        b.grand_total_paise as grand_total, ${amountsFrom('b')}
      from bills b
      where ${during('b.business_date', scope)} and ${ofSeller(scope)} and not ${CANCELLED}
      union all
      select 'credit_note', b.document, n.round_off_paise, n.refund_paise, ${amountsFrom('n')}
      from credit_notes n join bills b on b.id = n.bill_id
      where ${during('n.business_date', scope)} and ${ofSeller(scope)}
    ) documents
    group by source, document`);
  return rows.map((row) => ({
    source: row.source,
    document: row.document,
    count: whole(row.count),
    roundOffPaise: whole(row.round_off),
    grandTotalPaise: whole(row.grand_total),
    ...amountsOf(row),
  }));
}

/**
 * Table 13: the numbers used, as unbroken runs. A number is its series (`ABC/26-27/`) and a
 * sequence, so in a run the sequence and the row's place go up together. A new prefix, or a bill
 * numbered across midnight, starts another run.
 */
export async function documentRuns(tx: Transaction, scope: GstScope): Promise<GstDocumentRun[]> {
  const { rows } = await tx.execute<{
    source: GstDocumentRun['source'];
    series: string;
    first: number;
    last: number;
    total: string;
    cancelled: string;
  }>(sql`
    select source, series, min(sequence) as first, max(sequence) as last, count(*) as total,
      count(*) filter (where cancelled) as cancelled
    from (
      select *, sequence - row_number() over (partition by source, series order by sequence) as run
      from (
        select 'bill' as source, b.sequence, ${CANCELLED} as cancelled,
          left(b.number, -length(b.sequence::text)) as series
        from bills b where ${during('b.business_date', scope)} and ${ofSeller(scope)}
        union all
        select 'credit_note', n.sequence, false, left(n.number, -length(n.sequence::text))
        from credit_notes n join bills b on b.id = n.bill_id
        where ${during('n.business_date', scope)} and ${ofSeller(scope)}
      ) numbers
    ) runs
    group by source, series, run
    order by source, series, first`);
  return rows.map((row) => ({
    source: row.source,
    from: `${row.series}${String(row.first)}`,
    to: `${row.series}${String(row.last)}`,
    total: whole(row.total),
    cancelled: whole(row.cancelled),
  }));
}

/**
 * The period's supplier bills (sign 1), and those of an earlier period cancelled in this one
 * (sign −1); one entered and cancelled in the same period is neither (`04` #11).
 */
function countedPurchases(scope: GstScope): SQL {
  return sql`
    select p.*, 1 as sign, p.business_date as counted_on, br.name as branch_name
    from purchases p join branches br on br.id = p.branch_id
    where ${during('p.business_date', scope)} and br.gstin is not distinct from ${scope.gstin}
      and not exists (select 1 from purchase_cancellations c
        where c.purchase_id = p.id and c.business_date <= ${scope.to})
    union all
    select p.*, -1, c.business_date, br.name
    from purchases p join branches br on br.id = p.branch_id
      join purchase_cancellations c on c.purchase_id = p.id
    where ${during('c.business_date', scope)} and p.business_date < ${scope.from}
      and br.gstin is not distinct from ${scope.gstin}`;
}

export async function purchaseTotals(tx: Transaction, scope: GstScope): Promise<GstPurchaseTotals> {
  const { rows } = await tx.execute<
    RawAmounts & { claimable: boolean; bills: string; cancelled: string }
  >(sql`
    select gst_status = 'regular' as claimable, count(*) filter (where sign = 1) as bills,
      count(*) filter (where sign = -1) as cancelled, sum(sign * taxable_paise) as taxable,
      sum(sign * cgst_paise) as cgst, sum(sign * sgst_paise) as sgst,
      sum(sign * igst_paise) as igst, sum(sign * total_paise) as total
    from (${countedPurchases(scope)}) counted
    group by 1`);
  const of = (claimable: boolean) => {
    const row = rows.find((candidate) => candidate.claimable === claimable);
    return row === undefined ? noAmounts() : amountsOf(row);
  };
  return {
    bills: rows.reduce((sum, row) => sum + whole(row.bills), 0),
    cancelled: rows.reduce((sum, row) => sum + whole(row.cancelled), 0),
    claimable: of(true),
    notClaimable: of(false),
  };
}

/** Every GSTIN of the shop's branches, and any other one printed on the period's bills. */
export async function registrations(
  tx: Transaction,
  { from, to }: Pick<GstScope, 'from' | 'to'>,
): Promise<GstRegistration[]> {
  const period = { from, to };
  const { rows } = await tx.execute<{ gstin: string | null; names: string[] }>(sql`
    select gstin, array_agg(distinct name order by name) as names
    from (
      select br.gstin, br.name from branches br
      where br.archived_at is null
        or exists (select 1 from purchases p
          where p.branch_id = br.id and ${during('p.business_date', period)})
        or exists (select 1 from purchases p
          join purchase_cancellations c on c.purchase_id = p.id
          where p.branch_id = br.id and ${during('c.business_date', period)})
      union all
      select distinct b.seller->>'gstin', br.name
      from bills b join branches br on br.id = b.branch_id
      where ${during('b.business_date', period)}
      union all
      select distinct b.seller->>'gstin', br.name
      from credit_notes n join bills b on b.id = n.bill_id join branches br on br.id = n.branch_id
      where ${during('n.business_date', period)}
    ) used
    group by gstin
    order by gstin nulls last`);
  return rows.map(({ gstin, names }) => ({ gstin, branchNames: names }));
}

// ---- The lists that can be long: read in batches, for the file only ----

/** One bill or credit note at one rate: a row of Tables 4, 5 and 9B. */
export interface DocumentRow extends TaxAmounts {
  number: string;
  date: string;
  /** The bill's total, or the credit note's refund: the whole document, on each of its rows. */
  documentPaise: number;
  /** A credit note's bill. */
  billNumber: string;
  billDate: string;
  buyerGstin: string | null;
  buyerName: string | null;
  placeOfSupplyStateCode: string;
  rateBasisPoints: number;
}

export async function* documentRows(
  tx: Transaction,
  scope: GstScope,
  section: 'b2b' | 'b2cl' | 'cdnr' | 'cdnur',
): AsyncGenerator<DocumentRow[]> {
  const source = section === 'b2b' || section === 'b2cl' ? 'bill' : 'credit_note';
  const buyers =
    section === 'b2b' || section === 'cdnr'
      ? sql`registered`
      : sql`not registered and inter_state and large`;
  const query = sql`
    select coalesce(n.number, b.number) as number,
      coalesce(n.business_date, b.business_date)::text as date,
      coalesce(n.refund_paise, b.grand_total_paise) as document_paise,
      b.number as bill_number, b.business_date::text as bill_date,
      b.buyer->>'gstin' as buyer_gstin,
      coalesce(b.buyer->>'legalName', b.buyer->>'name') as buyer_name, state, rate,
      taxable, cgst, sgst, igst, total
    from (
      select document_id, state, rate, ${SUMS} from (${taxedLines(scope)}) lines
      where source = ${source} and rate > 0 and ${buyers}
      group by document_id, state, rate
    ) taxed
    left join credit_notes n on n.id = document_id
    join bills b on b.id = coalesce(n.bill_id, document_id)
    order by document_id, rate`;
  type Raw = RawAmounts & {
    number: string;
    date: string;
    document_paise: string;
    bill_number: string;
    bill_date: string;
    buyer_gstin: string | null;
    buyer_name: string | null;
    state: string;
    rate: number;
  };
  for await (const rows of inBatches<Raw>(tx, query)) {
    yield rows.map((row) => ({
      number: row.number,
      date: row.date,
      documentPaise: whole(row.document_paise),
      billNumber: row.bill_number,
      billDate: row.bill_date,
      buyerGstin: row.buyer_gstin,
      buyerName: row.buyer_name,
      placeOfSupplyStateCode: row.state,
      rateBasisPoints: row.rate,
      ...amountsOf(row),
    }));
  }
}

/** One supplier bill at one rate; amounts below zero when it was cancelled later (`04` #12). */
export interface PurchaseRow extends TaxAmounts {
  cancelled: boolean;
  /** Entered, or cancelled. */
  date: string;
  supplierGstin: string | null;
  supplierName: string;
  supplierStateCode: string;
  billNumber: string;
  billDate: string;
  billPaise: number;
  branchName: string;
  claimable: boolean;
  rateBasisPoints: number;
}

export async function* purchaseRows(
  tx: Transaction,
  scope: GstScope,
): AsyncGenerator<PurchaseRow[]> {
  const query = sql`
    with counted as (${countedPurchases(scope)}),
    parts as (
      select l.purchase_id, l.rate_basis_points as rate, ${amountsFrom('l')}
      from purchase_lines l where l.purchase_id in (select id from counted)
      union all
      select id, charges_rate_basis_points, charges_taxable_paise, charges_cgst_paise,
        charges_sgst_paise, charges_igst_paise, charges_total_paise
      from counted where charges_rate_basis_points is not null
    )
    select p.sign, p.counted_on::text as date, p.supplier_gstin, p.supplier_name,
      p.supplier_state_code, p.bill_number, p.bill_date::text as bill_date,
      p.sign * p.bill_total_paise as bill_paise, p.branch_name,
      p.gst_status = 'regular' as claimable, r.rate, p.sign * r.taxable as taxable,
      p.sign * r.cgst as cgst, p.sign * r.sgst as sgst, p.sign * r.igst as igst,
      p.sign * r.total as total
    from counted p
    join (select purchase_id, rate, ${SUMS} from parts group by purchase_id, rate) r
      on r.purchase_id = p.id
    order by p.counted_on, p.id, r.rate`;
  type Raw = RawAmounts & {
    sign: number;
    date: string;
    supplier_gstin: string | null;
    supplier_name: string;
    supplier_state_code: string;
    bill_number: string;
    bill_date: string;
    bill_paise: string;
    branch_name: string;
    claimable: boolean;
    rate: number;
  };
  for await (const rows of inBatches<Raw>(tx, query)) {
    yield rows.map((row) => ({
      cancelled: row.sign < 0,
      date: row.date,
      supplierGstin: row.supplier_gstin,
      supplierName: row.supplier_name,
      supplierStateCode: row.supplier_state_code,
      billNumber: row.bill_number,
      billDate: row.bill_date,
      billPaise: whole(row.bill_paise),
      branchName: row.branch_name,
      claimable: row.claimable,
      rateBasisPoints: row.rate,
      ...amountsOf(row),
    }));
  }
}

/** A query's rows through a database cursor, so a long list is never in memory at once. */
async function* inBatches<Raw extends Record<string, unknown>>(
  tx: Transaction,
  query: SQL,
): AsyncGenerator<Raw[]> {
  await tx.execute(sql`declare gst_rows no scroll cursor for ${query}`);
  for (;;) {
    const batch = await tx.execute(sql`fetch ${sql.raw(String(BATCH_ROWS))} from gst_rows`);
    const rows = batch.rows as Raw[];
    if (rows.length > 0) yield rows;
    if (rows.length < BATCH_ROWS) break;
  }
  await tx.execute(sql`close gst_rows`);
}

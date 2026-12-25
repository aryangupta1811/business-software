// The true answers for the eval set (P3.4; `09` #22), added up here from the plain rows. On purpose
// it shares no sum with the lookups: a mistake in one of them shows up as a disagreement.
import { sql, type SQL, type Transaction } from '@business-software/db';
import {
  addDays,
  addMonth,
  businessDate,
  daysBetween,
  movementValue,
  weekdayOf,
} from '@business-software/shared';

interface Bill {
  id: string;
  date: string;
  at: number;
  customerId: string | null;
  by: string;
  total: number;
  cancelled: boolean;
}

interface Line {
  billId: string;
  /** The bill's day, or the credit note's. */
  date: string;
  itemId: string;
  customerId: string | null;
  /** Below zero when the goods came back. */
  total: number;
  taxable: number;
  quantity: number;
  cost: number | null;
}

interface Note {
  billId: string;
  date: string;
  at: number;
  refund: number;
}

export interface Days {
  from: string;
  to: string;
}

const HOUR_MS = 3_600_000;
const IST_OFFSET_MS = 5.5 * HOUR_MS;
const hourOf = (at: number) => new Date(at + IST_OFFSET_MS).getUTCHours();
const sum = <T>(rows: readonly T[], of: (row: T) => number) =>
  rows.reduce((total, row) => total + of(row), 0);

/** Adds up by a key and puts the biggest first. */
function ranked<T>(rows: readonly T[], keyOf: (row: T) => string, of: (row: T) => number) {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(keyOf(row), (totals.get(keyOf(row)) ?? 0) + of(row));
  return [...totals].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value);
}

export async function readFacts(tx: Transaction, now: Date) {
  const all = async <T extends Record<string, unknown>>(query: SQL) =>
    (await tx.execute<T>(query)).rows;
  const today = businessDate(now);
  const month = today.slice(0, 7);
  const monthDays = (which: string): Days => ({
    from: `${which}-01`,
    to: addDays(`${addMonth(which, 1)}-01`, -1),
  });

  const bills = (
    await all<{
      id: string;
      date: string;
      at: string;
      customer: string | null;
      by: string;
      total: string;
      cancelled: boolean;
    }>(sql`
      select b.id, b.business_date::text as date, extract(epoch from b.created_at)::text as at,
             b.customer_id as customer, u.name as by, b.grand_total_paise::text as total,
             exists (select 1 from bill_cancellations c where c.bill_id = b.id) as cancelled
        from bills b join users u on u.id = b.created_by`)
  ).map((row): Bill => ({
    id: row.id,
    date: row.date,
    at: Number(row.at) * 1000,
    customerId: row.customer,
    by: row.by,
    total: Number(row.total),
    cancelled: row.cancelled,
  }));
  const good = bills.filter((bill) => !bill.cancelled);
  const billOf = new Map(good.map((bill) => [bill.id, bill]));

  const notes = (
    await all<{ bill: string; date: string; at: string; refund: string }>(sql`
      select bill_id as bill, business_date::text as date,
             extract(epoch from created_at)::text as at, refund_paise::text as refund
        from credit_notes`)
  ).map((row): Note => ({
    billId: row.bill,
    date: row.date,
    at: Number(row.at) * 1000,
    refund: Number(row.refund),
  }));

  const lines = (
    await all<{
      bill: string;
      date: string;
      item: string;
      total: string;
      taxable: string;
      quantity: string | null;
      cost: string | null;
    }>(sql`
      select l.bill_id as bill, b.business_date::text as date, l.item_id as item,
             l.total_paise::text as total, l.taxable_paise::text as taxable,
             l.stock_quantity::text as quantity, l.unit_cost::text as cost
        from bill_lines l join bills b on b.id = l.bill_id
      union all
      select l.bill_id, n.business_date::text, l.item_id, (-r.total_paise)::text,
             (-r.taxable_paise)::text, (-r.stock_quantity)::text, l.unit_cost::text
        from credit_note_lines r join credit_notes n on n.id = r.credit_note_id
        join bill_lines l on l.id = r.bill_line_id`)
  )
    .filter((row) => billOf.has(row.bill))
    .map((row): Line => ({
      billId: row.bill,
      date: row.date,
      itemId: row.item,
      customerId: billOf.get(row.bill)?.customerId ?? null,
      total: Number(row.total),
      taxable: Number(row.taxable),
      quantity: Number(row.quantity ?? 0),
      cost: row.cost === null ? null : Number(row.cost),
    }));

  const items = await all<{ id: string; name: string; hindi: string | null; category: string }>(
    sql`select i.id, i.name, i.hindi_name as hindi, coalesce(c.name, '') as category
          from items i left join categories c on c.id = i.category_id where i.kind = 'goods'`,
  );
  const itemNamed = (id: string) => items.find((item) => item.id === id);
  const customers = await all<{ id: string; name: string }>(sql`select id, name from customers`);
  const customerNamed = (id: string) => customers.find((one) => one.id === id)?.name ?? '';

  const inDays = ({ from, to }: Days) => ({
    bills: good.filter((bill) => bill.date >= from && bill.date <= to),
    notes: notes.filter((note) => note.date >= from && note.date <= to && billOf.has(note.billId)),
    lines: lines.filter((line) => line.date >= from && line.date <= to),
  });

  /** Net sales in paise, and the bills behind them. */
  const sales = (days: Days, until = Infinity) => {
    const rows = inDays(days);
    const counted = rows.bills.filter((bill) => bill.at <= until);
    const billed = sum(counted, (bill) => bill.total);
    const back = sum(
      rows.notes.filter((note) => note.at <= until),
      (note) => note.refund,
    );
    return {
      paise: billed - back,
      bills: counted.length,
      averagePaise: counted.length === 0 ? 0 : Math.round(billed / counted.length),
    };
  };

  /** Best first. */
  const itemsBy = (
    what: 'sales' | 'quantity' | 'profit' | 'margin',
    days: Days,
    customerId?: string,
  ) => {
    const own = inDays(days).lines.filter(
      (line) => customerId === undefined || line.customerId === customerId,
    );
    return items
      .map((item) => {
        const sold = own.filter((line) => line.itemId === item.id);
        const costed = sold.filter((line) => line.cost !== null);
        const taxable = sum(costed, (line) => line.taxable);
        const profit =
          taxable - sum(costed, (line) => movementValue(line.quantity, line.cost ?? 0));
        return {
          ...item,
          paise: sum(sold, (line) => line.total),
          quantity: sum(sold, (line) => line.quantity),
          profit,
          margin: taxable > 0 ? profit / taxable : 0,
        };
      })
      .filter((row) => row.paise > 0)
      .sort((a, b) =>
        what === 'sales'
          ? b.paise - a.paise
          : what === 'quantity'
            ? b.quantity - a.quantity
            : b[what] - a[what],
      );
  };

  const profit = (days: Days) => {
    const costed = inDays(days).lines.filter((line) => line.cost !== null);
    return sum(costed, (line) => line.taxable - movementValue(line.quantity, line.cost ?? 0));
  };

  const customersBy = (days: Days) => {
    const rows = inDays(days);
    const signed = [
      ...rows.bills.map((bill) => ({ id: bill.customerId, paise: bill.total })),
      ...rows.notes.map((note) => ({
        id: billOf.get(note.billId)?.customerId ?? null,
        paise: -note.refund,
      })),
    ].flatMap(({ id, paise }) => (id === null ? [] : [{ id, paise }]));
    return ranked(
      signed,
      (row) => row.id,
      (row) => row.paise,
    ).map(({ key, value }) => ({ id: key, name: customerNamed(key), paise: value }));
  };

  const lastBillOf = (customerId: string) =>
    good
      .filter((bill) => bill.customerId === customerId)
      .map((bill) => bill.date)
      .sort()
      .at(-1);
  const firstBillOf = (customerId: string) =>
    good
      .filter((bill) => bill.customerId === customerId)
      .map((bill) => bill.date)
      .sort()[0];
  /** Named customers whose last bill is at least this many days old. */
  const awayFor = (days: number) =>
    customers.filter(({ id }) => {
      const last = lastBillOf(id);
      return last !== undefined && daysBetween(last, today) >= days;
    });
  const buyersIn = (days: Days) => {
    const ids = [...new Set(inDays(days).bills.flatMap((bill) => bill.customerId ?? []))];
    const fresh = ids.filter((id) => (firstBillOf(id) ?? '') >= days.from);
    return { fresh: fresh.length, repeat: ids.length - fresh.length };
  };

  const weekdays = (days: Days) => {
    const first = good.map((bill) => bill.date).sort()[0] ?? days.from;
    const totals = new Map<number, { paise: number; days: number }>();
    for (
      let date = first > days.from ? first : days.from;
      date <= days.to && date <= today;
      date = addDays(date, 1)
    ) {
      const own = totals.get(weekdayOf(date)) ?? { paise: 0, days: 0 };
      totals.set(weekdayOf(date), {
        paise: own.paise + sales({ from: date, to: date }).paise,
        days: own.days + 1,
      });
    }
    return [...totals]
      .map(([weekday, own]) => ({ weekday, averagePaise: Math.round(own.paise / own.days) }))
      .sort((a, b) => b.averagePaise - a.averagePaise);
  };
  const bestDay = (days: Days) =>
    ranked(
      [
        ...inDays(days).bills.map((bill) => ({ date: bill.date, paise: bill.total })),
        ...inDays(days).notes.map((note) => ({ date: note.date, paise: -note.refund })),
      ],
      (row) => row.date,
      (row) => row.paise,
    )[0];
  const busiestHour = (days: Days) =>
    ranked(
      [
        ...inDays(days).bills.map((bill) => ({ at: bill.at, paise: bill.total })),
        ...inDays(days).notes.map((note) => ({ at: note.at, paise: -note.refund })),
      ],
      (row) => String(hourOf(row.at)),
      (row) => row.paise,
    )[0];
  const peopleByBills = (days: Days) =>
    ranked(
      inDays(days).bills,
      (bill) => bill.by,
      () => 1,
    );

  const payments = async ({ from, to }: Days) =>
    (
      await all<{ mode: string; paise: string }>(sql`
        select p.mode, sum(p.amount_paise)::text as paise
          from bill_payments p join bills b on b.id = p.bill_id
         where b.business_date between ${from} and ${to}
           and not exists (select 1 from bill_cancellations c where c.bill_id = b.id)
         group by p.mode order by sum(p.amount_paise) desc`)
    ).map((row) => ({ mode: row.mode, paise: Number(row.paise) }));

  // ---- Udhaar: what is unpaid is the newest of what was put on the account ----

  const ledgers = await all<{
    customer: string;
    kind: string;
    paise: string;
    due: string | null;
    date: string;
  }>(sql`
    select e.customer_id as customer, e.kind, e.amount_paise::text as paise,
           e.due_date::text as due, e.business_date::text as date
      from udhaar_entries e order by e.created_at, e.id`);
  const owing = customers
    .map(({ id, name }) => {
      const own = ledgers.filter((row) => row.customer === id);
      const balance = sum(own, (row) => Number(row.paise));
      let left = balance;
      let overdue = 0;
      for (const row of own.filter((entry) => Number(entry.paise) > 0).reverse()) {
        if (left <= 0) break;
        const unpaid = Math.min(left, Number(row.paise));
        if (row.due !== null && row.due < today) overdue += unpaid;
        left -= unpaid;
      }
      return { name, balance, overdue };
    })
    .filter((row) => row.balance > 0)
    .sort((a, b) => b.balance - a.balance);
  const collected = ({ from, to }: Days) =>
    -sum(
      ledgers.filter((row) => row.kind === 'payment' && row.date >= from && row.date <= to),
      (row) => Number(row.paise),
    );

  // ---- Staff ----

  const marks = await all<{
    name: string;
    date: string;
    status: string;
    late: boolean;
    overtime: number;
  }>(sql`
    select u.name, m.date::text as date, m.status, m.late, m.overtime_minutes as overtime
      from attendance_marks m join users u on u.id = m.user_id`);
  const attendance = (name: string, { from, to }: Days) => {
    const own = marks.filter((mark) => mark.name === name && mark.date >= from && mark.date <= to);
    const count = (status: string) => own.filter((mark) => mark.status === status).length;
    return {
      daysOff: count('absent') + count('paid_leave') + count('half_day') / 2,
      late: own.filter((mark) => mark.late).length,
      overtimeHours: sum(own, (mark) => mark.overtime) / 60,
    };
  };
  const pay = await all<{ name: string; month: string; paise: string }>(sql`
    select u.name, to_char(m.month, 'YYYY-MM') as month, m.payable_paise::text as paise
      from salary_months m join users u on u.id = m.user_id`);
  const accounts = await all<{ name: string; advance: string; due: string }>(sql`
    select u.name, a.advance_paise::text as advance, a.due_paise::text as due
      from salary_accounts a join users u on u.id = a.user_id`);

  // ---- Stock and purchases ----

  const shelf = await all<{ item: string; quantity: string; level: string | null }>(sql`
    select i.id as item, coalesce(s.quantity, 0)::text as quantity, l.low_stock_level::text as level
      from items i left join item_stock s on s.item_id = i.id
      left join item_branch_levels l on l.item_id = i.id
     where i.kind = 'goods' and i.archived_at is null`);
  const pace: Days = { from: addDays(today, -29), to: today };
  const stock = shelf.map((row) => {
    const own = inDays(pace).lines.filter((line) => line.itemId === row.item);
    const daysSold = new Set(own.filter((line) => line.total > 0).map((line) => line.date)).size;
    const sold = sum(own, (line) => line.quantity);
    const quantity = Number(row.quantity);
    return {
      name: itemNamed(row.item)?.name ?? '',
      hindi: itemNamed(row.item)?.hindi ?? null,
      quantity,
      low: row.level !== null && Number(row.level) > 0 && quantity <= Number(row.level),
      daysLeft: daysSold >= 3 && sold > 0 ? (Math.max(0, quantity) * 30) / sold : null,
    };
  });
  const bought = async ({ from, to }: Days) =>
    (
      await all<{ supplier: string; paise: string }>(sql`
        select s.name as supplier, sum(p.bill_total_paise)::text as paise
          from purchases p join suppliers s on s.id = p.supplier_id
         where p.bill_date between ${from} and ${to}
           and not exists (select 1 from purchase_cancellations c where c.purchase_id = p.id)
         group by s.name order by sum(p.bill_total_paise) desc`)
    ).map((row) => ({ name: row.supplier, paise: Number(row.paise) }));

  const lastMonth = addMonth(month, -1);
  // Questions about today, and about last month's pay, need a shop that has them.
  const missing = [
    ...(good.some((bill) => bill.date === today) ? [] : ['a bill today']),
    ...(pay.some((row) => row.month === lastMonth) ? [] : ["last month's salaries"]),
  ];

  return {
    now,
    today,
    missing,
    thisMonth: { from: `${month}-01`, to: today },
    lastMonth: monthDays(lastMonth),
    monthBefore: monthDays(addMonth(lastMonth, -1)),
    items,
    customers,
    sales,
    itemsBy,
    profit,
    customersBy,
    awayFor,
    lastBillOf,
    buyersIn,
    weekdays,
    bestDay,
    busiestHour,
    peopleByBills,
    paymentsLastMonth: await payments(monthDays(lastMonth)),
    owing,
    collected,
    attendance,
    payOf: (name: string, which: string) =>
      Number(pay.find((row) => row.name === name && row.month === which)?.paise ?? 0),
    accountOf: (name: string) => {
      const own = accounts.find((row) => row.name === name);
      return { advance: Number(own?.advance ?? 0), due: Number(own?.due ?? 0) };
    },
    stock,
    boughtLastMonth: await bought(monthDays(lastMonth)),
    cancelledIn: ({ from, to }: Days) =>
      bills.filter((bill) => bill.cancelled && bill.date >= from && bill.date <= to).length,
    returnedIn: (days: Days) => inDays(days).notes.map((note) => note.refund),
  };
}

export type Facts = Awaited<ReturnType<typeof readFacts>>;

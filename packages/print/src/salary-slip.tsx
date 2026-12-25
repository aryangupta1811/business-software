// A finalized month's salary slip (`05` #22, #24; P2.5), on A4 only: what was earned, what was taken
// off and what that leaves to pay, line by line, with the days it came from. The amounts are the
// ones that were locked; nothing is worked out again here except the two column totals.
import { formatPaise, type Paise, type SalarySlipPaper } from '@business-software/shared';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { amount, formatMonth } from './format.js';
import { LABELS, type Labels } from './labels.js';
import { Header, Meta } from './parts.js';
import { amountInWords } from './words.js';

interface Line {
  label: string;
  hint?: string;
  /** Above 0 is earned, below 0 is taken off. */
  paise: Paise;
}

function linesOf({ slip }: SalarySlipPaper, labels: Labels): Line[] {
  const words = labels.salary;
  const { rate } = slip;
  const daily = rate?.kind === 'daily' ? rate.amountPaise : null;
  const hours = slip.overtimeMinutes / 60;
  const lines: Line[] = [
    {
      label: words.basic,
      // A daily wage is paid by the day, to the half; a monthly salary by the days on the register.
      hint:
        daily === null
          ? words.ofDays(slip.daysOnRegister, slip.daysInMonth)
          : words.days(Math.round((2 * slip.basicPaise) / daily) / 2),
      paise: slip.basicPaise,
    },
  ];
  if (daily === null && slip.absentHalfDays > 0) {
    const hint = [words.days(slip.absentHalfDays / 2)];
    if (slip.leaveBeyondQuota > 0) {
      hint.push(words.leaveBeyond(slip.leaveBeyondQuota, slip.paidLeavesPerMonth));
    }
    lines.push({ label: words.absent, hint: hint.join(', '), paise: -slip.absentPaise });
  }
  if (slip.extraHalfDays > 0) {
    lines.push({
      label: words.offDayWork,
      hint: words.days(slip.extraHalfDays / 2),
      paise: slip.offDayWorkPaise,
    });
  }
  if (hours > 0) {
    lines.push({
      label: words.overtime,
      hint:
        slip.overtimeRatePaise === null
          ? words.overtimeUnpaid(hours)
          : words.overtimeAt(hours, formatPaise(slip.overtimeRatePaise)),
      paise: slip.overtimePaise,
    });
  }
  const added = slip.adjustments.filter(({ kind }) => kind === 'addition');
  const cut = slip.adjustments.filter(({ kind }) => kind !== 'addition');
  for (const { kind, reason, amountPaise } of [...added, ...cut]) {
    lines.push({
      label: words.adjustments[kind],
      hint: reason,
      paise: kind === 'addition' ? amountPaise : -amountPaise,
    });
  }
  if (slip.recoveryPaise > 0) lines.push({ label: words.recovery, paise: -slip.recoveryPaise });
  if (slip.roundOffPaise !== 0) lines.push({ label: labels.roundOff, paise: slip.roundOffPaise });
  return lines;
}

function Pay({ lines, labels }: { lines: readonly Line[]; labels: Labels }): ReactNode {
  const words = labels.salary;
  const sum = (sign: 1 | -1) =>
    lines.reduce((total, { paise }) => total + Math.max(0, sign * paise), 0);
  return (
    <table className="items entries">
      <thead>
        <tr>
          <th className="left">{labels.statement.details}</th>
          <th>{words.earned}</th>
          <th>{words.takenOff}</th>
        </tr>
      </thead>
      <tbody>
        {lines.map(({ label, hint, paise }, index) => (
          <tr key={index}>
            <td className="left name">
              {label}
              {hint !== undefined && <small> {hint}</small>}
            </td>
            <td>{paise >= 0 ? amount(paise) : ''}</td>
            <td>{paise < 0 ? amount(-paise) : ''}</td>
          </tr>
        ))}
      </tbody>
      <tbody className="sums">
        <tr>
          <td className="left">{labels.statement.totals}</td>
          <td>{amount(sum(1))}</td>
          <td>{amount(sum(-1))}</td>
        </tr>
      </tbody>
    </table>
  );
}

const COUNTS = [
  'present',
  'halfDay',
  'absent',
  'paidLeave',
  'weeklyOff',
  'holiday',
  'late',
] as const;

/** The slip as HTML, for a page with the A4 `printCss`. */
export function renderSalarySlip(doc: SalarySlipPaper): string {
  const labels = LABELS[doc.language];
  const words = labels.salary;
  const { slip, seller } = doc;
  return renderToStaticMarkup(
    <article className="bill a4 salary">
      <div className="top">
        <Header ctx={{ doc, labels, showGstin: true }} />
        <div className="doc">
          <h2 className="title">{slip.settlement ? words.settlement : words.title}</h2>
          <Meta
            rows={[
              [words.month, formatMonth(slip.month, doc.language)],
              ...(slip.rate === null
                ? []
                : [
                    [
                      words.rate,
                      words.rates[slip.rate.kind](formatPaise(slip.rate.amountPaise)),
                    ] as const,
                  ]),
            ]}
          />
        </div>
      </div>
      <section className="buyer">
        <h3>{words.employee}</h3>
        <p className="buyer-name">{doc.personName}</p>
        {seller.branchName !== seller.businessName && <p>{seller.branchName}</p>}
      </section>
      <Pay lines={linesOf(doc, labels)} labels={labels} />
      <div className="bottom">
        <section className="summary">
          <h3>{words.attendance}</h3>
          <table>
            <tbody>
              {COUNTS.map((key) => (
                <tr key={key}>
                  <td className="left">{words.counts[key]}</td>
                  <td>{slip.counts[key]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <div>
          <p className="closing">
            {words.payable}
            <strong>{formatPaise(slip.payablePaise)}</strong>
          </p>
          <p className="words">{amountInWords(slip.payablePaise, doc.language)}</p>
          {(slip.recoveryPaise > 0 || slip.advanceAfterPaise > 0) && (
            <p className="left-to-return">
              {words.advanceLeft}: <strong>{formatPaise(slip.advanceAfterPaise)}</strong>
            </p>
          )}
        </div>
      </div>
      <div className="signatures">
        <p className="sign-line">{words.signature}</p>
        <p className="sign-line">{labels.signatory}</p>
      </div>
    </article>,
  );
}

import { businessDate, whatsAppLink } from '@business-software/shared';
import { FileDown, MessageCircle } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../api/session';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { useDateWords } from '../lib/dates';
import { PdfStatus } from '../printing/pdf-status';
import { usePdf } from '../printing/use-pdf';

interface StatementProps {
  customer: { id: string; name: string; phone: string | null };
  onClose: () => void;
}

/**
 * A customer's statement for a period (P1.15 PR 2; `03` #14): download the PDF, then send it. The
 * app can't put a file in WhatsApp (ADR 0049), so the owner attaches the downloaded one there.
 */
export function StatementDialog({ open, ...props }: StatementProps & { open: boolean }) {
  const { t } = useTranslation();
  return (
    <Dialog wide open={open} title={t('udhaar.statement.title')} onClose={props.onClose}>
      <StatementForm {...props} />
    </Dialog>
  );
}

/** The first day of the month before `today`: this month and the last, as most shops settle. */
function startOfLastMonth(today: string): string {
  const [year = 0, month = 0] = today.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
}

function StatementForm({ customer, onClose }: StatementProps) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const session = useSession().data;
  const shop = session?.state === 'active' ? session.business.name : '';
  const today = businessDate(new Date());
  const [from, setFrom] = useState(() => startOfLastMonth(today));
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const pdf = usePdf();
  const path = `/api/udhaar/customers/${customer.id}/statement`;

  function check(): boolean {
    const wrong = from === '' || to === '' || from > to || to > today;
    setError(wrong ? t('udhaar.statement.badDates') : null);
    return !wrong;
  }

  function change(set: (date: string) => void, date: string) {
    set(date);
    setError(null);
    pdf.forget(path);
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (check()) void pdf.download(path, { from, to });
  }

  function share() {
    if (customer.phone === null || !check()) return;
    const text = t('udhaar.statement.message', {
      name: customer.name,
      shop,
      from: dates.day(from),
      to: dates.day(to),
    });
    window.open(whatsAppLink(customer.phone, text), '_blank', 'noopener');
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-muted">{t('udhaar.statement.lead')}</p>
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('udhaar.statement.from')} error={error ?? undefined}>
          {(props) => (
            <Input
              {...props}
              type="date"
              max={to === '' ? today : to}
              value={from}
              onChange={(event) => {
                change(setFrom, event.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('udhaar.statement.to')}>
          {(props) => (
            <Input
              {...props}
              type="date"
              min={from === '' ? undefined : from}
              max={today}
              value={to}
              onChange={(event) => {
                change(setTo, event.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <PdfStatus phase={pdf.phase(path)} />
      <p className="text-label text-muted">
        {customer.phone === null ? t('udhaar.statement.noPhone') : t('udhaar.statement.attach')}
      </p>
      <div className="mt-2 flex flex-wrap justify-end gap-3">
        <Button variant="ghost" onClick={onClose}>
          {t('udhaar.statement.close')}
        </Button>
        <Button variant="secondary" disabled={customer.phone === null} onClick={share}>
          <MessageCircle aria-hidden="true" />
          {t('billing.save.whatsApp')}
        </Button>
        <Button type="submit" aria-busy={pdf.phase(path) === 'making'}>
          <FileDown aria-hidden="true" />
          {t('printing.pdf.button')}
        </Button>
      </div>
    </form>
  );
}

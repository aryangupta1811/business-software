import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import type { PdfPhase } from './use-pdf';

/** How a Download PDF is going, in words, for the eye and for a screen reader. */
export function PdfStatus({ phase, className }: { phase: PdfPhase; className?: string }) {
  const { t } = useTranslation();
  if (phase === 'idle') return null;
  const problem = phase !== 'making' && phase !== 'done';
  return (
    <p
      role={problem ? 'alert' : 'status'}
      className={cn('text-label', problem ? 'text-danger' : 'text-muted', className)}
    >
      {t(`printing.pdf.${phase}`)}
    </p>
  );
}

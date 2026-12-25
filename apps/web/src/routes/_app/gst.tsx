import { GST_SPANS } from '@business-software/shared';
import { createFileRoute } from '@tanstack/react-router';
import { GstPage, type GstSearch } from '../../gst/gst-page';
import { monthOf } from '../../lib/search';

/** Module 02 #18: the month's or quarter's GST figures, and the accountant's Excel file (P1.17). */
export const Route = createFileRoute('/_app/gst')({
  component: Page,
  staticData: { titleKey: 'gst.title', permission: 'settings.manage' },
  validateSearch: (search: Record<string, unknown>): GstSearch => ({
    month: monthOf(search.month),
    span: GST_SPANS.find((known) => known === search.span),
    gstin: typeof search.gstin === 'string' ? search.gstin : undefined,
  }),
});

function Page() {
  const navigate = Route.useNavigate();
  return (
    <GstPage
      search={Route.useSearch()}
      onSearch={(search) => void navigate({ search, replace: true })}
    />
  );
}

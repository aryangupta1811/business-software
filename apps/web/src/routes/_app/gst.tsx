import { GST_SPANS } from '@business-software/shared';
import { createFileRoute } from '@tanstack/react-router';
import { GstPage, type GstSearch } from '../../gst/gst-page';

/** Module 02 #18: the month's or quarter's GST figures, and the accountant's Excel file (P1.17). */
export const Route = createFileRoute('/_app/gst')({
  component: Page,
  staticData: { titleKey: 'gst.title', permission: 'settings.manage' },
  validateSearch: (search: Record<string, unknown>): GstSearch => {
    const span = GST_SPANS.find((known) => known === search.span);
    return {
      ...(typeof search.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month)
        ? { month: search.month }
        : {}),
      ...(span !== undefined && { span }),
      ...(typeof search.gstin === 'string' && { gstin: search.gstin }),
    };
  },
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

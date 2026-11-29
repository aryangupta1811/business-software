import type { UseQueryResult } from '@tanstack/react-query';
import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';

/**
 * A widget that fails shows its own error and a "Try again", and the others keep working
 * (08 #16). Failing includes an answer the widget can't read, so a broken widget never takes the
 * page down with it.
 */
class Boundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Failed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p>{t('dashboard.failed')}</p>
      <Button variant="secondary" onClick={onRetry}>
        {t('dashboard.retry')}
      </Button>
    </div>
  );
}

/** A card with a title, that loads, fails and fills in by itself. */
export function WidgetFrame<T>({
  title,
  query,
  className,
  children,
}: {
  title: string;
  query: UseQueryResult<T>;
  className?: string;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const retry = () => {
    void query.refetch();
  };
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle level={2}>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <Failed onRetry={retry} />
        ) : query.data === undefined ? (
          <p className="text-muted">{t('dashboard.loading')}</p>
        ) : (
          // Keyed by the data, so a retry after a render failure gets a clean boundary.
          <Boundary key={query.dataUpdatedAt} fallback={<Failed onRetry={retry} />}>
            {children(query.data)}
          </Boundary>
        )}
      </CardContent>
    </Card>
  );
}

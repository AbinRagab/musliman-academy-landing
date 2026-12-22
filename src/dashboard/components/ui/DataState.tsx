import type { ReactNode } from 'react';
import DashboardSkeleton from '../DashboardSkeleton';
import EmptyState from '../EmptyState';
import Button from './Button';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

export type DataStatus = 'loading' | 'error' | 'empty' | 'ready';

type DataStateProps = {
  status: DataStatus;
  /** Shown under "Couldn't load …"; keep it short and free of personal data. */
  error?: string | null;
  onRetry?: () => void;
  /** What failed to load, e.g. "payments". */
  subject?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  skeletonRows?: number;
  children?: ReactNode;
};

/**
 * Every data panel shows one of four states: loading, error with Retry, empty, or the data.
 * Errors are never shown as "no records".
 */
export default function DataState({
  status,
  error,
  onRetry,
  subject,
  emptyTitle = 'Nothing here yet',
  emptyDescription = '',
  emptyAction,
  skeletonRows = 4,
  children,
}: DataStateProps) {
  const { t } = useDashboardLanguage();
  if (status === 'loading') return <DashboardSkeleton rows={skeletonRows} label={t('Loading records')} />;
  if (status === 'error') {
    return (
      <div className="dashboard-data-error" role="alert">
        <strong>{subject ? t("Couldn't load {{subject}}", { subject: t(subject) }) : t("Couldn't load")}</strong>
        {error && <p>{error}</p>}
        {onRetry && <Button variant="secondary" size="sm" iconStart="refresh" onClick={onRetry}>{t('Retry')}</Button>}
      </div>
    );
  }
  if (status === 'empty') return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  return <>{children}</>;
}

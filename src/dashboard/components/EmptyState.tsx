import Icon from '../../components/Icon';
import type { ReactNode } from 'react';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

export default function EmptyState({
  title,
  description,
  action,
  headingLevel = 2,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  /** 1 when the empty state is the whole page (e.g. not found), so the page keeps one h1. */
  headingLevel?: 1 | 2;
}) {
  const { t } = useDashboardLanguage();

  return (
    <div className="dashboard-empty">
      <div className="dashboard-empty__icon">
        <Icon name="sparkles" />
      </div>
      {headingLevel === 1 ? <h1>{t(title)}</h1> : <h2>{t(title)}</h2>}
      <p>{t(description)}</p>
      {action}
    </div>
  );
}

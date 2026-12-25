// Small display components shared by the admin list pages.
import type { ReactNode } from 'react';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

export function DetailCell({ primary, secondary }: { primary: ReactNode; secondary?: ReactNode }) {
  return (
    <div className="admin-detail-cell">
      <strong>{primary}</strong>
      {secondary && <span>{secondary}</span>}
    </div>
  );
}

export function FieldValue({ label, value }: { label: string; value: ReactNode }) {
  const { t } = useDashboardLanguage();

  return (
    <span>
      {t(label)}
      <strong>{typeof value === 'string' ? t(value) : value || '-'}</strong>
    </span>
  );
}

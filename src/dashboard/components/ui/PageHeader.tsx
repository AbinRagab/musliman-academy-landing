import type { ReactNode } from 'react';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

type PageHeaderProps = {
  title: string;
  /** Optional: only when it tells the reader something the title does not. */
  subtitle?: string;
  /** Optional small label above the title; avoid repeating the area or title. */
  eyebrow?: string;
  actions?: ReactNode;
  /** Area tabs or other navigation shown under the title row. */
  tabs?: ReactNode;
};

export default function PageHeader({ title, subtitle, eyebrow, actions, tabs }: PageHeaderProps) {
  const { t } = useDashboardLanguage();
  return (
    <header className="dashboard-page-header">
      <div className="dashboard-page-header__text">
        {eyebrow && <span className="dashboard-eyebrow">{t(eyebrow)}</span>}
        <h1>{t(title)}</h1>
        {subtitle && <p>{t(subtitle)}</p>}
      </div>
      {/* Actions stay a direct child: existing layout rules target the header's children. */}
      {actions}
      {tabs && <div className="dashboard-page-header__tabs">{tabs}</div>}
    </header>
  );
}

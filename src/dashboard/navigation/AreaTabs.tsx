import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import type { DashboardRole } from '../types';
import { locate, visibleAreas } from './navigation';

/**
 * Links between the pages of the current area (e.g. Sessions: Timetable · Classes · Trials · Attendance).
 * Each tab is a real link to an existing URL, so refresh, back/forward and sharing behave as before.
 * Rendered only when the area has more than one tab the person may open.
 */
export default function AreaTabs({ role }: { role: DashboardRole }) {
  const { t } = useDashboardLanguage();
  const { role: authRole } = useAuth();
  const { pathname } = useLocation();
  const areas = visibleAreas(role, authRole);
  const current = locate(areas, pathname);
  if (!current) return null;
  const related = current.area.related ?? [];
  if (current.area.tabs.length < 2 && related.length === 0) return null;
  return (
    <nav className="dashboard-area-tabs" aria-label={t('{{area}} pages', { area: t(current.area.label) })}>
      {current.area.tabs.map((tab) => {
        const active = current.tab?.id === tab.id;
        // aria-current comes from the navigation model, so detail pages (e.g. a student record) keep their tab marked.
        return (
          <Link
            key={tab.id}
            to={tab.path}
            className={`dashboard-area-tabs__link ${active ? 'is-active' : ''}`.trim()}
            aria-current={active ? (tab.path === pathname.replace(/\/+$/, '') ? 'page' : 'true') : undefined}
          >
            {t(tab.label)}
          </Link>
        );
      })}
      {related.map((link) => (
        // A shortcut to a page in another area: a plain link, never marked as the current page here.
        <Link key={link.id} to={link.path} className="dashboard-area-tabs__link dashboard-area-tabs__link--related">
          {t(link.label)}
        </Link>
      ))}
    </nav>
  );
}

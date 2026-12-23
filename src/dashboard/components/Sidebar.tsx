import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import Icon from '../../components/Icon';
import type { DashboardRole } from '../types';
import { DashboardLanguageSelect, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { useAuth } from '../auth/AuthProvider';
import { areaHref, locate, visibleAreas } from '../navigation/navigation';

type SidebarProps = {
  role: DashboardRole;
  /** The viewport shows the navigation as a drawer (below the docked-sidebar width). */
  isDrawer: boolean;
  isOpen: boolean;
  onClose: () => void;
  onNavigate: () => void;
};

export const DASHBOARD_SIDEBAR_ID = 'dashboard-sidebar';

export default function Sidebar({ role, isDrawer, isOpen, onClose, onNavigate }: SidebarProps) {
  const { t } = useDashboardLanguage();
  const { role: authRole } = useAuth();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  // Areas group existing pages; each link opens the area's first page this person may open.
  const areas = visibleAreas(role, authRole);
  const activeArea = locate(areas, pathname)?.area.id;
  const hiddenDrawer = isDrawer && !isOpen;

  useEffect(() => {
    if (isDrawer && isOpen) closeButtonRef.current?.focus();
  }, [isDrawer, isOpen]);

  return (
    <>
      <aside
        id={DASHBOARD_SIDEBAR_ID}
        className={`dashboard-sidebar ${isOpen ? 'is-open' : ''}`}
        // A closed drawer is out of the tab order and cannot catch taps or clicks.
        inert={hiddenDrawer || undefined}
        aria-hidden={hiddenDrawer || undefined}
        role={isDrawer && isOpen ? 'dialog' : undefined}
        aria-modal={isDrawer && isOpen ? true : undefined}
        aria-label={isDrawer && isOpen ? t('Dashboard menu') : undefined}
      >
        <div className="dashboard-sidebar__brand">
          <img src="/assets/musliman-logo-dark-bg-transparent.png" alt={t('Musliman Academy')} />
          {isDrawer ? (
            <button ref={closeButtonRef} className="dashboard-sidebar__close" type="button" aria-label={t('Close dashboard menu')} onClick={onClose}>
              <Icon name="x" size={20} />
            </button>
          ) : null}
        </div>
        {isDrawer ? <DashboardLanguageSelect className="dashboard-language-select--sidebar" /> : null}
        <nav
          className="dashboard-sidebar__nav"
          aria-label={t('{{role}} dashboard navigation', { role: t(roleLabel(role)) })}
        >
          {areas.map((area) => {
            const active = area.id === activeArea;
            return (
              <Link
                key={area.id}
                to={areaHref(area)}
                onClick={onNavigate}
                // "page" when the link is this exact page; "true" when it is the area of the current page.
                aria-current={active ? (areaHref(area) === pathname.replace(/\/+$/, '') ? 'page' : 'true') : undefined}
                className={`dashboard-sidebar__link ${active ? 'is-active' : ''}`.trim()}
              >
                <Icon name={area.icon} size={19} />
                <span>{t(area.label)}</span>
              </Link>
            );
          })}
        </nav>
        <div className="dashboard-sidebar__quote">
          <span>{t('Quran Reflection')}</span>
          <p>{t('“And say, My Lord, increase me in knowledge.”')}</p>
          <small>{t('Surah Taha 20:114')}</small>
        </div>
      </aside>
      {/* Only rendered while the drawer is open, so nothing invisible is left over the page. */}
      {isDrawer && isOpen ? <div className="dashboard-sidebar-backdrop is-open" aria-hidden="true" onClick={onClose} /> : null}
    </>
  );
}

function roleLabel(role: DashboardRole) {
  return role === 'admin' ? 'Admin' : role === 'teacher' ? 'Teacher' : 'Student';
}

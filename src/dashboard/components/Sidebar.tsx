import { useEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import Icon from '../../components/Icon';
import type { DashboardRole } from '../types';
import { DashboardLanguageSelect, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { useAuth } from '../auth/AuthProvider';
import { canAccessAdminPath } from '../auth/accessControl';

type SidebarLink = {
  label: string;
  path: string;
  icon: string;
};

const linksByRole: Record<DashboardRole, SidebarLink[]> = {
  admin: [
    { label: 'Dashboard', path: '/dashboard/admin', icon: 'chart' },
    { label: 'Operations', path: '/dashboard/admin/operations', icon: 'clipboardCheck' },
    { label: 'Timetable', path: '/dashboard/admin/timetable', icon: 'calendar' },
    { label: 'Leads CRM', path: '/dashboard/admin/leads', icon: 'phone' },
    { label: 'Students', path: '/dashboard/admin/students', icon: 'student' },
    { label: 'Teachers', path: '/dashboard/admin/teachers', icon: 'teacher' },
    { label: 'Trial Classes', path: '/dashboard/admin/free-trials', icon: 'gift' },
    { label: 'Classes', path: '/dashboard/admin/classes', icon: 'calendar' },
    { label: 'Attendance', path: '/dashboard/admin/attendance', icon: 'clipboard' },
    { label: 'Compliance', path: '/dashboard/admin/compliance', icon: 'shieldCheck' },
    { label: 'Reports', path: '/dashboard/admin/reports', icon: 'report' },
    { label: 'Accounts & Roles', path: '/dashboard/admin/accounts', icon: 'shieldCheck' },
    { label: 'Payments', path: '/dashboard/admin/payments', icon: 'award' },
    { label: 'Teacher Pay', path: '/dashboard/admin/payroll', icon: 'report' },
    { label: 'Settings', path: '/dashboard/admin/settings', icon: 'sparkles' },
  ],
  student: [
    { label: 'Dashboard', path: '/dashboard/student', icon: 'chart' },
    { label: 'Schedule', path: '/dashboard/student/schedule', icon: 'calendar' },
    { label: 'Timetable', path: '/dashboard/student/timetable', icon: 'calendar' },
    { label: 'My Classes', path: '/dashboard/student/classes', icon: 'calendar' },
    { label: 'Free Trial', path: '/dashboard/student/free-trial', icon: 'gift' },
    { label: 'Attendance', path: '/dashboard/student/attendance', icon: 'clipboard' },
    { label: 'Homework', path: '/dashboard/student/homework', icon: 'document' },
    { label: 'Progress', path: '/dashboard/student/progress', icon: 'progress' },
    { label: 'Messages', path: '/dashboard/student/messages', icon: 'message' },
    { label: 'Payments', path: '/dashboard/student/payments', icon: 'award' },
    { label: 'Profile', path: '/dashboard/student/profile', icon: 'user' },
    { label: 'Settings', path: '/dashboard/student/settings', icon: 'sparkles' },
  ],
  teacher: [
    { label: 'Dashboard', path: '/dashboard/teacher', icon: 'chart' },
    { label: 'My Sessions', path: '/dashboard/teacher/sessions', icon: 'video' },
    { label: 'Timetable', path: '/dashboard/teacher/timetable', icon: 'calendar' },
    { label: 'Schedule', path: '/dashboard/teacher/schedule', icon: 'calendar' },
    { label: 'My Classes', path: '/dashboard/teacher/classes', icon: 'calendar' },
    { label: 'Attendance', path: '/dashboard/teacher/attendance', icon: 'clipboard' },
    { label: 'Student Evaluations', path: '/dashboard/teacher/evaluations', icon: 'star' },
    { label: 'My Students', path: '/dashboard/teacher/students', icon: 'users' },
    { label: 'Free Trials', path: '/dashboard/teacher/free-trials', icon: 'gift' },
    { label: 'Messages', path: '/dashboard/teacher/messages', icon: 'message' },
    { label: 'Reports', path: '/dashboard/teacher/reports', icon: 'report' },
    { label: 'Hours & Earnings', path: '/dashboard/teacher/earnings', icon: 'award' },
    { label: 'Profile', path: '/dashboard/teacher/profile', icon: 'user' },
    { label: 'Settings', path: '/dashboard/teacher/settings', icon: 'sparkles' },
  ],
};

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
  const visibleLinks =
    role === 'admin' ? linksByRole.admin.filter((link) => canAccessAdminPath(authRole, link.path)) : linksByRole[role];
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
          <img src="/assets/musliman-logo-dark-bg-transparent.png" alt="Musliman Academy" />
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
          {visibleLinks.map((link) => (
            <NavLink
              key={link.label}
              to={link.path}
              end={link.path === `/dashboard/${role}` || link.path === '/dashboard/admin'}
              onClick={onNavigate}
              className={({ isActive }) => `dashboard-sidebar__link ${isActive ? 'is-active' : ''}`}
            >
              <Icon name={link.icon} size={19} />
              <span>{t(link.label)}</span>
            </NavLink>
          ))}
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

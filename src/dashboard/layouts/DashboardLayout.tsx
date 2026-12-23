import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import type { DashboardRole } from '../types';
import '../styles/tokens.css';
import '../styles/dashboard.css';
import '../styles/navigation.css';
import Sidebar from '../components/Sidebar';
import Topbar from '../components/Topbar';
import AreaTabs from '../navigation/AreaTabs';

type DashboardLayoutProps = {
  role: DashboardRole;
  children?: ReactNode;
};

// Below this width the navigation is a drawer; from it upwards the sidebar is
// docked beside the content. Keep in sync with the shell block at the end of
// dashboard.css (max-width: 1023.98px).
export const DASHBOARD_DRAWER_QUERY = '(max-width: 1023.98px)';

function subscribeDrawerQuery(onChange: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const query = window.matchMedia(DASHBOARD_DRAWER_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function isDrawerViewport() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.(DASHBOARD_DRAWER_QUERY).matches);
}

export default function DashboardLayout({ role, children }: DashboardLayoutProps) {
  const isDrawer = useSyncExternalStore(subscribeDrawerQuery, isDrawerViewport, () => false);
  const [requestedOpen, setRequestedOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  // The drawer can only be open while the viewport uses it. Widening the window
  // (or rotating a tablet) therefore never leaves an open state behind.
  const sidebarOpen = isDrawer && requestedOpen;

  const closeSidebar = useCallback((restoreFocus = true) => {
    setRequestedOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => menuButtonRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!isDrawer) setRequestedOpen(false);
  }, [isDrawer]);

  // Navigating closes the drawer (focus moves to the new page, not back to the menu button).
  useEffect(() => {
    setRequestedOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeSidebar();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [closeSidebar, sidebarOpen]);

  return (
    <div className={`dashboard-shell${sidebarOpen ? ' is-drawer-open' : ''}`}>
      <Sidebar role={role} isDrawer={isDrawer} isOpen={sidebarOpen} onClose={() => closeSidebar()} onNavigate={() => closeSidebar(false)} />
      <div className="dashboard-main" inert={sidebarOpen || undefined}>
        <Topbar role={role} onOpenSidebar={() => setRequestedOpen(true)} menuButtonRef={menuButtonRef} menuOpen={sidebarOpen} />
        <main className="dashboard-content">
          <AreaTabs role={role} />
          {children || <Outlet />}
        </main>
      </div>
    </div>
  );
}

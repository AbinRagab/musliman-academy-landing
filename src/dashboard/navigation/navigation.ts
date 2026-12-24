import type { DashboardRole } from '../types';
import { canAccessAdminPath } from '../auth/accessControl';
import type { AuthRole } from '../auth/AuthProvider';

/**
 * Single source for the dashboard navigation (sidebar areas and in-page area tabs).
 * Areas only GROUP existing URLs: every tab points at a route that already exists,
 * so bookmarks, deep links and permissions are unchanged. Admin tabs are shown only
 * when canAccessAdminPath() allows them; an area with no visible tab is hidden.
 */
export type NavTab = {
  id: string;
  label: string;
  path: string;
  /** Extra path prefixes that belong to this tab (detail pages such as /students/:id). */
  prefixes?: string[];
  /**
   * Other URLs that open the same page. The tab links to the first of path/aliases the person may open,
   * and every one of them highlights the tab (Phase 3: /operations opens the Today workspace).
   */
  aliases?: string[];
};

export type NavArea = {
  id: string;
  label: string;
  icon: string;
  tabs: NavTab[];
  /** Reserved areas that are not shown yet (Training, until Phase 8). */
  hidden?: boolean;
  /** Extra path prefixes that belong to the area but to no tab (e.g. session details). */
  prefixes?: string[];
  /**
   * Shortcuts to pages that belong to another area, shown after the tabs (e.g. Admissions → Trials,
   * which lives under Sessions). They never make this area active.
   */
  related?: NavTab[];
};

const A = '/dashboard/admin';
const T = '/dashboard/teacher';
const S = '/dashboard/student';

export const navigation: Record<DashboardRole, NavArea[]> = {
  admin: [
    { id: 'overview', label: 'Overview', icon: 'layoutDashboard', tabs: [
      // Phase 3: Dashboard and Operations are one Today workspace; both URLs keep working with their own access.
      { id: 'today', label: 'Today', path: A, aliases: [`${A}/operations`] },
    ] },
    { id: 'admissions', label: 'Admissions', icon: 'phone', tabs: [
      // Phase 4 (decision D1): two queues. /leads stays the student queue, so existing links keep working.
      { id: 'leads', label: 'Student Admissions', path: `${A}/leads` },
      { id: 'training-applications', label: 'Teacher Training Applications', path: `${A}/leads/training` },
    ], related: [
      // Owner decision: Trials stay under Sessions, with direct access from Admissions.
      { id: 'trials', label: 'Trials', path: `${A}/free-trials` },
    ] },
    { id: 'students', label: 'Students', icon: 'student', tabs: [
      { id: 'students', label: 'Students', path: `${A}/students`, prefixes: [`${A}/students/`] },
    ] },
    { id: 'teachers', label: 'Teachers', icon: 'teacher', tabs: [
      { id: 'teachers', label: 'Teachers', path: `${A}/teachers`, prefixes: [`${A}/teachers/`] },
    ] },
    { id: 'sessions', label: 'Sessions', icon: 'calendar', prefixes: [`${A}/sessions/`], tabs: [
      { id: 'timetable', label: 'Timetable', path: `${A}/timetable` },
      { id: 'classes', label: 'Classes', path: `${A}/classes` },
      { id: 'trials', label: 'Trials', path: `${A}/free-trials` },
      { id: 'attendance', label: 'Attendance', path: `${A}/attendance` },
    ] },
    { id: 'training', label: 'Training', icon: 'graduationCap', hidden: true, tabs: [] },
    { id: 'finance', label: 'Finance', icon: 'wallet', tabs: [
      { id: 'payments', label: 'Payments', path: `${A}/payments` },
      { id: 'payroll', label: 'Teacher Pay', path: `${A}/payroll` },
    ] },
    { id: 'reports', label: 'Reports', icon: 'report', tabs: [
      { id: 'reports', label: 'Reports', path: `${A}/reports` },
    ] },
    { id: 'settings', label: 'Settings', icon: 'settings', tabs: [
      { id: 'accounts', label: 'Accounts & Roles', path: `${A}/accounts` },
      { id: 'compliance', label: 'Compliance', path: `${A}/compliance` },
      { id: 'general', label: 'General', path: `${A}/settings` },
    ] },
  ],
  teacher: [
    { id: 'dashboard', label: 'Dashboard', icon: 'layoutDashboard', tabs: [{ id: 'dashboard', label: 'Dashboard', path: T }] },
    { id: 'schedule', label: 'Schedule', icon: 'calendar', tabs: [
      { id: 'sessions', label: 'My Sessions', path: `${T}/sessions` },
      { id: 'timetable', label: 'Timetable', path: `${T}/timetable` },
      { id: 'schedule', label: 'Schedule', path: `${T}/schedule` },
      { id: 'classes', label: 'My Classes', path: `${T}/classes` },
    ] },
    { id: 'attendance', label: 'Attendance', icon: 'clipboard', tabs: [{ id: 'attendance', label: 'Attendance', path: `${T}/attendance` }] },
    { id: 'evaluations', label: 'Student Evaluations', icon: 'star', tabs: [{ id: 'evaluations', label: 'Student Evaluations', path: `${T}/evaluations` }] },
    { id: 'students', label: 'My Students', icon: 'users', tabs: [{ id: 'students', label: 'My Students', path: `${T}/students` }] },
    { id: 'free-trials', label: 'Free Trials', icon: 'gift', tabs: [{ id: 'free-trials', label: 'Free Trials', path: `${T}/free-trials` }] },
    { id: 'messages', label: 'Messages', icon: 'message', tabs: [{ id: 'messages', label: 'Messages', path: `${T}/messages` }] },
    { id: 'reports', label: 'Reports', icon: 'report', tabs: [{ id: 'reports', label: 'Reports', path: `${T}/reports` }] },
    { id: 'earnings', label: 'Hours & Earnings', icon: 'wallet', tabs: [{ id: 'earnings', label: 'Hours & Earnings', path: `${T}/earnings` }] },
    { id: 'account', label: 'Account', icon: 'user', tabs: [
      { id: 'profile', label: 'Profile', path: `${T}/profile` },
      { id: 'settings', label: 'Settings', path: `${T}/settings` },
    ] },
  ],
  student: [
    { id: 'dashboard', label: 'Dashboard', icon: 'layoutDashboard', tabs: [{ id: 'dashboard', label: 'Dashboard', path: S }] },
    { id: 'schedule', label: 'Schedule', icon: 'calendar', tabs: [
      { id: 'schedule', label: 'Schedule', path: `${S}/schedule` },
      { id: 'timetable', label: 'Timetable', path: `${S}/timetable` },
      { id: 'classes', label: 'My Classes', path: `${S}/classes` },
    ] },
    { id: 'free-trial', label: 'Free Trial', icon: 'gift', tabs: [{ id: 'free-trial', label: 'Free Trial', path: `${S}/free-trial` }] },
    { id: 'attendance', label: 'Attendance', icon: 'clipboard', tabs: [{ id: 'attendance', label: 'Attendance', path: `${S}/attendance` }] },
    { id: 'homework', label: 'Homework', icon: 'document', tabs: [{ id: 'homework', label: 'Homework', path: `${S}/homework` }] },
    { id: 'progress', label: 'Progress', icon: 'progress', tabs: [{ id: 'progress', label: 'Progress', path: `${S}/progress` }] },
    { id: 'messages', label: 'Messages', icon: 'message', tabs: [{ id: 'messages', label: 'Messages', path: `${S}/messages` }] },
    { id: 'payments', label: 'Payments', icon: 'wallet', tabs: [{ id: 'payments', label: 'Payments', path: `${S}/payments` }] },
    { id: 'account', label: 'Account', icon: 'user', tabs: [
      { id: 'profile', label: 'Profile', path: `${S}/profile` },
      { id: 'settings', label: 'Settings', path: `${S}/settings` },
    ] },
  ],
};

/** Areas and tabs this person may see, in order. Hidden areas and areas without a visible tab are dropped. */
export function visibleAreas(role: DashboardRole, authRole: AuthRole | null | undefined): NavArea[] {
  return navigation[role]
    .filter((area) => !area.hidden)
    .map((area) => {
      const allowedPath = (path: string) => role !== 'admin' || canAccessAdminPath(authRole, path);
      const resolve = (tab: NavTab): NavTab | null => {
        const path = [tab.path, ...(tab.aliases ?? [])].find(allowedPath);
        return path ? { ...tab, path, aliases: [tab.path, ...(tab.aliases ?? [])].filter((p) => p !== path) } : null;
      };
      const resolved = (tabs: NavTab[] | undefined) => tabs?.map(resolve).filter((tab): tab is NavTab => tab !== null);
      return { ...area, tabs: resolved(area.tabs) ?? [], related: resolved(area.related) };
    })
    .filter((area) => area.tabs.length > 0);
}

/** Where the area's sidebar link goes: its first tab the person can open. */
export const areaHref = (area: NavArea) => area.tabs[0].path;

const normalise = (pathname: string) => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname);

/** The area and tab for a URL (longest match wins; detail pages match their prefixes). */
export function locate(areas: NavArea[], pathname: string): { area: NavArea; tab: NavTab | null } | null {
  const path = normalise(pathname);
  let best: { area: NavArea; tab: NavTab | null; score: number } | null = null;
  const consider = (area: NavArea, tab: NavTab | null, candidate: string, exact: boolean) => {
    const hit = exact ? path === candidate : path.startsWith(candidate);
    if (hit && (!best || candidate.length > best.score)) best = { area, tab, score: candidate.length };
  };
  for (const area of areas) {
    for (const tab of area.tabs) {
      consider(area, tab, tab.path, true);
      for (const alias of tab.aliases ?? []) consider(area, tab, alias, true);
      // Sub-routes of a tab (e.g. /teacher/sessions/123) belong to it, but the bare role home only matches exactly.
      if (!/^\/dashboard\/(admin|teacher|student)$/.test(tab.path)) consider(area, tab, `${tab.path}/`, false);
      for (const prefix of tab.prefixes ?? []) consider(area, tab, prefix, false);
    }
    for (const prefix of area.prefixes ?? []) consider(area, null, prefix, false);
  }
  if (!best) return null;
  const found = best as { area: NavArea; tab: NavTab | null };
  return { area: found.area, tab: found.tab };
}

/** Every URL the pre-Phase-2 sidebars linked to; used by tests to prove nothing was lost. */
export const legacySidebarPaths: Record<DashboardRole, string[]> = {
  admin: ['', '/operations', '/timetable', '/leads', '/students', '/teachers', '/free-trials', '/classes', '/attendance', '/compliance', '/reports', '/accounts', '/payments', '/payroll', '/settings'].map((p) => `${A}${p}`),
  student: ['', '/schedule', '/timetable', '/classes', '/free-trial', '/attendance', '/homework', '/progress', '/messages', '/payments', '/profile', '/settings'].map((p) => `${S}${p}`),
  teacher: ['', '/sessions', '/timetable', '/schedule', '/classes', '/attendance', '/evaluations', '/students', '/free-trials', '/messages', '/reports', '/earnings', '/profile', '/settings'].map((p) => `${T}${p}`),
};

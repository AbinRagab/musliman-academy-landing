import { describe, expect, it } from 'vitest';
import { adminAreaAccess, canAccessAdminPath } from '../auth/accessControl';
import type { AuthRole } from '../auth/AuthProvider';
import { areaHref, legacySidebarPaths, locate, navigation, visibleAreas } from './navigation';

const staffRoles: AuthRole[] = ['super_admin', 'admin', 'academic_manager', 'admissions', 'finance', 'viewer'];
// Every URL a tab opens, including aliases (Phase 3: /operations opens the Today tab).
// Tabs added after Phase 2 (they are new pages, not renamed ones). Phase 4 split Admissions into two queues.
const addedTabs: Record<'admin' | 'teacher' | 'student', string[]> = { admin: ['/dashboard/admin/leads/training'], teacher: [], student: [] };
const allTabPaths = (role: 'admin' | 'teacher' | 'student') => navigation[role].flatMap((area) => area.tabs.flatMap((tab) => [tab.path, ...(tab.aliases ?? [])]));

describe('navigation model', () => {
  it('N1: at most 10 visible top-level items per role; one schedule area each', () => {
    expect(visibleAreas('admin', 'super_admin').length).toBeLessThanOrEqual(10);
    expect(visibleAreas('teacher', 'teacher').length).toBeLessThanOrEqual(10);
    expect(visibleAreas('student', 'student').length).toBeLessThanOrEqual(10);
    expect(visibleAreas('admin', 'super_admin').map((a) => a.id)).toEqual(['overview', 'admissions', 'students', 'teachers', 'sessions', 'finance', 'reports', 'settings']);
    for (const role of ['teacher', 'student'] as const) {
      const schedule = navigation[role].filter((area) => area.tabs.some((tab) => /timetable|schedule|classes/.test(tab.path)));
      expect(schedule.map((a) => a.id)).toEqual(['schedule']);
    }
  });

  it('N2: every pre-Phase-2 sidebar URL is still a tab (nothing lost, nothing renamed)', () => {
    for (const role of ['admin', 'teacher', 'student'] as const) {
      expect(new Set(allTabPaths(role))).toEqual(new Set([...legacySidebarPaths[role], ...addedTabs[role]]));
    }
    expect(Object.values(legacySidebarPaths).flat()).toHaveLength(41);
  });

  it('N3: each staff role sees exactly the admin pages it could open before', () => {
    for (const role of staffRoles) {
      const visible = visibleAreas('admin', role).flatMap((area) => area.tabs.flatMap((tab) => [tab.path, ...(tab.aliases ?? [])])).filter((path) => canAccessAdminPath(role, path)).sort();
      const before = [...legacySidebarPaths.admin, ...addedTabs.admin].filter((path) => canAccessAdminPath(role, path)).sort();
      expect(visible, role).toEqual(before);
    }
  });

  it('N3: the expected areas per role', () => {
    const ids = (role: AuthRole) => visibleAreas('admin', role).map((a) => `${a.id}:${a.tabs.map((t) => t.id).join('+')}`);
    expect(ids('academic_manager')).toEqual(['overview:today', 'students:students', 'teachers:teachers', 'sessions:timetable+classes+attendance', 'reports:reports', 'settings:compliance']);
    expect(ids('admissions')).toEqual(['overview:today', 'admissions:leads+training-applications', 'sessions:timetable+trials']);
    expect(ids('finance')).toEqual(['overview:today', 'sessions:timetable', 'finance:payments+payroll', 'reports:reports']);
    expect(ids('viewer')).toEqual(['reports:reports']);
  });

  it('Admissions keeps direct access to Trials, which stay in the Sessions area', () => {
    const admissions = (role: AuthRole) => visibleAreas('admin', role).find((a) => a.id === 'admissions');
    expect(admissions('admin')?.related?.map((link) => link.path)).toEqual(['/dashboard/admin/free-trials']);
    expect(admissions('admissions')?.related?.map((link) => link.path)).toEqual(['/dashboard/admin/free-trials']);
    expect(locate(visibleAreas('admin', 'admin'), '/dashboard/admin/free-trials')?.area.id).toBe('sessions');
    // Related links follow the same access rules as tabs.
    for (const role of staffRoles) {
      for (const link of admissions(role)?.related ?? []) expect(canAccessAdminPath(role, link.path), role).toBe(true);
    }
  });

  it('Phase 4: Admissions has one tab per queue, both with the leads access rule', () => {
    const tabs = visibleAreas('admin', 'admissions').find((a) => a.id === 'admissions')?.tabs ?? [];
    expect(tabs.map((tab) => [tab.label, tab.path])).toEqual([
      ['Student Admissions', '/dashboard/admin/leads'],
      ['Teacher Training Applications', '/dashboard/admin/leads/training'],
    ]);
    for (const role of staffRoles) {
      expect(canAccessAdminPath(role, '/dashboard/admin/leads/training'), role).toBe(canAccessAdminPath(role, '/dashboard/admin/leads'));
    }
    expect(locate(visibleAreas('admin', 'admin'), '/dashboard/admin/leads/training')?.tab?.id).toBe('training-applications');
    expect(locate(visibleAreas('admin', 'admin'), '/dashboard/admin/leads')?.tab?.id).toBe('leads');
  });

  it('N5: Training is reserved but never visible', () => {
    for (const role of staffRoles) expect(visibleAreas('admin', role).some((a) => a.id === 'training')).toBe(false);
    expect(navigation.admin.find((a) => a.id === 'training')?.hidden).toBe(true);
  });

  it('Phase 3: one Today tab; each role links to the URL it may open, and no other', () => {
    for (const role of staffRoles) {
      const overview = visibleAreas('admin', role).find((a) => a.id === 'overview');
      if (!overview) { expect(canAccessAdminPath(role, '/dashboard/admin/operations'), role).toBe(false); continue; }
      expect(overview.tabs.map((tab) => tab.id), role).toEqual(['today']);
      expect(canAccessAdminPath(role, overview.tabs[0].path), role).toBe(true);
    }
  });

  it('area links open the first tab the role may open', () => {
    const overview = (role: AuthRole) => areaHref(visibleAreas('admin', role).find((a) => a.id === 'overview')!);
    expect(overview('admin')).toBe('/dashboard/admin');
    expect(overview('finance')).toBe('/dashboard/admin/operations');
  });

  it('N7: detail pages highlight their area', () => {
    const areas = visibleAreas('admin', 'super_admin');
    expect(locate(areas, '/dashboard/admin/sessions/abc')?.area.id).toBe('sessions');
    expect(locate(areas, '/dashboard/admin/students/abc')?.tab?.id).toBe('students');
    expect(locate(areas, '/dashboard/admin/teachers/abc')?.area.id).toBe('teachers');
    expect(locate(areas, '/dashboard/admin/free-trials')?.area.id).toBe('sessions');
    expect(locate(areas, '/dashboard/admin/operations')?.tab?.id).toBe('today');
    expect(locate(areas, '/dashboard/admin')?.tab?.id).toBe('today');
    expect(locate(areas, '/dashboard/admin/')?.tab?.id).toBe('today');
    // Roles without the Dashboard page reach Today through the Operations URL.
    expect(locate(visibleAreas('admin', 'finance'), '/dashboard/admin/operations')?.tab?.path).toBe('/dashboard/admin/operations');
    expect(locate(areas, '/dashboard/admin/unknown')).toBeNull();
    expect(locate(visibleAreas('teacher', 'teacher'), '/dashboard/teacher/sessions/xyz')?.area.id).toBe('schedule');
  });

  it('access map covers every admin tab', () => {
    const areas = new Set(Object.keys(adminAreaAccess));
    expect(areas.size).toBeGreaterThan(0);
    for (const path of allTabPaths('admin')) expect(staffRoles.some((role) => canAccessAdminPath(role, path)), path).toBe(true);
  });
});

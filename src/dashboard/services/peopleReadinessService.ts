// Phase 5B: readiness and profile statuses from the database (migration 20261226100000, owner decision D2).
// The same essential rules as admin/people/readiness.ts. When the database functions are not there yet (the
// frontend reached an environment before its migration), every call returns null and the screens fall back to
// the browser-computed badges instead of failing.
import { supabase } from '../../lib/supabaseClient';
import type { StudentFix, TeacherFix } from '../admin/people/readiness';

export type StudentMissingKey = 'program' | 'teaching_language' | 'learner_type' | 'teacher' | 'timezone' | 'schedule' | 'guardian';
export type TeacherMissingKey = 'account' | 'programs' | 'availability' | 'timezone';

export type ReadinessSummary = {
  students: { active: number; ready: number; needs_setup: number; missing: Partial<Record<StudentMissingKey, number>> };
  teachers: { active: number; ready: number; onboarding: number; missing: Partial<Record<TeacherMissingKey, number>> };
};

export type StudentProfileStatus = {
  student_id: string;
  readiness: { state: 'ready' | 'needs_setup' | 'inactive'; missing: StudentMissingKey[] };
  academic_status: string;
  account_status: string;
  finance_visible: boolean;
  payment: { status: string; payment_date?: string | null; next_due_date?: string | null } | null;
  subscription: { package_name: string | null; sessions_included?: number | null; sessions_remaining?: number | null; payment_status?: string | null } | null;
};

/** English label and fix for each server readiness key (Arabic in the dictionary). */
export const STUDENT_MISSING: Record<StudentMissingKey, { label: string; fix: StudentFix; fixLabel: string }> = {
  program: { label: 'Program', fix: 'set_program', fixLabel: 'Set Program' },
  teaching_language: { label: 'Teaching language', fix: 'set_language', fixLabel: 'Set teaching language' },
  learner_type: { label: 'Learner type', fix: 'set_learner_type', fixLabel: 'Set learner type' },
  teacher: { label: 'Assigned teacher', fix: 'assign_teacher', fixLabel: 'Assign Teacher' },
  timezone: { label: 'Time zone', fix: 'set_timezone', fixLabel: 'Set time zone' },
  schedule: { label: 'Weekly schedule', fix: 'set_schedule', fixLabel: 'Set Schedule' },
  guardian: { label: 'Guardian', fix: 'link_guardian', fixLabel: 'Link a guardian' },
};

export const TEACHER_MISSING: Record<TeacherMissingKey, { label: string; fix: TeacherFix; fixLabel: string }> = {
  account: { label: 'Active dashboard account', fix: 'profile', fixLabel: 'Manage dashboard accounts' },
  programs: { label: 'Programs and teaching languages', fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
  availability: { label: 'Weekly availability', fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
  timezone: { label: 'Time zone', fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
};

/** Where each student fix opens: the Students workspace opens the drawer (?open=&fix=), the guardian goes to Family. */
export function studentFixHref(studentId: string, fix: StudentFix) {
  if (fix === 'link_guardian') return `/dashboard/admin/students/${studentId}#family`;
  return `/dashboard/admin/students?open=${encodeURIComponent(studentId)}&fix=${fix}`;
}

export function teacherFixHref(teacherId: string, fix: TeacherFix, key?: TeacherMissingKey) {
  if (key === 'account') return '/dashboard/admin/accounts';
  return fix === 'teaching_setup' ? `/dashboard/admin/teachers/${teacherId}#availability` : `/dashboard/admin/teachers/${teacherId}`;
}

const missingFunction = (error: { code?: string } | null) => Boolean(error && (error.code === 'PGRST202' || error.code === '42883'));

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc(name, args);
  if (missingFunction(error)) return null;
  if (error) throw error;
  return data as T;
}

export const fetchReadinessSummary = () => rpc<ReadinessSummary>('get_people_readiness_summary');
export const fetchStudentProfileStatus = (studentId: string) => rpc<StudentProfileStatus>('get_student_profile_status', { p_student_id: studentId });
export const fetchTeacherReadinessMissing = (teacherId: string) => rpc<TeacherMissingKey[] | null>('academy_teacher_readiness_missing', { p_teacher_id: teacherId });

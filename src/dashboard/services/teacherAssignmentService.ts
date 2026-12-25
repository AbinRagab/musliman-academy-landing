import { supabase } from '../../lib/supabaseClient';

// Phase 5D: teacher assignment by eligibility (get_student_teacher_options, assign_student_teacher).
// The rules live in the database; this file only calls them and names the reasons.

export type EligibilityCode =
  | 'teacher_inactive' | 'account' | 'not_qualified' | 'timezone' | 'availability'
  | 'outside_hours' | 'schedule_conflict' | 'student_context' | 'not_found';

export type EligibilityItem = { code: EligibilityCode | 'time_off'; starts_at?: string; timezone?: string };

export type TeacherOption = {
  teacher_id: string;
  full_name: string;
  current: boolean;
  active_students: number;
  eligible: boolean;
  reasons: EligibilityItem[];
  warnings: EligibilityItem[];
};

export type AssignmentHistoryItem = {
  at: string;
  from_teacher: string | null;
  to_teacher: string | null;
  actor: string | null;
  reason: string | null;
  source: 'assignment' | 'enrolment' | 'other';
};

export type StudentTeacherOptions = {
  student_id: string;
  current_teacher_id: string | null;
  missing_context: Array<'program' | 'teaching_language'>;
  active_slots: number;
  teachers: TeacherOption[];
  history: AssignmentHistoryItem[];
};

/** The database function is not deployed in this environment (migration not applied). */
export class AssignmentUnavailable extends Error {}

export const REASON_LABEL: Record<EligibilityItem['code'], string> = {
  teacher_inactive: 'Teacher record is inactive',
  account: 'No active dashboard account',
  not_qualified: 'Not set up for this program in this teaching language',
  timezone: 'Time zone missing',
  availability: 'Weekly availability missing',
  outside_hours: 'Outside the teacher\'s hours for this student\'s class',
  schedule_conflict: 'Already teaching at this student\'s class time',
  student_context: 'Set the student\'s program and teaching language first',
  not_found: 'Teacher not found',
  time_off: 'On time off for one of the next classes',
};

export const SOURCE_LABEL: Record<AssignmentHistoryItem['source'], string> = {
  assignment: 'Assigned with a reason',
  enrolment: 'Saved at enrolment',
  other: 'Changed from another screen',
};

/** Reasons that belong to the teacher's onboarding (not to this student's class times). */
export const ONBOARDING_CODES: EligibilityItem['code'][] = ['teacher_inactive', 'account', 'timezone', 'availability'];

function missingFunction(error: { code?: string } | null) {
  return Boolean(error && (error.code === 'PGRST202' || error.code === '42883'));
}

export async function getStudentTeacherOptions(studentId: string): Promise<StudentTeacherOptions> {
  if (!supabase) throw new AssignmentUnavailable('Supabase is not configured for this environment.');
  const { data, error } = await supabase.rpc('get_student_teacher_options', { p_student_id: studentId });
  if (missingFunction(error)) throw new AssignmentUnavailable(error!.message);
  if (error) throw new Error(error.message);
  return data as StudentTeacherOptions;
}

export async function assignTeacher(studentId: string, teacherId: string | null, reason: string) {
  if (!supabase) throw new AssignmentUnavailable('Supabase is not configured for this environment.');
  const { data, error } = await supabase.rpc('assign_student_teacher', { p_student_id: studentId, p_teacher_id: teacherId, p_reason: reason });
  if (missingFunction(error)) throw new AssignmentUnavailable(error!.message);
  if (error) throw new Error(error.message);
  return data as { student_id: string; from_teacher_id: string | null; to_teacher_id: string | null; warnings: EligibilityItem[] };
}

export function assignmentErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (message.includes('REASON_REQUIRED')) return 'Give a reason of at least 10 characters.';
  if (message.includes('NO_CHANGE')) return 'This teacher is already assigned.';
  if (message.includes('TEACHER_NOT_ELIGIBLE')) return 'This teacher is not eligible for this student. Choose an eligible teacher.';
  if (message.includes('Not allowed')) return 'You do not have permission to assign teachers.';
  return message || 'Unable to save. Please try again.';
}

// Phase 5A: readiness of a student or teacher, computed from the record (never stored).
// Each missing item names the action that fixes it, so a "not ready" badge is always actionable.
// The same rules drive the list filters on the server (see studentDirectoryService / teacherDirectoryService) and the
// database functions academy_student_readiness_missing / academy_teacher_readiness_missing (migration 20261226100000).
// Only essential requirements count (owner clarification 2): optional profile fields never affect readiness.

export type StudentFix = 'set_program' | 'set_language' | 'set_learner_type' | 'assign_teacher' | 'set_timezone' | 'set_schedule' | 'link_guardian';
export type TeacherFix = 'teaching_setup' | 'profile' | 'reactivate';

export type ReadinessItem<Fix extends string> = {
  key: string;
  /** English label; the Arabic wording is in the dashboard dictionary. */
  label: string;
  ok: boolean;
  fix: Fix;
  fixLabel: string;
};

export type ReadinessState = 'ready' | 'needs_setup' | 'inactive';

export type Readiness<Fix extends string> = {
  state: ReadinessState;
  items: Array<ReadinessItem<Fix>>;
  missing: Array<ReadinessItem<Fix>>;
};

export type StudentReadinessInput = {
  status: string | null;
  programId: string | null;
  teachingLanguage: string | null;
  assignedTeacherId: string | null;
  timezone: string | null;
  hasSchedule: boolean;
  /** 'adult' | 'child' | null. A child needs a guardian; an unknown type is itself missing. */
  learnerType: string | null;
  guardianId: string | null;
};

export type TeacherReadinessInput = {
  status: string | null;
  /** Programs taught with a teaching language (teacher_program_languages rows). */
  programLanguageCount: number;
  /** Weekly availability windows (teacher_weekly_availability rows). */
  availabilityCount: number;
  timezone: string | null;
  /** The teacher's dashboard account exists and is active (needed for schedules and the teacher portal). */
  hasActiveAccount: boolean;
};

const present = (value: string | null | undefined) => Boolean(value && String(value).trim());

function summarise<Fix extends string>(active: boolean, items: Array<ReadinessItem<Fix>>): Readiness<Fix> {
  const missing = items.filter((item) => !item.ok);
  return { state: !active ? 'inactive' : missing.length ? 'needs_setup' : 'ready', items, missing };
}

/**
 * A student is ready to be taught when program, teaching language, learner type, teacher, time zone and an active
 * weekly schedule are set, and a child has a guardian. Age, level, contact details and payments never count.
 */
export function studentReadiness(student: StudentReadinessInput): Readiness<StudentFix> {
  return summarise((student.status || 'active') === 'active', [
    { key: 'program', label: 'Program', ok: present(student.programId), fix: 'set_program', fixLabel: 'Set Program' },
    { key: 'language', label: 'Teaching language', ok: present(student.teachingLanguage), fix: 'set_language', fixLabel: 'Set teaching language' },
    { key: 'learner_type', label: 'Learner type', ok: present(student.learnerType), fix: 'set_learner_type', fixLabel: 'Set learner type' },
    { key: 'teacher', label: 'Assigned teacher', ok: present(student.assignedTeacherId), fix: 'assign_teacher', fixLabel: 'Assign Teacher' },
    { key: 'timezone', label: 'Time zone', ok: present(student.timezone), fix: 'set_timezone', fixLabel: 'Set time zone' },
    { key: 'schedule', label: 'Weekly schedule', ok: student.hasSchedule, fix: 'set_schedule', fixLabel: 'Set Schedule' },
    { key: 'guardian', label: 'Guardian', ok: student.learnerType !== 'child' || present(student.guardianId), fix: 'link_guardian', fixLabel: 'Link a guardian' },
  ]);
}

/**
 * A teacher is ready to teach when active with an active dashboard account, programs with teaching languages,
 * weekly availability and a time zone: the essentials scheduling already relies on. Optional profile fields
 * (agreed weekly hours, specialization, spoken languages, photo) never affect readiness.
 */
export function teacherReadiness(teacher: TeacherReadinessInput): Readiness<TeacherFix> {
  const active = (teacher.status || 'active') === 'active';
  return summarise(active, [
    { key: 'account', label: 'Active dashboard account', ok: teacher.hasActiveAccount, fix: 'profile', fixLabel: 'Open profile' },
    { key: 'programs', label: 'Programs and teaching languages', ok: teacher.programLanguageCount > 0, fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
    { key: 'availability', label: 'Weekly availability', ok: teacher.availabilityCount > 0, fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
    { key: 'timezone', label: 'Time zone', ok: present(teacher.timezone), fix: 'teaching_setup', fixLabel: 'Open teaching setup' },
  ]);
}

export const READINESS_LABEL: Record<ReadinessState, string> = {
  ready: 'Ready',
  needs_setup: 'Needs setup',
  inactive: 'Inactive',
};

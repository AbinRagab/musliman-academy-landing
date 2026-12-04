// Timetable, availability and qualified-teacher booking. Every rule (teacher
// hours, time off, qualifications, conflicts) lives in the database: slot
// search and the final booking call the same functions, so this file only
// shapes requests and results.
import { supabase } from '../../lib/supabaseClient';
import { toAcademyError } from './academyOpsService';

type Json = Record<string, unknown>;

async function rpc<T>(name: string, args: Json = {}): Promise<T> {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw toAcademyError(error);
  return data as T;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AppointmentStatus = 'scheduled' | 'rescheduled' | 'live' | 'completed' | 'cancelled' | 'student_absent' | 'teacher_absent' | 'no_show' | 'converted' | 'not_converted' | string;

export type TimetableAppointment = {
  appointment_id: string;
  source: 'class' | 'legacy_trial';
  class_id: string | null;
  trial_id: string | null;
  session_type: 'trial' | 'regular';
  status: AppointmentStatus;
  active: boolean;
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  timezone: string;
  teacher_id: string | null;
  teacher_name: string | null;
  teacher_timezone: string | null;
  student_id: string | null;
  lead_id: string | null;
  learner_name: string | null;
  learner_kind: 'student' | 'lead' | null;
  learner_timezone: string | null;
  program_id: string | null;
  program_name: string | null;
  teaching_language: string | null;
  mine: boolean;
};

export type TimetableFilters = {
  teacherId?: string | null;
  studentId?: string | null;
  leadId?: string | null;
  programId?: string | null;
  sessionType?: 'trial' | 'regular' | null;
  status?: string | null;
};

export type TeachingLanguage = { code: string; name_en: string; name_ar: string; sort_order: number; active: boolean };

export type WeeklyWindow = { weekday: number; start_time: string; end_time: string };

export type AvailabilityException = {
  id: string;
  date: string;
  kind: 'time_off' | 'extra';
  start_time: string | null;
  end_time: string | null;
  note: string | null;
};

export type AttentionItem = {
  appointment_id: string;
  class_id: string | null;
  trial_id: string | null;
  session_type: 'trial' | 'regular';
  status: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  learner_name: string | null;
  problem: 'TEACHER_TIME_OFF' | 'OUTSIDE_TEACHER_HOURS' | 'AVAILABILITY_NOT_CONFIGURED';
};

export type Qualification = { program_id: string; program_name?: string; language_code: string };

export type TeacherSchedulingProfile = {
  teacher_id: string;
  full_name: string;
  status: string;
  timezone: string | null;
  configured: boolean;
  can_manage: boolean;
  weekly: Array<WeeklyWindow & { id: string }>;
  exceptions: AvailabilityException[];
  qualifications: Qualification[];
  legacy: { specialization: string | null; languages: string[] | null; availability: string | null };
  attention: AttentionItem[];
};

export type LearnerSchedulingProfile = {
  kind: 'student' | 'lead';
  student_id: string | null;
  lead_id: string | null;
  full_name: string;
  program_id: string | null;
  program_name: string | null;
  teaching_language: string | null;
  timezone: string | null;
  assigned_teacher_id: string | null;
  preferred_time: string | null;
  meeting_link: string | null;
  availability_source: 'student' | 'lead' | null;
  availability: Array<WeeklyWindow & { timezone: string }>;
  active_schedule: Array<{ day_of_week: string; start_time: string; duration_minutes: number; timezone: string; teacher_profile_id: string | null }>;
};

export type SchedulingMode = 'prepare' | 'enforced';

// What a teacher's setup still lacks.
export type SetupGap = 'timezone' | 'hours' | 'qualification';

export type EligibleTeacher = {
  id: string;
  profile_id: string | null;
  full_name: string;
  timezone: string | null;
  configured: boolean;
  next_slot: string | null;
  program_id: string;
  language_code: string;
  missing: SetupGap[];
};

export type IncompleteTeacher = {
  id: string;
  profile_id: string | null;
  full_name: string;
  timezone: string | null;
  configured: boolean;
  missing: SetupGap[];
  // General setup gaps (any program), and the pairs the teacher is set up for.
  // Empty setup_missing with a missing qualification = not qualified for this request.
  setup_missing?: SetupGap[];
  qualified_for?: Qualification[];
};

export type EligibleTeachersResult = {
  mode: SchedulingMode;
  qualified_count: number;
  configured_count: number;
  with_slot_count: number;
  teachers: EligibleTeacher[];
  unqualified: IncompleteTeacher[];
};

// Rules a manually chosen time could not be confirmed against.
export type UnconfirmedCode =
  | 'TEACHER_TIMEZONE_MISSING' | 'TEACHER_HOURS_MISSING' | 'TEACHER_NOT_QUALIFIED' | 'OUTSIDE_TEACHER_HOURS' | 'TEACHER_TIME_OFF'
  | 'LEARNER_AVAILABILITY_UNKNOWN' | 'OUTSIDE_LEARNER_AVAILABILITY';

export type ManualSlotAssessment = {
  mode: SchedulingMode;
  starts_at: string;
  conflict: { kind: 'teacher' | 'learner'; starts_at: string; ends_at: string; timezone: string; session_type: 'trial' | 'regular' } | null;
  unconfirmed: UnconfirmedCode[];
  blocking: boolean;
};

export type ReadinessTeacher = { id: string; full_name: string; timezone: string | null; has_account: boolean; missing: SetupGap[]; upcoming: number };

export type ReadinessAppointment = {
  appointment_id: string;
  class_id: string | null;
  trial_id: string | null;
  session_type: 'trial' | 'regular';
  starts_at: string;
  ends_at: string;
  timezone: string;
  teacher_id: string;
  teacher_name: string | null;
  learner_name: string | null;
  program: string | null;
  problems: string[];
};

export type SchedulingReadiness = {
  mode: SchedulingMode;
  changed_at: string | null;
  changed_by: string | null;
  note: string | null;
  can_change: boolean;
  window_to: string;
  active_teachers: number;
  teachers_ready: number;
  teachers: ReadinessTeacher[];
  appointments_to_review: number;
  appointments: ReadinessAppointment[];
  history: Array<{ mode: SchedulingMode; previous_mode: SchedulingMode | null; changed_at: string; changed_by: string | null; note: string | null; open_items: { teachers: number; appointments: number } | null }>;
};

export type SlotSearchResult = {
  teacher_id: string;
  teacher_timezone: string | null;
  teacher_configured: boolean;
  teacher_missing: SetupGap[];
  mode: SchedulingMode;
  learner_known: boolean;
  learner_timezone: string | null;
  duration_minutes: number;
  available: Array<[string, string]>;
  learner_available: Array<[string, string]>;
  busy: Array<{ starts_at: string; ends_at: string; session_type: 'trial' | 'regular'; teacher: boolean; learner: boolean }>;
  slots: Array<{ starts_at: string; learner_confirmed: boolean }>;
};

export type RecurringIssue = {
  class_date: string;
  starts_at: string;
  duration_minutes: number;
  problem: 'AVAILABILITY_NOT_CONFIGURED' | 'TEACHER_TIME_OFF' | 'OUTSIDE_TEACHER_HOURS' | 'TEACHER_CONFLICT' | 'STUDENT_CONFLICT';
  conflict_class_id: string | null;
  conflict_starts_at: string | null;
  conflict_timezone: string | null;
  blocking: boolean;
};

export type RecurringPreview = { occurrences: number; mode: SchedulingMode; qualified: boolean; issues: RecurringIssue[] };

export type ScheduleAttention = {
  schedule_id: string;
  class_date: string;
  reason: string;
  conflict_class_id: string | null;
  detected_at: string;
  student_id: string;
  student_name: string | null;
  start_time: string;
  timezone: string;
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function listTimetable(from: Date, to: Date, filters: TimetableFilters = {}) {
  return rpc<TimetableAppointment[]>('list_timetable', {
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    p_teacher_id: filters.teacherId || null,
    p_student_id: filters.studentId || null,
    p_lead_id: filters.leadId || null,
    p_program_id: filters.programId || null,
    p_session_type: filters.sessionType || null,
    p_status: filters.status || null,
  });
}

export async function listTeachingLanguages(): Promise<TeachingLanguage[]> {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  const { data, error } = await supabase.from('teaching_languages').select('code, name_en, name_ar, sort_order, active').eq('active', true).order('sort_order');
  if (error) throw toAcademyError(error);
  return (data || []) as TeachingLanguage[];
}

export function getTeacherSchedulingProfile(teacherId: string) {
  return rpc<TeacherSchedulingProfile>('get_teacher_scheduling_profile', { p_teacher_id: teacherId });
}

export function getLearnerSchedulingProfile(learner: { studentId?: string | null; leadId?: string | null }) {
  return rpc<LearnerSchedulingProfile>('get_learner_scheduling_profile', { p_student_id: learner.studentId || null, p_lead_id: learner.studentId ? null : learner.leadId || null });
}

export function findEligibleTeachers(input: {
  programId: string; language: string; from: Date; to: Date; durationMinutes: number;
  studentId?: string | null; leadId?: string | null; excludeClassId?: string | null;
}) {
  return rpc<EligibleTeachersResult>('find_eligible_teachers', {
    p_program_id: input.programId, p_language: input.language, p_from: input.from.toISOString(), p_to: input.to.toISOString(),
    p_duration_minutes: input.durationMinutes, p_student_id: input.studentId || null, p_lead_id: input.leadId || null,
    p_exclude_class_id: input.excludeClassId || null,
  });
}

export function findAvailableSlots(input: {
  teacherId: string; from: Date; to: Date; durationMinutes: number;
  studentId?: string | null; leadId?: string | null; excludeClassId?: string | null; stepMinutes?: number;
}) {
  return rpc<SlotSearchResult>('find_available_slots', {
    p_teacher_id: input.teacherId, p_from: input.from.toISOString(), p_to: input.to.toISOString(), p_duration_minutes: input.durationMinutes,
    p_student_id: input.studentId || null, p_lead_id: input.leadId || null, p_exclude_class_id: input.excludeClassId || null,
    p_step_minutes: input.stepMinutes || 15,
  });
}

export function previewRecurringSchedule(input: {
  studentId: string; teacherId: string; programId: string; language: string; timezone: string;
  schedules: Array<{ dayOfWeek: string; startTime: string; durationMinutes: number }>; fromDate: string; toDate: string;
}) {
  return rpc<RecurringPreview>('preview_recurring_schedule', {
    p_student_id: input.studentId, p_teacher_id: input.teacherId, p_program_id: input.programId, p_teaching_language: input.language,
    p_timezone: input.timezone, p_schedules: input.schedules, p_from_date: input.fromDate, p_to_date: input.toDate,
  });
}

export function listScheduleAttention() {
  return rpc<ScheduleAttention[]>('list_schedule_attention');
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export function saveTeacherWeeklyAvailability(teacherId: string, timezone: string, windows: WeeklyWindow[]) {
  return rpc<{ saved: boolean; attention: AttentionItem[] }>('save_teacher_weekly_availability', { p_teacher_id: teacherId, p_timezone: timezone, p_windows: windows });
}

export function addTeacherAvailabilityException(teacherId: string, input: { date: string; kind: 'time_off' | 'extra'; startTime?: string | null; endTime?: string | null; note?: string | null }) {
  return rpc<{ id: string; attention: AttentionItem[] }>('add_teacher_availability_exception', {
    p_teacher_id: teacherId, p_date: input.date, p_kind: input.kind, p_start_time: input.startTime || null, p_end_time: input.endTime || null, p_note: input.note || null,
  });
}

export function deleteTeacherAvailabilityException(exceptionId: string) {
  return rpc<{ deleted: boolean }>('delete_teacher_availability_exception', { p_exception_id: exceptionId });
}

export function saveTeacherQualifications(teacherId: string, items: Qualification[]) {
  return rpc<{ saved: boolean; count: number }>('save_teacher_qualifications', {
    p_teacher_id: teacherId, p_items: items.map((item) => ({ program_id: item.program_id, language_code: item.language_code })),
  });
}

// Time zone, weekly hours and program–language qualifications in one
// transaction: either all are saved or nothing changes. Never creates a teacher.
export function saveTeacherSetup(teacherId: string, setup: { timezone: string | null; windows: WeeklyWindow[]; qualifications: Qualification[] | null }) {
  return rpc<{ saved: boolean; missing: SetupGap[]; attention: AttentionItem[]; profile: TeacherSchedulingProfile }>('save_teacher_setup', {
    p_teacher_id: teacherId,
    p_timezone: setup.timezone || null,
    p_windows: setup.windows.map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time })),
    p_qualifications: setup.qualifications === null ? null : setup.qualifications.map(({ program_id, language_code }) => ({ program_id, language_code })),
  });
}

export function updateLearnerBookingDetails(learner: { studentId?: string | null; leadId?: string | null }, patch: { programId?: string | null; language?: string | null; timezone?: string | null }) {
  return rpc<LearnerSchedulingProfile>('update_learner_booking_details', {
    p_student_id: learner.studentId || null, p_lead_id: learner.studentId ? null : learner.leadId || null,
    p_program_id: patch.programId || null, p_teaching_language: patch.language || null, p_timezone: patch.timezone || null,
  });
}

export function saveLearnerAvailability(learner: { studentId?: string | null; leadId?: string | null }, timezone: string, windows: WeeklyWindow[]) {
  return rpc<LearnerSchedulingProfile>('save_learner_availability', {
    p_student_id: learner.studentId || null, p_lead_id: learner.studentId ? null : learner.leadId || null, p_timezone: timezone, p_windows: windows,
  });
}

export function bookRegularSession(input: {
  studentId: string; teacherId: string; programId: string; language: string; classDate: string; startTime: string;
  timezone: string; durationMinutes: number; meetingLink?: string | null; bookingKey: string;
}) {
  return rpc<{ class_id: string; created: boolean }>('book_regular_session', {
    p_student_id: input.studentId, p_teacher_id: input.teacherId, p_program_id: input.programId, p_teaching_language: input.language,
    p_class_date: input.classDate, p_start_time: input.startTime, p_timezone: input.timezone, p_duration_minutes: input.durationMinutes,
    p_meeting_link: input.meetingLink || null, p_booking_key: input.bookingKey,
  });
}

// The existing recurring-schedule workflow (archives the old schedule, cancels
// its future classes with their reminders, generates the new occurrences).
export function replaceRecurringSchedule(input: {
  studentId: string; programId: string; teacherProfileId: string; timezone: string; language: string;
  schedules: Array<{ dayOfWeek: string; startTime: string; durationMinutes: number; meetingLink?: string | null }>;
  fromDate: string; toDate: string;
}) {
  return rpc<number>('replace_student_class_schedules', {
    p_student_id: input.studentId, p_program_id: input.programId, p_teacher_profile_id: input.teacherProfileId, p_timezone: input.timezone,
    p_schedules: input.schedules.map((row) => ({ dayOfWeek: row.dayOfWeek, startTime: row.startTime, durationMinutes: row.durationMinutes, platform: 'Zoom', meetingLink: row.meetingLink || '' })),
    p_from_date: input.fromDate, p_to_date: input.toDate, p_teaching_language: input.language,
  });
}

// ---------------------------------------------------------------------------
// Prepare / enforced
// ---------------------------------------------------------------------------

export function assessManualSlot(input: {
  teacherId: string; startsAt: string; durationMinutes: number; programId?: string | null; language?: string | null;
  studentId?: string | null; leadId?: string | null; excludeClassId?: string | null;
}) {
  return rpc<ManualSlotAssessment>('assess_manual_slot', {
    p_teacher_id: input.teacherId, p_starts_at: input.startsAt, p_duration_minutes: input.durationMinutes,
    p_program_id: input.programId || null, p_language: input.language || null,
    p_student_id: input.studentId || null, p_lead_id: input.studentId ? null : input.leadId || null, p_exclude_class_id: input.excludeClassId || null,
  });
}

export const getSchedulingReadiness = (weeks = 12) => rpc<SchedulingReadiness>('get_scheduling_readiness', { p_weeks: weeks });

export const setSchedulingMode = (mode: SchedulingMode, note: string, acknowledgeOpenItems: boolean) =>
  rpc<{ mode: SchedulingMode; changed: boolean }>('set_scheduling_mode', { p_mode: mode, p_note: note || null, p_acknowledge_open_items: acknowledgeOpenItems });

// The session's own teaching language (null for sessions booked before the
// timetable release): the language a teacher change is checked against.
export async function getClassTeachingLanguage(classId: string): Promise<string | null> {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  const { data, error } = await supabase.from('classes').select('teaching_language').eq('id', classId).maybeSingle();
  if (error) throw toAcademyError(error);
  return (data?.teaching_language as string | null | undefined) ?? null;
}

export const getTeacherSetupStatus = (teacherId: string, programId?: string | null, language?: string | null) =>
  // not_qualified: set up completely, but not for this program and language (refused in both modes).
  rpc<{ mode: SchedulingMode; teacher_id: string; missing: SetupGap[]; not_qualified?: boolean }>('get_teacher_setup_status', {
    p_teacher_id: teacherId, p_program_id: programId || null, p_language: language || null,
  });

export async function getSchedulingMode(): Promise<SchedulingMode> {
  if (!supabase) return 'prepare';
  const { data } = await supabase.from('academy_scheduling_mode').select('mode').maybeSingle();
  return (data?.mode as SchedulingMode) || 'prepare';
}

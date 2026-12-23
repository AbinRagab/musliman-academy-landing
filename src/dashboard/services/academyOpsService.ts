// Academy operations: every write goes through one database RPC, so booking,
// rescheduling, enrollment, outcomes, package usage and teacher pay stay
// atomic and idempotent whichever screen starts them.
import { supabase } from '../../lib/supabaseClient';

type Json = Record<string, unknown>;

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

export class AcademyOpsError extends Error {
  code: string | null;
  hint: string | null;
  constructor(message: string, code: string | null, hint: string | null) {
    super(message);
    this.name = 'AcademyOpsError';
    this.code = code;
    this.hint = hint;
  }
}

// Database messages start with a code ("TRIAL_ALREADY_BOOKED: ...") where the
// screen needs to react; the rest of the message is already user-facing.
export function toAcademyError(error: unknown): AcademyOpsError {
  const raw = error as { message?: string; hint?: string | null } | null;
  const message = raw?.message || 'Something went wrong.';
  const match = message.match(/^([A-Z_]{4,}):\s*(.*)$/s);
  return new AcademyOpsError(match ? match[2] : message, match ? match[1] : null, raw?.hint || null);
}

async function rpc<T>(name: string, args: Json = {}): Promise<T> {
  const client = requireSupabase();
  const { data, error } = await client.rpc(name, args);
  if (error) throw toAcademyError(error);
  return data as T;
}

export function newBookingKey() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TrialTeacherOption = {
  id: string;
  profile_id: string | null;
  full_name: string;
  gender: string | null;
  specialization: string | null;
  languages: string[] | null;
  availability: string | null;
  availability_json: Record<string, unknown> | null;
  timezone: string | null;
  active_students: number;
  upcoming_trials: number;
};

export type LeadTrial = {
  trial_id: string;
  class_id: string | null;
  status: string;
  starts_at: string | null;
  timezone: string | null;
  duration_minutes: number | null;
  trial_date: string | null;
  trial_time: string | null;
  teacher_id: string | null;
  teacher_name: string | null;
  program: string | null;
  class_status: string | null;
  link_status: string;
  invitation_status: string | null;
  // Manual (WhatsApp) delivery, tracked separately from email.
  manual_status: ManualDeliveryStatus | null;
  manual_last_shared: null | { recorded_at: string; recorded_by: string | null; shared_starts_at: string; shared_timezone: string; class_version: number };
  learner_joined: boolean;
  feedback_submitted_at: string | null;
  recommendation: string | null;
  recommended_level: string | null;
  family_decision: string | null;
  decline_reason: string | null;
  decision_note: string | null;
  follow_up_at: string | null;
  preparation_notes: string | null;
  stage: 'scheduled' | 'feedback_due' | 'awaiting_decision' | 'follow_up' | 'declined' | 'enrolled' | 'no_show' | 'cancelled';
};

export type ManualDeliveryStatus = 'not_shared' | 'shared_current' | 'needs_update' | 'cancelled_after_share';

export type ManualDelivery = {
  id: string; channel: string; class_version: number; shared_starts_at: string; shared_timezone: string;
  shared_duration_minutes: number; note: string | null; recorded_at: string; recorded_by: string | null;
};

export type LeadOperations = {
  lead_id: string;
  email: string | null;
  converted_student_id: string | null;
  student_account_status: string | null;
  follow_up_owner: string | null;
  trials: LeadTrial[];
};

export type SessionNotification = {
  id: string;
  event_type: string;
  recipient: string;
  status: string;
  version: number | null;
  scheduled_for: string | null;
  sent_at: string | null;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  cancel_reason: string | null;
  offset_minutes: number | null;
};

export type SessionDetail = {
  session: {
    id: string;
    session_type: 'trial' | 'regular';
    status: string;
    version: number;
    class_date: string;
    start_time: string | null;
    timezone: string;
    starts_at: string;
    duration_minutes: number;
    program: string | null;
    program_id: string | null;
    teacher_id: string | null;
    teacher_name: string | null;
    teacher_timezone: string | null;
    learner_name: string | null;
    learner_email_on_file: boolean;
    lead_id: string | null;
    student_id: string | null;
    link_status: string;
    meeting_link: string | null;
    join_opens_at: string;
    join_closes_at: string;
    cancellation_kind: string | null;
    cancellation_reason: string | null;
    reschedule_reason: string | null;
    completed_minutes: number | null;
    payable_minutes_override: number | null;
    outcome_recorded_at: string | null;
    outcome_note: string | null;
    lesson_covered: string | null;
    progress_note: string | null;
    homework: string | null;
    next_lesson_plan: string | null;
    student_summary: string | null;
    report_submitted_at: string | null;
    package_status: string | null;
    internal_note: string | null;
    legacy: boolean;
  };
  trial: null | {
    id: string;
    status: string;
    teacher_id: string | null;
    preparation_notes: string | null;
    recitation_level: string | null;
    tajweed_level: string | null;
    arabic_level: string | null;
    engagement: string | null;
    recommended_level: string | null;
    recommended_program: string | null;
    recommendation: string | null;
    session_notes: string | null;
    feedback_submitted_at: string | null;
    family_decision: string | null;
    decline_reason: string | null;
    decision_note: string | null;
    decision_recorded_at: string | null;
    follow_up_at: string | null;
    follow_up_owner: string | null;
    student_id: string | null;
  };
  invitation_status: string | null;
  manual_status: ManualDeliveryStatus;
  manual_deliveries: ManualDelivery[];
  student_account_status: string | null;
  notifications: SessionNotification[];
  joins: Array<{ role: string; via: string; clicked_at: string; version: number }>;
  attendance: Array<{ status: string; marked_at: string; marked_by: string | null; review: string; note: string | null }>;
  teacher_checkin: null | { joined_at: string | null; started_at: string | null; ended_at: string | null; status: string; late_minutes: number | null };
  history: Array<{ event_type: string; old: Json | null; new: Json | null; reason: string | null; actor: string | null; created_at: string }>;
  package_usage: null | Array<{ payment_id: string; reason: string; created_at: string; reversed_at: string | null; reversal_reason: string | null; sessions_remaining: number | null }>;
  earning: null | { outcome: string; payable_minutes: number | null; hourly_rate: number | null; currency: string | null; amount: number | null; flag: string | null; settlement: string; approved_amount: number | null; approved_statement_id: string | null };
  can: { change: boolean; correct_outcome: boolean; see_finance: boolean };
};

export type MySession = {
  class_id: string;
  session_type: 'trial' | 'regular';
  my_role: 'teacher' | 'learner';
  starts_at: string;
  timezone: string;
  duration_minutes: number;
  status: string;
  program: string | null;
  teacher_name: string | null;
  learner_name: string | null;
  student_id: string | null;
  trial_id: string | null;
  link_status: string;
  join_opens_at: string;
  join_closes_at: string;
  outcome_recorded: boolean;
  report_submitted: boolean;
  feedback_submitted: boolean;
  student_summary: string | null;
  homework: string | null;
  progress_note: string | null;
  preparation_notes: string | null;
};

export type LearnerOverview = {
  student_id: string;
  student_name: string;
  program: string | null;
  teacher_name: string | null;
  timezone: string | null;
  next_session: null | {
    class_id: string;
    starts_at: string;
    timezone: string;
    duration_minutes: number;
    status: string;
    teacher_name: string | null;
    link_status: string;
    join_opens_at: string;
    join_closes_at: string;
    rescheduled: boolean;
  };
  remaining_sessions: number | null;
  next_payment_due: string | null;
  overdue_payments: number;
  latest_summary: null | { class_id: string; starts_at: string; student_summary: string | null; homework: string | null; progress_note: string | null; lesson_covered: string | null };
  recent_changes: Array<{ class_id: string; event_type: string; created_at: string; new_starts_at: string | null; old_starts_at: string | null }>;
};

export type TeacherMetrics = {
  month: string;
  active_students: number;
  scheduled_minutes: number;
  completed_minutes: number;
  payable_minutes: number;
  trials_held: number;
  trials_enrolled: number;
  trials_declined: number;
  trials_pending_decision: number;
  trial_no_shows: number;
  conversion_rate: number | null;
  conversion_definition: string;
};

export type StatementTotals = {
  currency: string;
  regular_minutes: number;
  trial_minutes: number;
  session_minutes: number;
  session_amount: number;
  adjustment_minutes: number;
  adjustment_amount: number;
  payable_minutes: number;
  total_due: number;
};

export type TeacherStatement = {
  teacher: { id: string; full_name: string };
  period_month: string;
  statement: { id?: string; status: string; submitted_at?: string | null; approved_at?: string | null; approved_by?: string | null; paid_at?: string | null; paid_on?: string | null; payment_reference?: string | null; payment_note?: string | null };
  rows: Array<{
    class_id: string; session_date: string; starts_at: string; timezone: string; session_type: string; program: string | null; learner: string | null;
    outcome: string; completed_minutes: number | null; payable_minutes: number | null; hourly_rate: number | null; currency: string | null; amount: number | null; flag: string | null;
  }>;
  adjustments: Array<{ id: string; kind: string; class_id: string | null; minutes: number; amount: number; currency: string; reason: string; created_at: string; created_by: string | null }>;
  totals: StatementTotals[];
  flagged_rows: number;
  unresolved_sessions: number;
};

export type StatementListRow = {
  teacher_id: string;
  teacher_name: string;
  statement_id: string | null;
  status: string;
  totals: StatementTotals[];
  flagged_rows: number;
  missing_rate_rows: number;
  unresolved_sessions: number;
};

export type PayRate = { id: string; teacher_id: string; hourly_rate: number; currency: string; effective_from: string; note: string | null; created_at: string };

export type OperationsPolicy = {
  student_package: Record<string, 'deduct' | 'no_deduct' | null>;
  teacher_pay: Record<string, 'completed_minutes' | 'scheduled_minutes' | 'regular_rate' | 'unpaid' | null>;
  reminders: { offsets_minutes: number[]; recipients: string[] };
  join_window: { before_minutes: number; after_minutes: number };
};

export type EnrollmentPayload = {
  student_name: string;
  learner_type: 'adult' | 'child';
  student_email?: string;
  student_phone?: string;
  whatsapp?: string;
  country?: string;
  age?: string;
  timezone: string;
  guardian?: { full_name: string; email?: string; phone?: string; relationship?: string };
  program_id: string;
  level: string;
  start_date: string;
  status: 'active' | 'pending_start';
  teacher_id?: string | null;
  schedule: Array<{ dayOfWeek: string; startTime: string; durationMinutes: number }>;
  meeting_link?: string;
  notes?: string;
  package?: {
    name?: string;
    sessions?: number | null;
    amount: number;
    currency: string;
    payment_status: 'pending' | 'paid' | 'overdue';
    payment_date?: string;
    next_due_date?: string;
    payment_method?: string;
  };
};

// ---------------------------------------------------------------------------
// Trials and sessions
// ---------------------------------------------------------------------------

export const listTrialTeacherOptions = () => rpc<TrialTeacherOption[]>('list_trial_teacher_options');

export function bookTrialSession(input: {
  leadId: string; teacherId: string; programId: string | null; classDate: string; startTime: string; timezone: string;
  durationMinutes: number; meetingLink: string; preparationNotes: string; bookingKey: string; teachingLanguage?: string | null;
}) {
  return rpc<{ trial_id: string; class_id: string; created: boolean }>('book_trial_session', {
    p_lead_id: input.leadId,
    p_teacher_id: input.teacherId,
    p_program_id: input.programId,
    p_class_date: input.classDate,
    p_start_time: input.startTime,
    p_timezone: input.timezone,
    p_duration_minutes: input.durationMinutes,
    p_meeting_link: input.meetingLink || null,
    p_preparation_notes: input.preparationNotes || null,
    p_booking_key: input.bookingKey,
    p_teaching_language: input.teachingLanguage || null,
  });
}

export function rescheduleSession(input: {
  classId: string; classDate: string; startTime: string; timezone: string; durationMinutes: number;
  meetingLink?: string | null; reason: string; expectedVersion?: number | null;
}) {
  return rpc<{ class_id: string; version: number; changed: boolean }>('reschedule_session', {
    p_class_id: input.classId,
    p_class_date: input.classDate,
    p_start_time: input.startTime,
    p_timezone: input.timezone,
    p_duration_minutes: input.durationMinutes,
    p_meeting_link: input.meetingLink ?? null,
    p_reason: input.reason,
    p_expected_version: input.expectedVersion ?? null,
  });
}

export const cancelSession = (classId: string, kind: string, reason: string) =>
  rpc<{ changed: boolean }>('cancel_session', { p_class_id: classId, p_kind: kind, p_reason: reason });
export const reassignSessionTeacher = (classId: string, teacherId: string, reason: string) =>
  rpc<{ changed: boolean }>('reassign_session_teacher', { p_class_id: classId, p_teacher_id: teacherId, p_reason: reason });
export const setSessionMeetingLink = (classId: string, link: string) =>
  rpc<{ changed: boolean }>('set_session_meeting_link', { p_class_id: classId, p_meeting_link: link || null });
export const getSessionGuestLink = (classId: string) => rpc<string>('get_session_guest_link', { p_class_id: classId });
// Records that staff sent the guest link themselves (the app never sends WhatsApp).
// Idempotent per session version: a retry returns the same record.
export const markSessionSharedManually = (classId: string, note?: string) =>
  rpc<{ id: string; created: boolean; class_version: number; recorded_at: string; manual_status: ManualDeliveryStatus }>('mark_session_shared_manually', {
    p_class_id: classId, p_note: note || null,
  });

export type EmailBacklogRow = {
  event_id: string; event_type: string; category: 'invitation' | 'change_notice' | 'reminder'; status: string; recipient_role: string;
  recipient_email: string | null; learner_name: string | null; class_id: string; session_type: string; session_status: string;
  session_starts_at: string; learner_timezone: string; queued_at: string; age_minutes: number; scheduled_for: string | null;
  attempt_count: number; event_version: number | null; current_version: number; version_is_current: boolean;
  whatsapp_status: ManualDeliveryStatus; whatsapp_shared_current_version: boolean; would_be_cancelled_because: string | null;
};
export const listEmailBacklog = () => rpc<EmailBacklogRow[]>('list_academy_email_backlog', { p_limit: 500 });
export const dismissAcademyEmail = (eventId: string, reason: string) =>
  rpc<{ changed: boolean }>('dismiss_academy_email', { p_event_id: eventId, p_reason: reason });

export const queueSessionInvitation = (classId: string) => rpc<string>('queue_session_invitation', { p_class_id: classId });
export const retryAcademyNotification = (eventId: string) => rpc<string>('retry_academy_notification', { p_event_id: eventId });
export const getSessionDetail = (classId: string) => rpc<SessionDetail>('get_session_detail', { p_class_id: classId });
export const getLeadOperations = (leadId: string) => rpc<LeadOperations>('get_lead_operations', { p_lead_id: leadId });

export async function updateLeadEmail(leadId: string, email: string) {
  const client = requireSupabase();
  const value = email.trim().toLowerCase() || null;
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new AcademyOpsError('Enter a valid email address.', null, null);
  const { error } = await client.from('leads').update({ email: value }).eq('id', leadId);
  if (error) throw toAcademyError(error);
}

export const recordTrialDecision = (input: { trialId: string; decision: string; declineReason?: string | null; note?: string; followUpAt?: string | null; followUpOwnerId?: string | null }) =>
  rpc<Json>('record_trial_decision', {
    p_trial_id: input.trialId,
    p_decision: input.decision,
    p_decline_reason: input.declineReason || null,
    p_note: input.note || null,
    p_follow_up_at: input.followUpAt || null,
    p_follow_up_owner_id: input.followUpOwnerId || null,
  });

export type TrialReportPayload = {
  held: 'held' | 'no_show';
  recitation_level?: string;
  tajweed_level?: string;
  arabic_level?: string;
  engagement?: string;
  recommended_level?: string;
  recommended_program_id?: string;
  recommendation?: string;
  session_notes?: string;
  completed_minutes?: number;
};
export const submitTrialFeedback = (trialId: string, payload: TrialReportPayload) =>
  rpc<Json>('submit_trial_feedback', { p_trial_id: trialId, p_payload: payload });

export const recordSessionOutcome = (input: {
  classId: string; outcome: 'completed' | 'student_absent' | 'teacher_absent'; completedMinutes?: number | null;
  studentAttendance?: string | null; note?: string; reason?: string; payableMinutesOverride?: number | null;
}) =>
  rpc<{ status: string; changed: boolean; package_status?: string }>('record_session_outcome', {
    p_class_id: input.classId,
    p_outcome: input.outcome,
    p_completed_minutes: input.completedMinutes ?? null,
    p_student_attendance: input.studentAttendance || null,
    p_note: input.note || null,
    p_reason: input.reason || null,
    p_payable_minutes_override: input.payableMinutesOverride ?? null,
  });

export const submitClassReport = (input: {
  classId: string; lessonCovered: string; progress: string; homework: string; nextSession: string; studentSummary: string; internalNote: string;
}) =>
  rpc<Json>('submit_class_report', {
    p_class_id: input.classId,
    p_lesson_covered: input.lessonCovered,
    p_progress: input.progress,
    p_homework: input.homework,
    p_next_session: input.nextSession,
    p_student_summary: input.studentSummary,
    p_internal_note: input.internalNote,
  });

export const joinClassSession = (classId: string) => rpc<string>('join_class_session', { p_class_id: classId });
export const listMyAcademySessions = (from: Date, to: Date) =>
  rpc<MySession[]>('list_my_academy_sessions', { p_from: from.toISOString(), p_to: to.toISOString() });
export const getMyLearnersOverview = () => rpc<LearnerOverview[]>('get_my_learners_overview');

// Guest landing page (works without signing in).
export type GuestSession = {
  state: 'open' | 'not_open' | 'link_pending' | 'cancelled' | 'ended' | 'not_found';
  session_type?: string;
  learner_first_name?: string | null;
  program?: string | null;
  teacher_name?: string | null;
  starts_at?: string;
  timezone?: string;
  duration_minutes?: number;
  join_opens_at?: string;
  join_closes_at?: string;
};
export const getGuestSession = (token: string) => rpc<GuestSession>('get_guest_session', { p_token: token });
export const guestJoinSession = (token: string) => rpc<string>('guest_join_session', { p_token: token });

// ---------------------------------------------------------------------------
// Enrollment and accounts
// ---------------------------------------------------------------------------

export const enrollLearner = (leadId: string | null, trialId: string | null, payload: EnrollmentPayload) =>
  rpc<{ student_id: string; created: boolean; materialized_classes?: number; payment_id?: string | null }>('enroll_learner', {
    p_lead_id: leadId,
    p_trial_id: trialId,
    p_payload: payload,
  });

export const getStudentOperations = (studentId: string) => rpc<Json>('get_student_operations', { p_student_id: studentId });

// Links an existing account, or creates one for the guardian/adult email and
// links it. A retry finds the account created earlier: never a second account.
export async function provideStudentAccess(studentId: string, temporaryPassword?: string) {
  const first = await rpc<{ status: string; email?: string; full_name?: string; profile_id?: string }>('link_student_account', { p_student_id: studentId });
  if (first.status !== 'needs_account') return first;
  if (!temporaryPassword) return first;

  const client = requireSupabase();
  const { error } = await client.functions.invoke('create-user', {
    body: { full_name: first.full_name, email: first.email, password: temporaryPassword, role: 'student', link_student_id: studentId },
  });
  if (error) {
    // A concurrent or earlier attempt already created it: link instead.
    const again = await rpc<{ status: string }>('link_student_account', { p_student_id: studentId });
    if (again.status === 'linked') return again;
    throw toAcademyError(error);
  }
  return rpc<{ status: string; profile_id?: string }>('link_student_account', { p_student_id: studentId });
}

// ---------------------------------------------------------------------------
// Dashboards, metrics and payroll
// ---------------------------------------------------------------------------

export const academyOpsOverview = () => rpc<Record<string, unknown>>('academy_ops_overview');
/** One page of students whose enrollment setup is incomplete, with the exact total (page size 1..100). */
export const academyEnrollmentIncomplete = (limit: number, offset: number) =>
  rpc<{ total: number; limit: number; offset: number; rows: Array<Record<string, unknown>> }>('academy_enrollment_incomplete', { p_limit: limit, p_offset: offset });
export const teacherOperationalMetrics = (teacherId: string, month: string) =>
  rpc<TeacherMetrics>('teacher_operational_metrics', { p_teacher_id: teacherId, p_month: month });
export const getTeacherStatement = (teacherId: string, month: string) =>
  rpc<TeacherStatement>('get_teacher_statement', { p_teacher_id: teacherId, p_month: month });
export const listTeacherStatements = (month: string) => rpc<StatementListRow[]>('list_teacher_statements', { p_month: month });
export const submitStatementForReview = (statementId: string) => rpc<Json>('submit_teacher_statement_for_review', { p_statement_id: statementId });
export const approveTeacherStatement = (statementId: string, acknowledgeUnresolved: boolean) =>
  rpc<Json>('approve_teacher_statement', { p_statement_id: statementId, p_acknowledge_unresolved: acknowledgeUnresolved });
export const markStatementPaid = (statementId: string, paidOn: string, reference: string, note?: string) =>
  rpc<Json>('mark_teacher_statement_paid', { p_statement_id: statementId, p_paid_on: paidOn, p_reference: reference, p_note: note || null });
export const addPayAdjustment = (statementId: string, minutes: number, amount: number, currency: string, reason: string) =>
  rpc<Json>('add_teacher_pay_adjustment', { p_statement_id: statementId, p_minutes: minutes, p_amount: amount, p_currency: currency, p_reason: reason });
export const setTeacherPayRate = (teacherId: string, hourlyRate: number, currency: string, effectiveFrom: string, note?: string) =>
  rpc<{ rate_id: string; resynced_sessions: number }>('set_teacher_pay_rate', {
    p_teacher_id: teacherId, p_hourly_rate: hourlyRate, p_currency: currency, p_effective_from: effectiveFrom, p_note: note || null,
  });

export async function listTeacherPayRates(teacherId: string) {
  const client = requireSupabase();
  const { data, error } = await client.from('teacher_pay_rates').select('*').eq('teacher_id', teacherId).order('effective_from', { ascending: false });
  if (error) throw toAcademyError(error);
  return (data || []) as PayRate[];
}

export async function getOperationsPolicy() {
  const client = requireSupabase();
  const { data, error } = await client.from('academy_settings').select('value, updated_at').eq('key', 'academy_operations_policy').maybeSingle();
  if (error) throw toAcademyError(error);
  return { policy: (data?.value || null) as OperationsPolicy | null, updatedAt: (data?.updated_at || null) as string | null };
}

export const saveOperationsPolicy = (policy: OperationsPolicy) => rpc<OperationsPolicy>('save_academy_operations_policy', { p_value: policy });
export const getReconciliationReport = () => rpc<Record<string, unknown>>('academy_reconciliation_report');

// Teacher profile (admin-editable HR fields; RLS limits it to academic admins).
export type TeacherProfileRecord = {
  id: string; profile_id: string | null; full_name: string; gender: string | null; nationality: string | null; date_of_birth: string | null;
  phone: string | null; email: string | null; years_experience: number | null; qualification: string | null; specialization: string | null;
  languages: string[] | null; academy_start_date: string | null; status: string | null; availability: string | null; timezone: string | null;
  agreed_hours_per_week: number | null;
};

export async function getTeacherProfileRecord(teacherId: string) {
  const client = requireSupabase();
  const { data, error } = await client
    .from('teachers')
    .select('id, profile_id, full_name, gender, nationality, date_of_birth, phone, email, years_experience, qualification, specialization, languages, academy_start_date, status, availability, timezone, agreed_hours_per_week')
    .eq('id', teacherId)
    .single();
  if (error) throw toAcademyError(error);
  return data as TeacherProfileRecord;
}

export async function saveTeacherProfileRecord(teacherId: string, patch: Partial<TeacherProfileRecord>) {
  const client = requireSupabase();
  const { data, error } = await client.from('teachers').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', teacherId).select('id').single();
  if (error) throw toAcademyError(error);
  return data;
}

export async function getCurrentTeacherId() {
  const client = requireSupabase();
  const { data: auth } = await client.auth.getUser();
  if (!auth.user) return null;
  const { data } = await client.from('teachers').select('id').eq('profile_id', auth.user.id).maybeSingle();
  return (data?.id as string | undefined) || null;
}

export type PayrollTeacher = { teacher_id: string; full_name: string; status: string; hourly_rate: number | null; currency: string | null; effective_from: string | null };
export const listPayrollTeachers = () => rpc<PayrollTeacher[]>('list_payroll_teachers');

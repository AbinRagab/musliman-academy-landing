// Phase 5A: the Students workspace list. One page at a time from the database with the exact filtered total
// (PostgREST count=exact), so nothing is cut at 1,000 rows. Rows follow the caller's existing students
// policies: no new grant, function or policy is involved.
import { supabase } from '../../lib/supabaseClient';
import { studentReadiness, type Readiness, type StudentFix } from '../admin/people/readiness';
import { fetchActiveClassSchedulesByStudentIds, getNextClass } from './classSchedulesService';
import { getStudentDisplayName } from './displayNameUtils';
import { resolveTeacherNamesById } from './teachersService';

export type StudentReadinessFilter = 'all' | 'ready' | 'needs_setup' | 'no_program' | 'no_language' | 'no_teacher' | 'no_timezone' | 'no_schedule' | 'no_learner_type' | 'no_guardian';
export type StudentSort = 'created_desc' | 'created_asc' | 'name_asc';

export type StudentFilters = {
  search: string;
  /** 'all' or a stored status ('active', 'inactive'). */
  status: string;
  /** 'all', 'none' or a program id. */
  program: string;
  /** 'all', 'unassigned' or a teacher id (teachers.id). */
  teacher: string;
  /** 'all', 'none' or a teaching language code. */
  language: string;
  readiness: StudentReadinessFilter;
};

export const EMPTY_STUDENT_FILTERS: StudentFilters = { search: '', status: 'all', program: 'all', teacher: 'all', language: 'all', readiness: 'all' };

export type StudentDirectoryRow = {
  id: string;
  name: string;
  status: string;
  learnerType: string | null;
  programId: string | null;
  programName: string | null;
  teachingLanguage: string | null;
  assignedTeacherId: string | null;
  teacherName: string | null;
  level: string | null;
  timezone: string | null;
  guardianId: string | null;
  leadId: string | null;
  startDate: string | null;
  createdAt: string;
  scheduleNotes: string | null;
  hasSchedule: boolean;
  nextClass: string | null;
  readiness: Readiness<StudentFix>;
};

export type StudentPage = { total: number; rows: StudentDirectoryRow[] };
export type StudentCounts = { all: number; active: number; inactive: number; needsSetup: number };

type StudentDbRow = {
  id: string; student_name: string | null; status: string | null; learner_type: string | null; program_id: string | null;
  teaching_language: string | null; assigned_teacher_id: string | null; level: string | null; timezone: string | null;
  guardian_id: string | null; lead_id: string | null; start_date: string | null; created_at: string; schedule_notes: string | null;
  programs: { id: string; name: string } | Array<{ id: string; name: string }> | null;
};

const BASE_COLUMNS = 'id, student_name, status, learner_type, program_id, teaching_language, assigned_teacher_id, level, timezone, guardian_id, lead_id, start_date, created_at, schedule_notes, programs:program_id(id, name)';

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

/** Characters that would change the meaning of a PostgREST filter are dropped from the search text. */
export function safeSearchTerm(value: string) {
  return value.replace(/[,()*%\\:"'.]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

const MISSING_TIMEZONE = 'timezone.is.null,timezone.eq.';

const CHILD_WITHOUT_GUARDIAN = 'and(learner_type.eq.child,guardian_id.is.null)';
const CHILD_HAS_GUARDIAN = 'learner_type.neq.child,guardian_id.not.is.null';

/** The filters as PostgREST conditions. Exported for unit tests; the same rules as studentReadiness(). */
export function studentFilterPlan(filters: StudentFilters) {
  const eq: Array<[string, string]> = [];
  const isNull: string[] = [];
  const notNull: string[] = [];
  const or: string[] = [];
  let schedule: 'none' | 'missing' | 'present' | 'missing-or' = 'none';

  if (filters.status !== 'all') eq.push(['status', filters.status]);
  if (filters.program === 'none') isNull.push('program_id'); else if (filters.program !== 'all') eq.push(['program_id', filters.program]);
  if (filters.teacher === 'unassigned') isNull.push('assigned_teacher_id'); else if (filters.teacher !== 'all') eq.push(['assigned_teacher_id', filters.teacher]);
  if (filters.language === 'none') isNull.push('teaching_language'); else if (filters.language !== 'all') eq.push(['teaching_language', filters.language]);

  switch (filters.readiness) {
    case 'ready':
      notNull.push('program_id', 'teaching_language', 'learner_type', 'assigned_teacher_id', 'timezone');
      or.push(CHILD_HAS_GUARDIAN);
      schedule = 'present';
      break;
    case 'needs_setup':
      or.push(`program_id.is.null,teaching_language.is.null,learner_type.is.null,assigned_teacher_id.is.null,${MISSING_TIMEZONE},class_schedules.is.null,${CHILD_WITHOUT_GUARDIAN}`);
      schedule = 'missing-or';
      break;
    case 'no_program': isNull.push('program_id'); break;
    case 'no_language': isNull.push('teaching_language'); break;
    case 'no_teacher': isNull.push('assigned_teacher_id'); break;
    case 'no_timezone': or.push(MISSING_TIMEZONE); break;
    case 'no_schedule': schedule = 'missing'; break;
    case 'no_learner_type': isNull.push('learner_type'); break;
    case 'no_guardian': eq.push(['learner_type', 'child']); isNull.push('guardian_id'); break;
    default: break;
  }

  const term = safeSearchTerm(filters.search);
  if (term) {
    const pattern = `*${term}*`;
    or.push(['student_name', 'email', 'phone', 'whatsapp', 'country', 'parent_name'].map((column) => `${column}.ilike.${pattern}`).join(','));
  }

  return { eq, isNull, notNull, or, schedule, blankTimezone: filters.readiness === 'ready' };
}

function buildQuery(filters: StudentFilters, options: { head?: boolean; columns?: string } = {}): any {
  const plan = studentFilterPlan(filters);
  const embedSchedules = plan.schedule !== 'none';
  const columns = `${options.columns ?? BASE_COLUMNS}${embedSchedules ? ', class_schedules(id)' : ''}`;
  let query = requireSupabase().from('students').select(columns, { count: 'exact', head: options.head });
  plan.eq.forEach(([column, value]) => { query = query.eq(column, value); });
  plan.isNull.forEach((column) => { query = query.is(column, null); });
  plan.notNull.forEach((column) => { query = query.not(column, 'is', null); });
  if (plan.blankTimezone) query = query.neq('timezone', '');
  if (embedSchedules) query = query.eq('class_schedules.status', 'active');
  if (plan.schedule === 'missing') query = query.is('class_schedules', null);
  if (plan.schedule === 'present') query = query.not('class_schedules', 'is', null);
  plan.or.forEach((condition) => { query = query.or(condition); });
  return query;
}

function sortQuery(query: ReturnType<typeof buildQuery>, sort: StudentSort) {
  if (sort === 'name_asc') return query.order('student_name', { ascending: true, nullsFirst: false }).order('id');
  if (sort === 'created_asc') return query.order('created_at', { ascending: true }).order('id');
  return query.order('created_at', { ascending: false }).order('id');
}

async function hydrate(rows: StudentDbRow[]): Promise<StudentDirectoryRow[]> {
  if (!rows.length) return [];
  const [teacherNames, schedules] = await Promise.all([
    resolveTeacherNamesById(rows.map((row) => row.assigned_teacher_id || '').filter(Boolean)),
    fetchActiveClassSchedulesByStudentIds(rows.map((row) => row.id)),
  ]);
  const schedulesByStudent = new Map<string, typeof schedules>();
  schedules.forEach((schedule) => {
    schedulesByStudent.set(schedule.student_id, [...(schedulesByStudent.get(schedule.student_id) || []), schedule]);
  });
  return rows.map((row) => {
    const program = Array.isArray(row.programs) ? row.programs[0] : row.programs;
    const own = schedulesByStudent.get(row.id) || [];
    const next = getNextClass(own);
    const status = row.status || 'active';
    return {
      id: row.id,
      name: getStudentDisplayName(row),
      status,
      learnerType: row.learner_type,
      programId: row.program_id,
      programName: program?.name || null,
      teachingLanguage: row.teaching_language,
      assignedTeacherId: row.assigned_teacher_id,
      teacherName: row.assigned_teacher_id ? teacherNames.get(row.assigned_teacher_id) || null : null,
      level: row.level,
      timezone: row.timezone,
      guardianId: row.guardian_id,
      leadId: row.lead_id,
      startDate: row.start_date,
      createdAt: row.created_at,
      scheduleNotes: row.schedule_notes,
      hasSchedule: own.length > 0,
      nextClass: next ? next.label : null,
      readiness: studentReadiness({
        status,
        programId: row.program_id,
        teachingLanguage: row.teaching_language,
        assignedTeacherId: row.assigned_teacher_id,
        timezone: row.timezone,
        hasSchedule: own.length > 0,
        learnerType: row.learner_type,
        guardianId: row.guardian_id,
      }),
    };
  });
}

export async function fetchStudentsPage(filters: StudentFilters, sort: StudentSort, limit: number, offset: number): Promise<StudentPage> {
  const { data, error, count } = await sortQuery(buildQuery(filters), sort).range(offset, offset + limit - 1);
  if (error) throw error;
  return { total: count ?? 0, rows: await hydrate((data || []) as StudentDbRow[]) };
}

/** One student as a directory row (for links that open a fix directly, e.g. ?open=<id>&fix=set_schedule). */
export async function fetchStudentDirectoryRow(studentId: string): Promise<StudentDirectoryRow | null> {
  const { data, error } = await buildQuery(EMPTY_STUDENT_FILTERS).eq('id', studentId).limit(1);
  if (error) throw error;
  const rows = await hydrate((data || []) as StudentDbRow[]);
  return rows[0] ?? null;
}

/** Exact totals for the summary line: every student the caller can see, active, inactive and active needing setup. */
export async function fetchStudentCounts(): Promise<StudentCounts> {
  const head = (filters: Partial<StudentFilters>) => buildQuery({ ...EMPTY_STUDENT_FILTERS, ...filters }, { head: true, columns: 'id' });
  const results = await Promise.all([
    head({}),
    head({ status: 'active' }),
    head({ status: 'inactive' }),
    head({ status: 'active', readiness: 'needs_setup' }),
  ]);
  const failed = results.find((result) => result.error);
  if (failed) throw failed.error;
  const [all, active, inactive, needsSetup] = results.map((result) => result.count ?? 0);
  return { all, active, inactive, needsSetup };
}

/** Every student matching the filters, page by page, for export. Stops with an error rather than export a partial list. */
export async function fetchAllStudents(filters: StudentFilters, sort: StudentSort): Promise<StudentDirectoryRow[]> {
  const rows: StudentDirectoryRow[] = [];
  let total = Infinity;
  while (rows.length < total) {
    const page = await fetchStudentsPage(filters, sort, 200, rows.length);
    total = page.total;
    rows.push(...page.rows);
    if (!page.rows.length) break;
  }
  if (rows.length !== total) throw new Error(`Export stopped at ${rows.length} of ${total} students. Please try again.`);
  return rows;
}

/** Learner type, teaching language and time zone of one student (readiness items). Same students policy as the other edits. */
export async function updateStudentLanguageAndTimezone(studentId: string, input: { teachingLanguage: string | null; timezone: string | null; learnerType?: string | null }) {
  const changes: Record<string, string | null> = { teaching_language: input.teachingLanguage, timezone: input.timezone };
  if (input.learnerType !== undefined) changes.learner_type = input.learnerType;
  const { data, error } = await requireSupabase()
    .from('students')
    .update(changes)
    .eq('id', studentId)
    .select('id, teaching_language, timezone, learner_type')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('The student record was not updated. You may not have access to change it.');
  return data;
}

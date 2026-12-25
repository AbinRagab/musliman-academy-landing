// Phase 5A: the Teachers workspace list. Programs and teaching languages come from teacher_program_languages
// (the structured data matching uses), not the free-text profile fields. One page at a time with the exact
// filtered total; rows follow the caller's existing teachers policies (no new grant, function or policy).
import { supabase } from '../../lib/supabaseClient';
import { teacherReadiness, type Readiness, type TeacherFix } from '../admin/people/readiness';
import { safeSearchTerm } from './studentDirectoryService';

export type TeacherReadinessFilter = 'all' | 'ready' | 'needs_setup' | 'no_programs' | 'no_availability' | 'no_timezone' | 'no_account';
export type TeacherSort = 'name_asc' | 'created_desc';

export type TeacherFilters = {
  search: string;
  status: string;
  /** 'all' or a program id: teachers who teach it (in any language, or in the language below). */
  program: string;
  /** 'all' or a teaching language code. */
  language: string;
  readiness: TeacherReadinessFilter;
};

export const EMPTY_TEACHER_FILTERS: TeacherFilters = { search: '', status: 'all', program: 'all', language: 'all', readiness: 'all' };

export type TeacherProgramLanguages = { programId: string; programName: string; languages: string[] };

export type TeacherDirectoryRow = {
  id: string;
  profileId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  status: string;
  /** Free-text specialization from the profile (shown as a note; not used for matching). */
  specializationNote: string | null;
  /** Free-text spoken languages from the profile (not used for matching). */
  spokenLanguages: string[];
  timezone: string | null;
  agreedHoursPerWeek: number | null;
  createdAt: string;
  teaches: TeacherProgramLanguages[];
  languageCodes: string[];
  availabilityCount: number;
  activeStudents: number;
  scheduledTrials: number;
  readiness: Readiness<TeacherFix>;
};

export type TeacherPage = { total: number; rows: TeacherDirectoryRow[] };
export type TeacherCounts = { all: number; active: number; inactive: number; needsSetup: number };

type Count = Array<{ count: number }> | null;
type TeacherDbRow = {
  id: string; profile_id: string | null; full_name: string | null; email: string | null; phone: string | null;
  specialization: string | null; languages: string[] | null; status: string | null; timezone: string | null;
  agreed_hours_per_week: number | string | null; created_at: string;
  profile: { full_name: string | null; email: string | null; phone: string | null; status: string | null } | null;
  tpl: Array<{ program_id: string; language_code: string; program: { id: string; name: string } | null }> | null;
  twa: Array<{ id: string }> | null;
  account: { id: string } | null;
  active_students: Count;
  scheduled_trials: Count;
};

const COLUMNS = [
  'id, profile_id, full_name, email, phone, specialization, languages, status, timezone, agreed_hours_per_week, created_at',
  'profile:profile_id(full_name, email, phone, status)',
  'tpl:teacher_program_languages(program_id, language_code, program:program_id(id, name))',
  'twa:teacher_weekly_availability(id)',
  // Present only when the linked profile is active (filtered below): the "active dashboard account" item.
  'account:profile_id(id)',
  'active_students:students(count)',
  'scheduled_trials:free_trials(count)',
].join(', ');

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

const MISSING_TIMEZONE = 'timezone.is.null,timezone.eq.';

/** The filters as PostgREST conditions (exported for unit tests); the same rules as teacherReadiness(). */
export function teacherFilterPlan(filters: TeacherFilters) {
  const eq: Array<[string, string]> = [];
  const isNull: string[] = [];
  const notNull: string[] = [];
  const or: string[] = [];
  const teaches: Array<[string, string]> = [];

  if (filters.status !== 'all') eq.push(['status', filters.status]);
  if (filters.program !== 'all') teaches.push(['program_id', filters.program]);
  if (filters.language !== 'all') teaches.push(['language_code', filters.language]);

  switch (filters.readiness) {
    case 'ready':
      notNull.push('account', 'tpl', 'twa', 'timezone');
      break;
    case 'needs_setup':
      or.push(`account.is.null,tpl.is.null,twa.is.null,${MISSING_TIMEZONE}`);
      break;
    case 'no_programs': isNull.push('tpl'); break;
    case 'no_availability': isNull.push('twa'); break;
    case 'no_timezone': or.push(MISSING_TIMEZONE); break;
    case 'no_account': isNull.push('account'); break;
    default: break;
  }

  const term = safeSearchTerm(filters.search);
  if (term) or.push(['full_name', 'email', 'phone', 'specialization'].map((column) => `${column}.ilike.*${term}*`).join(','));

  return { eq, isNull, notNull, or, teaches, blankTimezone: filters.readiness === 'ready' };
}

function buildQuery(filters: TeacherFilters, options: { head?: boolean } = {}): any {
  const plan = teacherFilterPlan(filters);
  // One teacher_program_languages row must match program and language together ("teaches X in Y").
  const columns = `${options.head ? 'id, account:profile_id(id), tpl:teacher_program_languages(program_id), twa:teacher_weekly_availability(id)' : COLUMNS}${plan.teaches.length ? ', match:teacher_program_languages!inner(program_id, language_code)' : ''}`;
  let query = requireSupabase().from('teachers').select(columns, { count: 'exact', head: options.head });
  plan.eq.forEach(([column, value]) => { query = query.eq(column, value); });
  plan.teaches.forEach(([column, value]) => { query = query.eq(`match.${column}`, value); });
  plan.isNull.forEach((column) => { query = query.is(column, null); });
  plan.notNull.forEach((column) => { query = query.not(column, 'is', null); });
  if (plan.blankTimezone) query = query.neq('timezone', '');
  query = query.eq('account.status', 'active');
  if (!options.head) {
    query = query.eq('active_students.status', 'active').eq('scheduled_trials.status', 'scheduled');
  }
  plan.or.forEach((condition) => { query = query.or(condition); });
  return query;
}

const countOf = (value: Count) => (Array.isArray(value) && value[0] ? Number(value[0].count) || 0 : 0);

export function toTeacherRow(row: TeacherDbRow): TeacherDirectoryRow {
  const status = row.status || row.profile?.status || 'active';
  const byProgram = new Map<string, TeacherProgramLanguages>();
  (row.tpl || []).forEach((entry) => {
    const current = byProgram.get(entry.program_id) || { programId: entry.program_id, programName: entry.program?.name || '', languages: [] };
    if (!current.languages.includes(entry.language_code)) current.languages.push(entry.language_code);
    byProgram.set(entry.program_id, current);
  });
  const teaches = Array.from(byProgram.values()).sort((a, b) => a.programName.localeCompare(b.programName));
  const hours = row.agreed_hours_per_week === null || row.agreed_hours_per_week === '' ? null : Number(row.agreed_hours_per_week);
  const availabilityCount = (row.twa || []).length;
  return {
    id: row.id,
    profileId: row.profile_id,
    name: row.profile?.full_name || row.full_name || 'Teacher',
    email: row.profile?.email || row.email || null,
    phone: row.profile?.phone || row.phone || null,
    status,
    specializationNote: row.specialization?.trim() || null,
    spokenLanguages: (row.languages || []).filter(Boolean),
    timezone: row.timezone,
    agreedHoursPerWeek: Number.isFinite(hours) ? hours : null,
    createdAt: row.created_at,
    teaches,
    languageCodes: Array.from(new Set(teaches.flatMap((entry) => entry.languages))),
    availabilityCount,
    activeStudents: countOf(row.active_students),
    scheduledTrials: countOf(row.scheduled_trials),
    readiness: teacherReadiness({
      status,
      programLanguageCount: (row.tpl || []).length,
      availabilityCount,
      timezone: row.timezone,
      hasActiveAccount: Boolean(row.account),
    }),
  };
}

export async function fetchTeachersPage(filters: TeacherFilters, sort: TeacherSort, limit: number, offset: number): Promise<TeacherPage> {
  let query = buildQuery(filters);
  query = sort === 'created_desc'
    ? query.order('created_at', { ascending: false }).order('id')
    : query.order('full_name', { ascending: true, nullsFirst: false }).order('id');
  const { data, error, count } = await query.range(offset, offset + limit - 1);
  if (error) throw error;
  return { total: count ?? 0, rows: ((data || []) as TeacherDbRow[]).map(toTeacherRow) };
}

export async function fetchTeacherCounts(): Promise<TeacherCounts> {
  const head = (filters: Partial<TeacherFilters>) => buildQuery({ ...EMPTY_TEACHER_FILTERS, ...filters }, { head: true });
  const results = await Promise.all([head({}), head({ status: 'active' }), head({ status: 'inactive' }), head({ status: 'active', readiness: 'needs_setup' })]);
  const failed = results.find((result) => result.error);
  if (failed) throw failed.error;
  const [all, active, inactive, needsSetup] = results.map((result) => result.count ?? 0);
  return { all, active, inactive, needsSetup };
}

export async function fetchAllTeachers(filters: TeacherFilters, sort: TeacherSort): Promise<TeacherDirectoryRow[]> {
  const rows: TeacherDirectoryRow[] = [];
  let total = Infinity;
  while (rows.length < total) {
    const page = await fetchTeachersPage(filters, sort, 200, rows.length);
    total = page.total;
    rows.push(...page.rows);
    if (!page.rows.length) break;
  }
  if (rows.length !== total) throw new Error(`Export stopped at ${rows.length} of ${total} teachers. Please try again.`);
  return rows;
}

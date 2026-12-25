// Phase 5E: a student's complete academic history (classes, attendance, homework, evaluations), one page at a
// time with exact totals, plus statistics computed over every record instead of the 20 most recent.
// Read-only; rows follow the caller's existing policies (staff, the assigned teacher, or the student).
import { supabase } from '../../lib/supabaseClient';
import { getAcademyTodayDate } from './dateUtils';

export type AcademicKind = 'classes' | 'attendance' | 'homework' | 'evaluations';

export type AcademicClass = { id: string; class_date: string | null; start_time: string | null; status: string | null; lesson_title: string | null; lesson_covered: string | null; session_type: string | null; duration_minutes: number | null };
export type AcademicAttendance = { id: string; status: string; notes: string | null; marked_at: string | null; class_id: string | null; classDate?: string | null };
export type AcademicHomework = { id: string; title: string | null; status: string | null; due_at: string | null; created_at: string };
export type AcademicEvaluation = { id: string; recitation_rating: number | null; tajweed_rating: number | null; understanding_rating: number | null; behavior_rating: number | null; progress_feedback: string | null; created_at: string };

export type AcademicRowByKind = { classes: AcademicClass; attendance: AcademicAttendance; homework: AcademicHomework; evaluations: AcademicEvaluation };

const SOURCES: Record<AcademicKind, { table: string; columns: string; order: string }> = {
  classes: { table: 'classes', columns: 'id, class_date, start_time, status, lesson_title, lesson_covered, session_type, duration_minutes', order: 'class_date' },
  attendance: { table: 'attendance', columns: 'id, status, notes, marked_at, class_id', order: 'marked_at' },
  homework: { table: 'homework_assignments', columns: 'id, title, status, due_at, created_at', order: 'created_at' },
  evaluations: { table: 'evaluations', columns: 'id, recitation_rating, tajweed_rating, understanding_rating, behavior_rating, progress_feedback, created_at', order: 'created_at' },
};

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

/** One page of one kind, newest first, with the exact total the caller can see. */
export async function fetchAcademicPage<K extends AcademicKind>(kind: K, studentId: string, limit: number, offset: number): Promise<{ total: number; rows: Array<AcademicRowByKind[K]> }> {
  const client = requireSupabase();
  const source = SOURCES[kind];
  let query = client.from(source.table).select(source.columns, { count: 'exact' }).eq('student_id', studentId)
    .order(source.order, { ascending: false, nullsFirst: false });
  if (kind === 'classes') query = query.order('start_time', { ascending: false, nullsFirst: false });
  const { data, error, count } = await query.order('id').range(offset, offset + limit - 1);
  if (error) throw error;
  let rows = (data || []) as unknown as Array<AcademicRowByKind[K]>;
  if (kind === 'attendance') {
    const classIds = Array.from(new Set((rows as AcademicAttendance[]).map((row) => row.class_id).filter(Boolean))) as string[];
    if (classIds.length) {
      const { data: classes } = await client.from('classes').select('id, class_date').in('id', classIds);
      const dateById = new Map((classes || []).map((row: { id: string; class_date: string | null }) => [row.id, row.class_date]));
      rows = (rows as AcademicAttendance[]).map((row) => ({ ...row, classDate: row.class_id ? dateById.get(row.class_id) ?? null : null })) as Array<AcademicRowByKind[K]>;
    }
  }
  return { total: count ?? 0, rows };
}

export type AcademicSummary = {
  totals: Record<AcademicKind, number>;
  completedClasses: number;
  attendance: { present: number; late: number; absent: number; excused: number; counted: number; rate: number | null };
  /** Average of every rating on every evaluation, as a percentage of the 5-point scale. */
  progress: number | null;
  ratingsCounted: number;
};

const ATTENDANCE_STATUSES = ['present', 'late', 'absent', 'excused', 'cancelled'] as const;

/** Exact totals and statistics over the student's whole history (head counts; evaluations read in full pages). */
export async function fetchAcademicSummary(studentId: string): Promise<AcademicSummary> {
  const client = requireSupabase();
  const head = (table: string) => client.from(table).select('id', { count: 'exact', head: true }).eq('student_id', studentId);
  const results = await Promise.all([
    head('classes'),
    head('attendance'),
    head('homework_assignments'),
    head('evaluations'),
    head('classes').eq('status', 'completed'),
    ...ATTENDANCE_STATUSES.map((status) => head('attendance').eq('status', status)),
  ]);
  const failed = results.find((result) => result.error);
  if (failed) throw failed.error;
  const [classes, attendance, homework, evaluations, completedClasses, present, late, absent, excused, cancelled] = results.map((result) => result.count ?? 0);

  // Ratings over every evaluation (paged so no row is left out).
  const ratings: number[] = [];
  for (let offset = 0; offset < evaluations; offset += 1000) {
    const { data, error } = await client.from('evaluations').select('recitation_rating, tajweed_rating, understanding_rating, behavior_rating')
      .eq('student_id', studentId).order('created_at').order('id').range(offset, offset + 999);
    if (error) throw error;
    (data || []).forEach((row) => [row.recitation_rating, row.tajweed_rating, row.understanding_rating, row.behavior_rating]
      .map(Number).filter((value) => Number.isFinite(value) && value > 0).forEach((value) => ratings.push(value)));
    if (!data?.length) break;
  }

  // Excused and cancelled sessions are not counted against the rate (same rule as before); every other status is.
  const counted = attendance - excused - cancelled;
  return {
    totals: { classes, attendance, homework, evaluations },
    completedClasses,
    attendance: { present, late, absent, excused, counted, rate: counted ? Math.round(((present + late) / counted) * 100) : null },
    progress: ratings.length ? Math.round((ratings.reduce((sum, value) => sum + value, 0) / (ratings.length * 5)) * 100) : null,
    ratingsCounted: ratings.length,
  };
}

/** The next class that has not happened yet (earliest first), not the latest scheduled one in a capped list. */
export async function fetchNextClass(studentId: string) {
  const { data, error } = await requireSupabase().from('classes').select('id, class_date, start_time, status')
    .eq('student_id', studentId).in('status', ['scheduled', 'live', 'rescheduled']).gte('class_date', getAcademyTodayDate())
    .order('class_date', { ascending: true }).order('start_time', { ascending: true, nullsFirst: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data as { id: string; class_date: string; start_time: string | null; status: string } | null;
}

// ---------------------------------------------------------------------------------------------------------
// Chronological timeline: the four sources merged newest first, read page by page from each source, so the
// timeline can be followed to the very first record without loading everything at once.

export type TimelineEntry =
  | { kind: 'classes'; at: string; row: AcademicClass }
  | { kind: 'attendance'; at: string; row: AcademicAttendance }
  | { kind: 'homework'; at: string; row: AcademicHomework }
  | { kind: 'evaluations'; at: string; row: AcademicEvaluation };

const TIMELINE_KINDS: AcademicKind[] = ['classes', 'attendance', 'homework', 'evaluations'];

export function entryTime(kind: AcademicKind, row: AcademicRowByKind[AcademicKind]): string {
  if (kind === 'classes') { const c = row as AcademicClass; return c.class_date ? `${c.class_date}T${c.start_time || '00:00:00'}` : ''; }
  if (kind === 'attendance') { const a = row as AcademicAttendance; return a.marked_at || (a.classDate ? `${a.classDate}T00:00:00` : ''); }
  return (row as AcademicHomework | AcademicEvaluation).created_at || '';
}

type SourceState = { buffer: TimelineEntry[]; fetched: number; total: number | null };

/** Merges the four sources newest first. next(n) returns the next n entries; done says when every record has been returned. */
type PageLoader = (kind: AcademicKind, studentId: string, limit: number, offset: number) => Promise<{ total: number; rows: Array<AcademicRowByKind[AcademicKind]> }>;

export function createTimeline(studentId: string, chunk = 25, loadPage: PageLoader = fetchAcademicPage) {
  const sources = new Map<AcademicKind, SourceState>(TIMELINE_KINDS.map((kind) => [kind, { buffer: [], fetched: 0, total: null }]));
  let returned = 0;
  // Calls run one after another, so overlapping requests (a double click, a re-run effect) never take the same records twice.
  let queue: Promise<unknown> = Promise.resolve();

  async function fill(kind: AcademicKind) {
    const state = sources.get(kind)!;
    if (state.buffer.length || (state.total !== null && state.fetched >= state.total)) return;
    const page = await loadPage(kind, studentId, chunk, state.fetched);
    state.total = page.total;
    state.fetched += page.rows.length;
    if (!page.rows.length) state.total = state.fetched;
    state.buffer.push(...page.rows.map((row) => ({ kind, at: entryTime(kind, row), row }) as TimelineEntry));
  }

  async function take(count: number): Promise<TimelineEntry[]> {
    const out: TimelineEntry[] = [];
    while (out.length < count) {
      await Promise.all(TIMELINE_KINDS.map(fill));
      let best: AcademicKind | null = null;
      for (const kind of TIMELINE_KINDS) {
        const head = sources.get(kind)!.buffer[0];
        if (head && (!best || head.at > sources.get(best)!.buffer[0].at)) best = kind;
      }
      if (!best) break;
      out.push(sources.get(best)!.buffer.shift()!);
    }
    returned += out.length;
    return out;
  }

  return {
    next(count: number): Promise<TimelineEntry[]> {
      const run = queue.then(() => take(count));
      queue = run.catch(() => undefined);
      return run;
    },
    get total() {
      return TIMELINE_KINDS.reduce((sum, kind) => sum + (sources.get(kind)!.total ?? 0), 0);
    },
    get returned() {
      return returned;
    },
    get done() {
      return TIMELINE_KINDS.every((kind) => { const state = sources.get(kind)!; return state.total !== null && state.fetched >= state.total && !state.buffer.length; });
    },
  };
}

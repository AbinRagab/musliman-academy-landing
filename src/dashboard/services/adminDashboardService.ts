import { supabase } from '../../lib/supabaseClient';
import { cairoDayRange } from '../kpi/definitions';
import { getAcademyTodayDate } from './dateUtils';
import { resolveTeacherNamesById } from './teachersService';
import { formatDate } from '../i18n/format';
import { activityChannel, activityStatus, activityTitle } from './activityLabels';

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

export type AdminDashboardClass = {
  id: string;
  time: string;
  className: string;
  teacher: string;
  students: string;
  meeting: string;
  attendanceSubmitted: string;
  teacherReport: string;
  homeworkSet: string;
  status: string;
};

// Counters come from dashboard_kpis() (src/dashboard/kpi). This service only loads the two
// lists on the Dashboard, and throws on failure so the page can show an error instead of "none".

/** Sessions starting today (Cairo date), cancelled excluded: the same rule as KPI O1. */
export async function fetchAdminTodayClasses(): Promise<AdminDashboardClass[]> {
  return fetchTodayClasses(getAcademyTodayDate());
}

export async function fetchAdminRecentActivity() {
  return fetchRecentActivity();
}

async function fetchTodayClasses(today: string): Promise<AdminDashboardClass[]> {
  const client = requireSupabase();
  const { start, end } = cairoDayRange(today);
  const { data, error } = await client
    .from('classes')
    .select('*')
    .gte('starts_at', start)
    .lt('starts_at', end)
    .neq('status', 'cancelled')
    .order('starts_at', { ascending: true });

  if (error) throw error;
  if (!data?.length) return [];

  const teacherIds = Array.from(new Set(data.map((classRow) => classRow.teacher_id).filter(Boolean))) as string[];
  const studentIds = Array.from(new Set(data.map((classRow) => classRow.student_id).filter(Boolean))) as string[];
  const [teacherById, studentsResult, attendanceResult] = await Promise.all([
    resolveTeacherNamesById(teacherIds),
    studentIds.length ? client.from('students').select('id, student_name').in('id', studentIds) : Promise.resolve({ data: [], error: null }),
    client.from('attendance').select('class_id').in('class_id', data.map((classRow) => classRow.id)),
  ]);
  if (studentsResult.error) throw studentsResult.error;
  if (attendanceResult.error) throw attendanceResult.error;

  const studentById = new Map((studentsResult.data || []).map((student) => [student.id, student.student_name]));
  const attendanceClassIds = new Set((attendanceResult.data || []).map((record) => record.class_id));

  return data.map((classRow): AdminDashboardClass => ({
    id: classRow.id,
    time: formatTime(classRow.scheduled_start_at || classRow.start_time),
    className: classRow.class_title || classRow.lesson_title || 'Class session',
    teacher: classRow.teacher_id ? teacherById.get(classRow.teacher_id) || 'Teacher' : 'Unassigned',
    students: classRow.student_id ? studentById.get(classRow.student_id) || 'Student' : 'No student assigned',
    meeting: classRow.meeting_link || 'Meeting link pending',
    attendanceSubmitted: attendanceClassIds.has(classRow.id) ? 'submitted' : 'pending',
    teacherReport: classRow.lesson_covered || classRow.homework ? 'submitted' : classRow.status === 'completed' ? 'needs report' : 'not due',
    homeworkSet: classRow.homework ? 'set' : 'pending',
    status: classRow.status || 'scheduled',
  }));
}

async function fetchRecentActivity() {
  const client = requireSupabase();
  const { data, error } = await client
    .from('notification_logs')
    .select('status, template_key, channel, created_at')
    .order('created_at', { ascending: false })
    .limit(5);

  if (error) throw error;
  if (!data?.length) return [];

  return data.map((log) => ({
    title: activityTitle(log.template_key),
    channel: activityChannel(log.channel),
    status: activityStatus(log.status),
    at: log.created_at as string | null,
    icon: 'bell',
  }));
}

function formatTime(value?: string | null) {
  if (!value) {
    return 'Time pending';
  }

  if (/^\d{2}:\d{2}/.test(value)) {
    const [hours, minutes] = value.split(':').map(Number);
    const parsed = new Date();
    parsed.setHours(hours, minutes, 0, 0);
    return formatDate(parsed, { hour: '2-digit', minute: '2-digit' });
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : formatDate(parsed, { hour: '2-digit', minute: '2-digit' });
}

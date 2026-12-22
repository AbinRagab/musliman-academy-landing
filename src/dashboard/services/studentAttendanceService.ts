import { supabase } from '../../lib/supabaseClient';
import { resolveCurrentStudentProfile, type StudentAttendanceRecord, type StudentAttendanceStatus } from './studentService';
import { resolveTeacherNamesById } from './teachersService';
import { formatDate as formatLocalized } from '../i18n/format';

export type StudentAttendanceFilters = {
  month: string;
  status: 'all' | StudentAttendanceStatus;
  program: string;
};

export function getAttendanceSummary(records: StudentAttendanceRecord[]) {
  const present = records.filter((record) => record.status === 'present').length;
  const late = records.filter((record) => record.status === 'late').length;
  const absent = records.filter((record) => record.status === 'absent').length;
  const excused = records.filter((record) => record.status === 'excused').length;
  const attended = present + late;
  const rate = records.length ? Math.round((attended / records.length) * 100) : 0;

  return { rate: `${rate}%`, present, absent, late, excused };
}

export async function fetchStudentAttendanceData() {
  if (!supabase) {
    const records: StudentAttendanceRecord[] = [];
    return { records, summary: getAttendanceSummary(records) };
  }

  const profile = await resolveCurrentStudentProfile();

  if (!profile.id) {
    const records: StudentAttendanceRecord[] = [];
    return { records, summary: getAttendanceSummary(records) };
  }

  const { data, error } = await supabase
    .from('attendance')
    .select('*')
    .eq('student_id', profile.id)
    .order('marked_at', { ascending: false });

  if (error) {
    throw error;
  }

  if (!data?.length) {
    const records: StudentAttendanceRecord[] = [];
    return { records, summary: getAttendanceSummary(records) };
  }

  const classIds = Array.from(new Set(data.map((record) => record.class_id).filter(Boolean))) as string[];
  const teacherIds = Array.from(new Set(data.map((record) => record.teacher_id).filter(Boolean))) as string[];
  const [classesResult, teachersById] = await Promise.all([
    classIds.length ? supabase.from('classes').select('id, class_title, lesson_title, class_date, scheduled_start_at, program_id').in('id', classIds) : Promise.resolve({ data: [] }),
    resolveTeacherNamesById(teacherIds),
  ]);

  const classesById = new Map((classesResult.data || []).map((classRecord) => [classRecord.id, classRecord]));

  const records = data.map((record): StudentAttendanceRecord => {
    const classRecord = record.class_id ? classesById.get(record.class_id) : null;

    return {
      id: record.id,
      classDate: formatDate(classRecord?.scheduled_start_at || classRecord?.class_date || record.marked_at || record.created_at),
      className: classRecord?.class_title || classRecord?.lesson_title || 'Class session',
      teacher: record.teacher_id ? teachersById.get(record.teacher_id) || 'Teacher' : 'Teacher',
      status: normalizeAttendanceStatus(record.status),
      notes: record.note || record.notes || '',
      programId: classRecord?.program_id || null,
      program: profile.program,
    };
  });

  return { records, summary: getAttendanceSummary(records) };
}

function normalizeAttendanceStatus(status?: string | null): StudentAttendanceStatus {
  if (status === 'present' || status === 'absent' || status === 'late' || status === 'excused' || status === 'cancelled') {
    return status;
  }

  return 'pending';
}

function formatDate(value?: string | null) {
  if (!value) {
    return 'Not recorded';
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : formatLocalized(parsed, { month: 'short', day: 'numeric', year: 'numeric' });
}

export async function reportAttendanceIssue(payload: { attendanceId: string; reason: string; message: string }) {
  if (!supabase) {
    return { success: false, payload };
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const { data: adminProfile, error: adminError } = await supabase
    .from('profiles')
    .select('id')
    .in('role', ['admin', 'super_admin', 'academic_manager'])
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (adminError) {
    throw adminError;
  }

  if (!adminProfile?.id) {
    throw new Error('No admin recipient is configured for attendance issue reports.');
  }

  const { error } = await supabase.from('messages').insert({
    sender_id: sessionData.session?.user.id || null,
    receiver_id: adminProfile.id,
    subject: `Attendance issue: ${payload.reason}`,
    body: `Attendance ID: ${payload.attendanceId}\n\n${payload.message}`,
  });

  return { success: !error, payload, error };
}

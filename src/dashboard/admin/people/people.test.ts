import { describe, expect, it } from 'vitest';
import { studentReadiness, teacherReadiness } from './readiness';
import { EMPTY_STUDENT_FILTERS, safeSearchTerm, studentFilterPlan } from '../../services/studentDirectoryService';
import { EMPTY_TEACHER_FILTERS, teacherFilterPlan, toTeacherRow } from '../../services/teacherDirectoryService';
import { createTimeline, type AcademicKind } from '../../services/studentAcademicHistoryService';
import { evidenceText } from '../admissions/duplicateEvidence';

const readyStudent = { status: 'active', programId: 'p1', teachingLanguage: 'ar', assignedTeacherId: 't1', timezone: 'Africa/Cairo', hasSchedule: true, learnerType: 'adult', guardianId: null };

describe('Phase 5A student readiness', () => {
  it('is ready only when program, teaching language, learner type, teacher, time zone and a weekly schedule are set', () => {
    expect(studentReadiness(readyStudent).state).toBe('ready');
    for (const [key, patch] of [
      ['program', { programId: null }], ['language', { teachingLanguage: null }], ['teacher', { assignedTeacherId: null }],
      ['timezone', { timezone: '  ' }], ['schedule', { hasSchedule: false }], ['learner_type', { learnerType: null }],
      ['guardian', { learnerType: 'child', guardianId: null }],
    ] as const) {
      const result = studentReadiness({ ...readyStudent, ...patch });
      expect(result.state).toBe('needs_setup');
      expect(result.missing.map((item) => item.key)).toEqual([key]);
    }
  });

  it('names the action that fixes each missing item', () => {
    const result = studentReadiness({ status: 'active', programId: null, teachingLanguage: null, assignedTeacherId: null, timezone: null, hasSchedule: false, learnerType: null, guardianId: null });
    expect(result.missing.map((item) => item.fix)).toEqual(['set_program', 'set_language', 'set_learner_type', 'assign_teacher', 'set_timezone', 'set_schedule']);
  });

  it('a child with a guardian is ready; an adult never needs one; optional fields are not inputs at all', () => {
    expect(studentReadiness({ ...readyStudent, learnerType: 'child', guardianId: 'g1' }).state).toBe('ready');
    expect(studentReadiness({ ...readyStudent, learnerType: 'adult', guardianId: null }).state).toBe('ready');
  });

  it('shows inactive students as inactive, not as needing setup', () => {
    expect(studentReadiness({ ...readyStudent, status: 'inactive', programId: null }).state).toBe('inactive');
  });
});

describe('Phase 5A teacher readiness', () => {
  const ready = { status: 'active', programLanguageCount: 2, availabilityCount: 3, timezone: 'Europe/London', hasActiveAccount: true };
  it('needs an active account, programs with languages, weekly availability and a time zone; optional fields never count', () => {
    expect(teacherReadiness(ready).state).toBe('ready');
    expect(teacherReadiness({ ...ready, hasActiveAccount: false }).missing.map((item) => item.key)).toEqual(['account']);
    expect(teacherReadiness(ready).items.map((item) => item.key)).toEqual(['account', 'programs', 'availability', 'timezone']);
    expect(teacherReadiness({ ...ready, programLanguageCount: 0, availabilityCount: 0, timezone: null }).missing.map((item) => item.key)).toEqual(['programs', 'availability', 'timezone']);
    expect(teacherReadiness({ ...ready, status: 'inactive', programLanguageCount: 0 }).state).toBe('inactive');
  });
});

describe('Phase 5A server filters', () => {
  it('drops characters that would change a PostgREST filter', () => {
    expect(safeSearchTerm(' a,b(c)*d%e:f "g". ')).toBe('a b c d e f g');
  });

  it('student "needs setup" uses the same rules as readiness, including no active schedule and a child without a guardian', () => {
    const plan = studentFilterPlan({ ...EMPTY_STUDENT_FILTERS, readiness: 'needs_setup' });
    expect(plan.or).toEqual(['program_id.is.null,teaching_language.is.null,learner_type.is.null,assigned_teacher_id.is.null,timezone.is.null,timezone.eq.,class_schedules.is.null,and(learner_type.eq.child,guardian_id.is.null)']);
    expect(plan.schedule).toBe('missing-or');
  });

  it('student "ready" requires every item and an active schedule', () => {
    const plan = studentFilterPlan({ ...EMPTY_STUDENT_FILTERS, readiness: 'ready' });
    expect(plan.notNull).toEqual(['program_id', 'teaching_language', 'learner_type', 'assigned_teacher_id', 'timezone']);
    expect(plan.or).toEqual(['learner_type.neq.child,guardian_id.not.is.null']);
    expect(plan.schedule).toBe('present');
    expect(plan.blankTimezone).toBe(true);
  });

  it('student filters combine (status, program, unassigned teacher, language, search)', () => {
    const plan = studentFilterPlan({ search: 'Sara', status: 'active', program: 'p1', teacher: 'unassigned', language: 'en', readiness: 'all' });
    expect(plan.eq).toEqual([['status', 'active'], ['program_id', 'p1'], ['teaching_language', 'en']]);
    expect(plan.isNull).toEqual(['assigned_teacher_id']);
    expect(plan.or[0]).toContain('student_name.ilike.*Sara*');
    expect(plan.schedule).toBe('none');
  });

  it('teacher program and language filters must match one teaching row together', () => {
    const plan = teacherFilterPlan({ ...EMPTY_TEACHER_FILTERS, program: 'p1', language: 'fr' });
    expect(plan.teaches).toEqual([['program_id', 'p1'], ['language_code', 'fr']]);
    expect(teacherFilterPlan({ ...EMPTY_TEACHER_FILTERS, readiness: 'needs_setup' }).or).toEqual(['account.is.null,tpl.is.null,twa.is.null,timezone.is.null,timezone.eq.']);
  });
});

describe('Phase 5A teacher row (B-6.3c: real teaching languages)', () => {
  it('groups teaching languages by program from teacher_program_languages, not the free-text fields', () => {
    const row = toTeacherRow({
      id: 't1', profile_id: null, full_name: 'Teacher One', email: null, phone: null, specialization: 'Quran', languages: ['English', 'Arabic'],
      status: 'active', timezone: 'Africa/Cairo', agreed_hours_per_week: '12', created_at: '2026-12-01T00:00:00Z', profile: null,
      tpl: [
        { program_id: 'p2', language_code: 'fr', program: { id: 'p2', name: 'Tajweed' } },
        { program_id: 'p1', language_code: 'ar', program: { id: 'p1', name: 'Arabic Language' } },
        { program_id: 'p2', language_code: 'en', program: { id: 'p2', name: 'Tajweed' } },
      ],
      twa: [{ id: 'w1' }], account: { id: 'u1' }, active_students: [{ count: 4 }], scheduled_trials: [{ count: 1 }],
    });
    expect(row.teaches).toEqual([
      { programId: 'p1', programName: 'Arabic Language', languages: ['ar'] },
      { programId: 'p2', programName: 'Tajweed', languages: ['fr', 'en'] },
    ]);
    expect(row.languageCodes).toEqual(['ar', 'fr', 'en']);
    expect(row.spokenLanguages).toEqual(['English', 'Arabic']);
    expect(row.agreedHoursPerWeek).toBe(12);
    expect(row.activeStudents).toBe(4);
    expect(row.readiness.state).toBe('ready');
  });
});

describe('Phase 5E academic timeline', () => {
  it('merges every source newest first and reaches the very first record', async () => {
    const data: Record<AcademicKind, Array<{ id: string; at: string }>> = {
      classes: Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, at: `2026-${String(12 - Math.floor(i / 3)).padStart(2, '0')}-${String(28 - (i % 3)).padStart(2, '0')}` })),
      attendance: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, at: `2026-11-${String(20 - i).padStart(2, '0')}T10:00:00Z` })),
      homework: [],
      evaluations: [{ id: 'e0', at: '2025-01-01T00:00:00Z' }],
    };
    const loader = async (kind: AcademicKind, _student: string, limit: number, offset: number) => ({
      total: data[kind].length,
      rows: data[kind].slice(offset, offset + limit).map((item) => (kind === 'classes'
        ? { id: item.id, class_date: item.at, start_time: '09:00:00', status: 'completed', lesson_title: null, lesson_covered: null, session_type: 'regular', duration_minutes: 30 }
        : kind === 'attendance' ? { id: item.id, status: 'present', notes: null, marked_at: item.at, class_id: null }
          : { id: item.id, recitation_rating: 4, tajweed_rating: 4, understanding_rating: 4, behavior_rating: 4, progress_feedback: null, created_at: item.at })),
    });
    const timeline = createTimeline('s1', 5, loader as any);
    const seen: string[] = [];
    while (!timeline.done) seen.push(...(await timeline.next(4)).map((entry) => entry.at));
    expect(seen).toHaveLength(38);
    expect(timeline.total).toBe(38);
    expect([...seen].sort().reverse()).toEqual(seen);
    expect(seen[seen.length - 1]).toBe('2025-01-01T00:00:00Z');
  });

  it('never returns a record twice when calls overlap (double click, re-run effect)', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, class_date: `2026-01-${String(28 - i).padStart(2, '0')}`, start_time: '09:00:00', status: 'completed', lesson_title: null, lesson_covered: null, session_type: 'regular', duration_minutes: 30 }));
    const loader = async (kind: AcademicKind, _student: string, limit: number, offset: number) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return kind === 'classes' ? { total: rows.length, rows: rows.slice(offset, offset + limit) } : { total: 0, rows: [] };
    };
    const timeline = createTimeline('s1', 5, loader as any);
    const [first, second] = await Promise.all([timeline.next(5), timeline.next(5)]);
    const third = await timeline.next(5);
    const ids = [...first, ...second, ...third].map((entry) => entry.row.id);
    expect(ids).toEqual(rows.map((row) => row.id));
    expect(timeline.done).toBe(true);
  });
});

describe('Phase 4 nit: duplicate evidence wording', () => {
  it('keeps only the first capital in English and uses the Arabic comma in Arabic', () => {
    expect(evidenceText(['Same WhatsApp number', 'Same name'], 'en')).toBe('Same WhatsApp number, same name');
    expect(evidenceText(['نفس رقم واتساب', 'نفس الاسم'], 'ar')).toBe('نفس رقم واتساب، نفس الاسم');
  });
});

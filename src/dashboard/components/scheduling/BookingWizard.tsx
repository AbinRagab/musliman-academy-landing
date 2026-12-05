import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import ProgramSelect from '../ProgramSelect';
import LearnerAvailabilityEditor from './LearnerAvailabilityEditor';
import SlotPicker, { type PickedSlot } from './SlotPicker';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { bookTrialSession, newBookingKey, rescheduleSession, toAcademyError } from '../../services/academyOpsService';
import { timezoneOptions } from '../../services/sessionTime';
import {
  ACADEMY_TIMEZONE,
  WEEKDAY_KEYS,
  addDays,
  formatDayHeader,
  formatTime,
  perspectives,
  weekRange,
  weekStartInZone,
  zonedParts,
} from '../../services/schedulingTime';
import { gapsAsUnconfirmed, setupGapLabels, unconfirmedLabels } from './schedulingLabels';
import { programSeparator, qualificationSummary } from '../teachers/teacherSetupModel';
import {
  bookRegularSession,
  findEligibleTeachers,
  getSchedulingMode,
  getLearnerSchedulingProfile,
  listTeachingLanguages,
  previewRecurringSchedule,
  replaceRecurringSchedule,
  updateLearnerBookingDetails,
  type EligibleTeacher,
  type EligibleTeachersResult,
  type LearnerSchedulingProfile,
  type RecurringPreview,
  type SchedulingMode,
  type SetupGap,
  type TeachingLanguage,
  type UnconfirmedCode,
} from '../../services/timetableService';

export type BookingMode = 'trial' | 'regular' | 'recurring' | 'reschedule';

export type RescheduleTarget = {
  id: string;
  version: number;
  starts_at: string;
  timezone: string;
  duration_minutes: number;
  session_type: 'trial' | 'regular';
  teacher_id: string | null;
  teacher_name: string | null;
  teacher_timezone: string | null;
  program_id: string | null;
  program: string | null;
  student_id: string | null;
  lead_id: string | null;
  learner_name: string | null;
};

type Step = 'learner' | 'program' | 'teacher' | 'slot' | 'summary' | 'done';
// manual: chosen from the incomplete-setup list (prepare mode); missing says what.
type ChosenTeacher = { id: string; profile_id: string | null; full_name: string; timezone: string | null; missing?: SetupGap[]; manual?: boolean };

const stepOrder: Step[] = ['learner', 'program', 'teacher', 'slot', 'summary'];
const stepLabels: Record<Step, string> = {
  learner: 'Learner',
  program: 'Program and language',
  teacher: 'Teacher',
  slot: 'Date and time',
  summary: 'Summary',
  done: 'Confirmed',
};
const durations = [20, 30, 45, 60, 90];
// A name search appears once the teacher step lists more teachers than this.
const SEARCH_FROM = 6;
const recurringWeeks = [4, 8, 12, 26, 46];
const retryCodes = ['TEACHER_CONFLICT', 'STUDENT_CONFLICT', 'OUTSIDE_TEACHER_HOURS', 'TEACHER_TIME_OFF', 'AVAILABILITY_NOT_CONFIGURED', 'RECURRING_CONFLICT', 'STALE_SESSION'];
const issueLabels: Record<string, string> = {
  AVAILABILITY_NOT_CONFIGURED: 'Teacher hours not configured',
  TEACHER_TIME_OFF: 'Teacher is off that day',
  OUTSIDE_TEACHER_HOURS: 'Outside the teacher\'s hours',
  TEACHER_CONFLICT: 'Teacher already has a session',
  STUDENT_CONFLICT: 'Learner already has a session',
};

const titles: Record<BookingMode, string> = {
  trial: 'Book Free Trial',
  regular: 'Book Regular Session',
  recurring: 'Assign Weekly Schedule',
  reschedule: 'Reschedule Session',
};

// learner -> program and teaching language -> eligible teacher -> date and
// time -> summary -> confirm. The database re-checks everything on confirm.
export default function BookingWizard({ mode, studentId, leadId, session, onClose, onDone }: {
  mode: BookingMode;
  studentId?: string | null;
  leadId?: string | null;
  session?: RescheduleTarget;
  onClose: () => void;
  onDone: (result: { classId: string | null; created: boolean }) => void;
}) {
  const { t, language: uiLanguage } = useDashboardLanguage();
  const { programLabel, labelledPrograms } = useCatalogLabels();
  const locale = uiLanguage === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const learnerRef = useMemo(() => ({
    studentId: session ? session.student_id : studentId || null,
    leadId: session ? (session.student_id ? null : session.lead_id) : studentId ? null : leadId || null,
  }), [session, studentId, leadId]);

  const [bookingKey] = useState(newBookingKey);
  const [step, setStep] = useState<Step>(mode === 'reschedule' ? 'slot' : 'learner');
  const [profile, setProfile] = useState<LearnerSchedulingProfile | null>(null);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [programId, setProgramId] = useState(session?.program_id || '');
  const [teachingLanguage, setTeachingLanguage] = useState('');
  const [learnerZone, setLearnerZone] = useState('');
  const [duration, setDuration] = useState(session?.duration_minutes || 30);
  // Booking searches a rolling seven days from today (or from the session being moved).
  const [weekStart, setWeekStart] = useState(() => zonedParts(session && new Date(session.starts_at) > new Date() ? new Date(session.starts_at) : new Date(), ACADEMY_TIMEZONE).date);
  const [eligible, setEligible] = useState<EligibleTeachersResult | null>(null);
  const [teacher, setTeacher] = useState<ChosenTeacher | null>(session?.teacher_id
    ? { id: session.teacher_id, profile_id: null, full_name: session.teacher_name || '', timezone: session.teacher_timezone } : null);
  const [picked, setPicked] = useState<PickedSlot[]>([]);
  const [viewZoneChoice, setViewZoneChoice] = useState<'learner' | 'teacher' | 'academy'>('learner');
  const [scheduleZone, setScheduleZone] = useState('');
  const [weeks, setWeeks] = useState(12);
  const [preview, setPreview] = useState<RecurringPreview | null>(null);
  const [meetingLink, setMeetingLink] = useState('');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<{ classId: string | null; created: boolean; count?: number } | null>(null);
  const [schedulingMode, setSchedulingMode] = useState<SchedulingMode | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [teacherQuery, setTeacherQuery] = useState('');

  useEffect(() => { getSchedulingMode().then(setSchedulingMode).catch(() => setSchedulingMode(null)); }, []);

  useEffect(() => {
    listTeachingLanguages().then(setLanguages).catch(() => setLanguages([]));
    getLearnerSchedulingProfile(learnerRef)
      .then((value) => {
        setProfile(value);
        setProgramId((current) => current || value.program_id || '');
        setTeachingLanguage(session ? '' : value.teaching_language || '');
        setLearnerZone(value.timezone || value.availability[0]?.timezone || '');
        setScheduleZone(value.timezone || value.availability[0]?.timezone || ACADEMY_TIMEZONE);
        if (mode === 'regular' || mode === 'recurring') {
          const usual = value.active_schedule[0]?.duration_minutes;
          if (usual) setDuration(usual);
        }
      })
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [learnerRef, mode, session]);

  const languageName = (code: string | null | undefined) => {
    const found = languages.find((item) => item.code === code);
    return found ? (uiLanguage === 'ar' ? found.name_ar : found.name_en) : code || t('Not set');
  };
  // Display name only: the id is what is saved and matched on.
  const programName = programId
    ? programLabel(programId, profile?.program_id === programId ? profile?.program_name : session?.program_id === programId ? session?.program : null)
    : '';
  const viewZone = viewZoneChoice === 'teacher' && teacher?.timezone ? teacher.timezone
    : viewZoneChoice === 'learner' && learnerZone ? learnerZone : ACADEMY_TIMEZONE;
  const bookingZone = learnerZone || ACADEMY_TIMEZONE;
  const [weekFrom, weekTo] = useMemo(() => weekRange(weekStart, ACADEMY_TIMEZONE), [weekStart]);

  // Eligible teachers for the chosen week.
  useEffect(() => {
    if (step !== 'teacher' || !programId || !teachingLanguage) return;
    setEligible(null);
    findEligibleTeachers({
      programId, language: teachingLanguage, from: weekFrom, to: weekTo, durationMinutes: duration,
      studentId: learnerRef.studentId, leadId: learnerRef.leadId,
    })
      .then(setEligible)
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [step, programId, teachingLanguage, weekFrom, weekTo, duration, learnerRef]);

  // Recurring: the weekly pattern in the schedule's zone and its occurrence check.
  const pattern = useMemo(() => picked.map((slot) => {
    const parts = zonedParts(slot.startsAt, scheduleZone || ACADEMY_TIMEZONE);
    return { dayOfWeek: WEEKDAY_KEYS[parts.weekday], startTime: parts.time, durationMinutes: duration, date: parts.date };
  }).sort((a, b) => a.date.localeCompare(b.date)), [picked, scheduleZone, duration]);
  const fromDate = pattern[0]?.date || '';
  const toDate = fromDate ? addDays(fromDate, weeks * 7 - 1) : '';

  useEffect(() => {
    if (mode !== 'recurring' || step !== 'summary' || !teacher || !learnerRef.studentId || !pattern.length) return;
    setPreview(null);
    previewRecurringSchedule({
      studentId: learnerRef.studentId, teacherId: teacher.id, programId, language: teachingLanguage, timezone: scheduleZone,
      schedules: pattern.map(({ dayOfWeek, startTime, durationMinutes }) => ({ dayOfWeek, startTime, durationMinutes })), fromDate, toDate,
    })
      .then(setPreview)
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [mode, step, teacher, learnerRef, pattern, programId, teachingLanguage, scheduleZone, fromDate, toDate]);

  async function saveCorrections() {
    if (!profile || mode === 'reschedule') return;
    const changed = programId !== (profile.program_id || '') || teachingLanguage !== (profile.teaching_language || '') || learnerZone !== (profile.timezone || '');
    if (!changed) return;
    const next = await updateLearnerBookingDetails(learnerRef, { programId: programId || null, language: teachingLanguage || null, timezone: learnerZone || null });
    setProfile(next);
  }

  async function goTo(next: Step) {
    setError('');
    if (next === 'teacher') {
      if (!programId || !teachingLanguage || !learnerZone) {
        setError(t('Choose the program, the teaching language and the learner\'s time zone to continue.'));
        return;
      }
      try {
        await saveCorrections();
      } catch (saveError) {
        setError(toAcademyError(saveError).message);
        return;
      }
    }
    if (next === 'slot') setPicked([]);
    if (next === 'summary') setAcknowledged(false);
    setStep(next);
  }

  // Going back to the list and choosing the same teacher keeps the chosen time;
  // another teacher (or a different session length) starts again.
  const pickedFor = `${teacher?.id || ''}:${duration}`;
  const [pickedKey, setPickedKey] = useState('');
  function chooseTeacher(next: ChosenTeacher) {
    if (`${next.id}:${duration}` !== pickedKey) setPicked([]);
    setTeacher(next);
    setStep('slot');
  }

  function choose(slot: PickedSlot) {
    setPickedKey(pickedFor);
    if (mode !== 'recurring') {
      setPicked([slot]);
      return;
    }
    setPicked((current) => current.some((item) => item.startsAt === slot.startsAt)
      ? current.filter((item) => item.startsAt !== slot.startsAt)
      : [...current, slot]);
  }

  async function confirm() {
    if (!teacher || !picked.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const at = zonedParts(picked[0].startsAt, bookingZone);
      if (mode === 'trial') {
        const value = await bookTrialSession({
          leadId: learnerRef.leadId as string, teacherId: teacher.id, programId, classDate: at.date, startTime: at.time, timezone: bookingZone,
          durationMinutes: duration, meetingLink: meetingLink.trim(), preparationNotes: notes, bookingKey, teachingLanguage,
        });
        setResult({ classId: value.class_id, created: value.created });
      } else if (mode === 'regular') {
        const value = await bookRegularSession({
          studentId: learnerRef.studentId as string, teacherId: teacher.id, programId, language: teachingLanguage, classDate: at.date, startTime: at.time,
          timezone: bookingZone, durationMinutes: duration, meetingLink: meetingLink.trim() || null, bookingKey,
        });
        setResult({ classId: value.class_id, created: value.created });
      } else if (mode === 'recurring') {
        if (!teacher.profile_id) throw new Error(t('This teacher needs a dashboard account before a weekly schedule can be assigned.'));
        const count = await replaceRecurringSchedule({
          studentId: learnerRef.studentId as string, programId, teacherProfileId: teacher.profile_id, timezone: scheduleZone, language: teachingLanguage,
          schedules: pattern.map(({ dayOfWeek, startTime, durationMinutes }) => ({ dayOfWeek, startTime, durationMinutes, meetingLink: meetingLink.trim() || null })),
          fromDate, toDate,
        });
        setResult({ classId: null, created: true, count });
      } else if (session) {
        const local = zonedParts(picked[0].startsAt, session.timezone);
        await rescheduleSession({
          classId: session.id, classDate: local.date, startTime: local.time, timezone: session.timezone, durationMinutes: duration,
          reason, expectedVersion: session.version,
        });
        setResult({ classId: session.id, created: false });
      }
      setStep('done');
    } catch (bookError) {
      const parsed = toAcademyError(bookError);
      if (parsed.code && retryCodes.includes(parsed.code)) {
        setError(`${parsed.message} ${t('The available times have been refreshed: choose another one.')}`);
        setPicked([]);
        setRefreshKey((key) => key + 1);
        setStep('slot');
      } else if (parsed.code === 'TEACHER_NOT_QUALIFIED') {
        setError(parsed.message);
        setStep('teacher');
      } else {
        setError(parsed.message);
      }
    } finally {
      setBusy(false);
    }
  }

  const steps = mode === 'reschedule' ? (['slot', 'summary'] as Step[]) : stepOrder;
  const selectedStart = picked[0]?.startsAt;
  const timeViews = selectedStart ? perspectives(selectedStart, [
    { key: 'Academy', zone: ACADEMY_TIMEZONE },
    { key: 'Teacher', zone: teacher?.timezone },
    { key: 'Learner', zone: learnerZone || null },
  ], locale) : [];
  const learnerName = profile?.full_name || session?.learner_name || '';
  // Teachers whose setup is complete but who are not set up for this program and
  // language: shown so staff know to choose another teacher, never offered as a match.
  const notQualified = eligible ? (eligible.unqualified || []).filter((item) => Array.isArray(item.setup_missing)
    && item.setup_missing.length === 0 && (item.qualified_for || []).length > 0) : [];
  const manualTeachers = eligible ? [...eligible.teachers.filter((item) => !item.configured), ...(eligible.unqualified || []).filter((item) => !notQualified.includes(item))] : [];
  // Everything the summary must repeat before staff confirm.
  const summaryUnconfirmed: UnconfirmedCode[] = [...new Set([
    ...(teacher?.manual ? gapsAsUnconfirmed(teacher.missing || []) : []),
    ...picked.flatMap((slot) => slot.unconfirmed || []),
  ])];
  const needsAcknowledgement = summaryUnconfirmed.some((code) => !code.startsWith('LEARNER') && code !== 'OUTSIDE_LEARNER_AVAILABILITY') || picked.some((slot) => slot.manual);
  const blockingIssues = preview ? preview.issues.filter((issue) => issue.blocking !== false) : [];
  // Teacher step: the four situations staff need to tell apart, each with its next action.
  const query = teacherQuery.trim().toLocaleLowerCase();
  const matchesQuery = (name: string) => !query || name.toLocaleLowerCase().includes(query);
  const listed = eligible ? eligible.teachers.filter((item) => eligible.mode !== 'prepare' || item.configured) : [];
  const available = listed.filter((item) => item.configured && item.next_slot);
  const noSharedTime = listed.filter((item) => item.configured && !item.next_slot);
  const hoursMissing = listed.filter((item) => !item.configured);
  const shownAvailable = available.filter((item) => matchesQuery(item.full_name));
  const shownNoSharedTime = noSharedTime.filter((item) => matchesQuery(item.full_name));
  const shownHoursMissing = hoursMissing.filter((item) => matchesQuery(item.full_name));
  const listedTeacherCount = listed.length + notQualified.length + (eligible?.mode === 'prepare' ? manualTeachers.length : 0);
  const hasQueryMatch = shownAvailable.length + shownNoSharedTime.length + shownHoursMissing.length
    + notQualified.filter((item) => matchesQuery(item.full_name)).length
    + (eligible?.mode === 'prepare' ? manualTeachers.filter((item) => matchesQuery(item.full_name)).length : 0) > 0;
  // First-strong isolate: the time reads in its own direction inside either language.
  const isolate = (text: string) => `\u2068${text}\u2069`;
  function renderMatch(item: EligibleTeacher, state: 'available' | 'no-time' | 'unconfigured') {
    const chip = state === 'available' ? t('Shared time this week') : state === 'no-time' ? t('No shared time this week') : t('Hours not set up');
    return (
      <li key={item.id}>
        <button type="button" className={`eligible-teacher eligible-teacher--${state}${teacher?.id === item.id ? ' is-selected' : ''}`} disabled={!item.configured}
          aria-pressed={item.configured ? teacher?.id === item.id : undefined}
          onClick={() => chooseTeacher({ ...item, manual: false })}>
          <span className="eligible-teacher__top"><strong><bdi>{item.full_name}</bdi></strong><span className="eligible-teacher__chip">{chip}</span></span>
          <span>{programName || ''} · {languageName(item.language_code)} · <bdi>{item.timezone || t('No time zone')}</bdi></span>
          <span>
            {!item.configured ? t('Availability not configured')
              : item.next_slot ? t('Next available: {{time}}', { time: isolate(`${formatDayHeader(zonedParts(item.next_slot, viewZone).date, locale).short} ${formatTime(item.next_slot, viewZone, locale)} (${viewZone})`) })
                : t('Qualified, but no shared time this week: try another week')}
          </span>
          {item.configured && <span className="eligible-teacher__cta">{state === 'available' ? t('Choose a time') : t('Open this week anyway')}</span>}
        </button>
        {!item.configured && <Link to={`/dashboard/admin/teachers/${item.id}#availability`}>{t('Set up hours')}</Link>}
      </li>
    );
  }
  const unconfirmedIssues = preview ? preview.issues.filter((issue) => issue.blocking === false) : [];

  return (
    <DashboardModal title={titles[mode]} subtitle={learnerName} onClose={onClose} wide>
      <ol className="booking-steps" aria-label={t('Booking steps')}>
        {steps.map((item, index) => (
          <li key={item} className={item === step ? 'is-current' : steps.indexOf(step) > index || step === 'done' ? 'is-done' : ''} aria-current={item === step ? 'step' : undefined}>
            <span>{index + 1}</span> {t(stepLabels[item])}
          </li>
        ))}
      </ol>

      {schedulingMode === 'prepare' && (
        <p className="scheduling-mode-banner" role="note">
          <strong>{t('Preparation mode')}</strong>: {t('teacher hours and program–language qualifications are shown but do not block bookings yet. Double-booking is always refused.')}
        </p>
      )}
      {error && <div className="dashboard-inline-error" role="alert">{error}</div>}

      {step === 'learner' && (
        <div className="booking-step">
          {!profile ? <div className="dashboard-loading" role="status">{t('Loading learner')}</div> : (
            <>
              <dl className="booking-facts">
                <dt>{t('Learner')}</dt><dd>{profile.full_name} <span className="academy-muted">({t(profile.kind === 'lead' ? 'Lead' : 'Enrolled student')})</span></dd>
                <dt>{t('Program')}</dt><dd>{profile.program_name ? programLabel(profile.program_id, profile.program_name) : t('Not set')}</dd>
                <dt>{t('Teaching language')}</dt><dd>{profile.teaching_language ? languageName(profile.teaching_language) : t('Not set')}</dd>
                <dt>{t('Time zone')}</dt><dd>{profile.timezone || t('Not set')}</dd>
                {profile.preferred_time && <><dt>{t('Preferred time from the form')}</dt><dd>{profile.preferred_time}</dd></>}
              </dl>
              <LearnerAvailabilityEditor studentId={learnerRef.studentId} leadId={learnerRef.leadId} compact onSaved={(value) => { setProfile(value); setLearnerZone((zone) => zone || value.timezone || ''); }} />
              <div className="dashboard-form-actions">
                <ActionButton type="button" variant="copper" onClick={() => goTo('program')}>{t('Continue')}</ActionButton>
                <ActionButton type="button" variant="ghost" onClick={onClose}>{t('Cancel')}</ActionButton>
              </div>
            </>
          )}
        </div>
      )}

      {step === 'program' && (
        <div className="booking-step">
          <p className="academy-note">{t('The program is the subject; the teaching language is the language the teacher explains in (for example Arabic taught in English).')}</p>
          <div className="convert-form-grid dashboard-fields">
            <ProgramSelect label={t('Program')} value={programId} onChange={setProgramId} required />
            <label>
              <span>{t('Teaching language')}</span>
              <select value={teachingLanguage} onChange={(event) => setTeachingLanguage(event.target.value)} required>
                <option value="">{t('Choose a language')}</option>
                {languages.map((item) => <option key={item.code} value={item.code}>{uiLanguage === 'ar' ? item.name_ar : item.name_en}</option>)}
              </select>
            </label>
            <label>
              <span>{t('Learner time zone')}</span>
              <select value={learnerZone} onChange={(event) => setLearnerZone(event.target.value)} required>
                <option value="">{t('Choose a time zone')}</option>
                {timezoneOptions([learnerZone, profile?.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </label>
            <label>
              <span>{t('Session length')}</span>
              <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
                {Array.from(new Set([...durations, duration])).sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{t('{{count}} minutes', { count: minutes })}</option>)}
              </select>
            </label>
          </div>
          <p className="academy-muted">{t('Changes here are saved to the learner record when you continue.')}</p>
          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="copper" onClick={() => goTo('teacher')}>{t('Find teachers')}</ActionButton>
            <ActionButton type="button" variant="ghost" onClick={() => goTo('learner')}>{t('Back')}</ActionButton>
          </div>
        </div>
      )}

      {step === 'teacher' && (
        <div className="booking-step booking-step--teachers">
          <div className="slot-picker__toolbar booking-week-nav">
            <ActionButton type="button" variant="ghost" onClick={() => setWeekStart(addDays(weekStart, -7))}>{t('Previous week')}</ActionButton>
            <strong aria-live="polite">{formatDayHeader(weekStart, locale).date} – {formatDayHeader(addDays(weekStart, 6), locale).date}</strong>
            <ActionButton type="button" variant="ghost" onClick={() => setWeekStart(addDays(weekStart, 7))}>{t('Next week')}</ActionButton>
          </div>
          <p className="academy-note">{t('Active teachers qualified for {{program}} taught in {{language}}.', { program: programName || t('this program'), language: languageName(teachingLanguage) })}</p>
          {!eligible ? <div className="dashboard-loading" role="status">{t('Finding qualified teachers')}</div> : (
            <>
              {eligible.qualified_count === 0 && (
                <div className="booking-empty" role="status">
                  <strong>{t('No qualified teacher')}</strong>
                  <p>{t('No active teacher is set up to teach this program in this language. Change the criteria, or add the qualification on a teacher record.')}</p>
                  <ActionButton type="button" variant="secondary" onClick={() => goTo('program')}>{t('Change program or language')}</ActionButton>
                  <Link className="dashboard-action dashboard-action--ghost" to="/dashboard/admin/teachers">{t('Open teachers')}</Link>
                </div>
              )}
              {eligible.qualified_count > 0 && eligible.configured_count === 0 && (
                <div className="booking-empty" role="status">
                  <strong>{t('Teacher hours not configured')}</strong>
                  <p>{t('Qualified teachers exist, but none has teaching hours set up yet. Set up their hours on the teacher record.')}</p>
                </div>
              )}
              {eligible.configured_count > 0 && eligible.with_slot_count === 0 && (
                <div className="booking-empty" role="status">
                  <strong>{t('No shared time this week')}</strong>
                  <p>{t('Qualified teachers exist, but no shared time is available this week.')}</p>
                  <ActionButton type="button" variant="secondary" onClick={() => setWeekStart(addDays(weekStart, 7))}>{t('Try next week')}</ActionButton>
                  <ActionButton type="button" variant="ghost" onClick={() => goTo('program')}>{t('Change criteria')}</ActionButton>
                </div>
              )}
              {listedTeacherCount > SEARCH_FROM && (
                <label className="teacher-search">
                  <span>{t('Find a teacher')}</span>
                  <input type="search" value={teacherQuery} onChange={(event) => setTeacherQuery(event.target.value)} placeholder={t('Type part of a name')} />
                </label>
              )}
              <p className="eligible-teachers__summary" role="status">
                {[
                  t('{{count}} with a shared time this week', { count: available.length }),
                  noSharedTime.length ? t('{{count}} qualified without a shared time', { count: noSharedTime.length }) : '',
                  hoursMissing.length ? t('{{count}} without teaching hours', { count: hoursMissing.length }) : '',
                  eligible.mode === 'prepare' && manualTeachers.length ? t('{{count}} manual choice', { count: manualTeachers.length }) : '',
                  notQualified.length ? t('{{count}} not qualified', { count: notQualified.length }) : '',
                ].filter(Boolean).join(' · ')}
              </p>
              {teacherQuery && !hasQueryMatch && <p className="academy-muted">{t('No teacher name contains “{{query}}”.', { query: teacherQuery })}</p>}
              {eligible.mode === 'prepare' && <h4 className="eligible-teachers__heading">{t('Confirmed matches')}</h4>}
              {eligible.mode === 'prepare' && !eligible.teachers.some((item) => item.configured) && (
                <p className="academy-muted">{t('No teacher has complete records for this program and language yet. Use a manual choice below.')}</p>
              )}
              {eligible.mode !== 'prepare' && available.length > 0 && <h4 className="eligible-teachers__heading">{t('Available this week')}</h4>}
              {shownAvailable.length > 0 && (
                <ul className="eligible-teachers eligible-teachers--available">
                  {shownAvailable.map((item) => renderMatch(item, 'available'))}
                </ul>
              )}
              {shownNoSharedTime.length > 0 && (
                <>
                  <h4 className="eligible-teachers__heading">{t('Qualified, but no shared time this week')}</h4>
                  <p className="academy-muted">{t('Their hours do not overlap the learner\'s availability in this week. Try another week, or open a teacher to see the week anyway.')}</p>
                  <ul className="eligible-teachers eligible-teachers--no-time">
                    {shownNoSharedTime.map((item) => renderMatch(item, 'no-time'))}
                  </ul>
                </>
              )}
              {shownHoursMissing.length > 0 && (
                <>
                  <h4 className="eligible-teachers__heading">{t('Qualified, teaching hours not set up')}</h4>
                  <ul className="eligible-teachers eligible-teachers--unconfigured">
                    {shownHoursMissing.map((item) => renderMatch(item, 'unconfigured'))}
                  </ul>
                </>
              )}
              {notQualified.length > 0 && (
                <section className="eligible-teachers--other" aria-label={t('Not qualified for this request')}>
                  <h4 className="eligible-teachers__heading">{t('Not qualified for {{program}} in {{language}}', { program: programName || t('this program'), language: languageName(teachingLanguage) })}</h4>
                  <p className="academy-muted">{t('Their records are complete, but they are not set up to teach this program in this language. Choose another teacher, or add the qualification on the teacher profile if it is confirmed.')}</p>
                  <details open={notQualified.length <= 5}>
                  <summary>{notQualified.length === 1 ? t('1 teacher') : t('{{count}} teachers', { count: notQualified.length })}</summary>
                  <ul className="eligible-teachers">
                    {notQualified.filter((item) => matchesQuery(item.full_name)).map((item) => (
                      <li key={item.id} className="eligible-teacher eligible-teacher--other">
                        <strong><bdi>{item.full_name}</bdi></strong>
                        <span className="eligible-teacher__chip">{t('Not qualified')}</span>
                        <span>{t('Qualified for')}: <bdi>{qualificationSummary(item.qualified_for || [], labelledPrograms, languages, uiLanguage).join(programSeparator(uiLanguage))}</bdi></span>
                        <Link to={`/dashboard/admin/teachers/${item.id}#availability`}>{t('Open teacher profile')}</Link>
                      </li>
                    ))}
                  </ul>
                  </details>
                </section>
              )}
              {eligible.mode === 'prepare' && manualTeachers.length > 0 && (
                <section className="eligible-teachers--manual" aria-label={t('Manual choice: teacher setup incomplete')}>
                  <h4 className="eligible-teachers__heading">{t('Manual choice: teacher setup incomplete')}</h4>
                  <p className="academy-muted">{t('These teachers can be booked while the academy is preparing, but their records do not confirm the items listed. You choose the time; the summary repeats what is unconfirmed.')}</p>
                  <ul className="eligible-teachers">
                    {manualTeachers.filter((item) => matchesQuery(item.full_name)).map((item) => (
                      <li key={item.id}>
                        <button type="button" className={`eligible-teacher eligible-teacher--manual${teacher?.id === item.id ? ' is-selected' : ''}`}
                          aria-pressed={teacher?.id === item.id}
                          onClick={() => chooseTeacher({ ...item, manual: true })}>
                          <span className="eligible-teacher__top"><strong><bdi>{item.full_name}</bdi></strong><span className="eligible-teacher__chip">{t('Manual choice')}</span></span>
                          <span><bdi>{item.timezone || t('No time zone')}</bdi></span>
                          <span className="eligible-teacher__unconfirmed">{t('Unconfirmed')}: {item.missing.map((gap) => t(setupGapLabels[gap])).join(' · ')}</span>
                          <span className="eligible-teacher__cta">{t('Choose a time yourself')}</span>
                        </button>
                        <Link to={`/dashboard/admin/teachers/${item.id}#availability`}>{t('Complete setup')}</Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="ghost" onClick={() => goTo('program')}>{t('Back')}</ActionButton>
          </div>
        </div>
      )}

      {step === 'slot' && teacher && (
        <div className="booking-step">
          <div className="booking-slot-header dashboard-fields">
            <p className="booking-slot-header__teacher">
              <span className="academy-muted">{t('Teacher')}</span>{' '}
              <strong><bdi>{teacher.full_name}</bdi></strong>{teacher.manual ? <span className="eligible-teacher__chip">{t('Manual choice')}</span> : null} · {t('{{count}} minutes', { count: duration })}{mode === 'reschedule' ? ` · ${t('Current time')}: ${formatTime(session!.starts_at, viewZone, locale)} ${formatDayHeader(zonedParts(session!.starts_at, viewZone).date, locale).short}` : ''}</p>
            <label>
              <span>{t('Show times in')}</span>
              <select value={viewZoneChoice} onChange={(event) => setViewZoneChoice(event.target.value as typeof viewZoneChoice)}>
                {learnerZone && <option value="learner">{t('Learner time')} ({learnerZone})</option>}
                {teacher.timezone && <option value="teacher">{t('Teacher time')} ({teacher.timezone})</option>}
                <option value="academy">{t('Academy time')} ({ACADEMY_TIMEZONE})</option>
              </select>
            </label>
            {mode === 'reschedule' && (
              <label>
                <span>{t('Session length')}</span>
                <select value={duration} onChange={(event) => { setDuration(Number(event.target.value)); setPicked([]); }}>
                  {Array.from(new Set([...durations, duration])).sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{t('{{count}} minutes', { count: minutes })}</option>)}
                </select>
              </label>
            )}
            {mode !== 'reschedule' && (
              <ActionButton type="button" variant="ghost" className="booking-slot-header__change" onClick={() => goTo('teacher')}>{t('Change teacher')}</ActionButton>
            )}
          </div>
          <SlotPicker
            teacherId={teacher.id}
            studentId={learnerRef.studentId}
            leadId={learnerRef.leadId}
            durationMinutes={duration}
            excludeClassId={session?.id || null}
            weekStart={weekStart}
            onWeekChange={setWeekStart}
            zone={viewZone}
            selected={picked}
            onSelect={choose}
            multiple={mode === 'recurring'}
            refreshKey={refreshKey}
            onTeacherSetup={() => window.open(`/dashboard/admin/teachers/${teacher.id}#availability`, '_blank')}
            programId={mode === 'reschedule' ? session?.program_id || null : programId}
            language={mode === 'reschedule' ? null : teachingLanguage}
            teacherGaps={teacher.manual ? (teacher.missing || []).filter((gap) => gap === 'qualification') : []}
          />
          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="copper" disabled={!picked.length} onClick={() => goTo('summary')}>{t('Review booking')}</ActionButton>
            {mode !== 'reschedule' && <ActionButton type="button" variant="ghost" onClick={() => goTo('teacher')}>{t('Back')}</ActionButton>}
            {mode === 'reschedule' && <ActionButton type="button" variant="ghost" onClick={onClose}>{t('Cancel')}</ActionButton>}
          </div>
        </div>
      )}

      {step === 'summary' && teacher && selectedStart && (
        <div className="booking-step">
          <dl className="booking-facts">
            <dt>{t('Learner')}</dt><dd>{learnerName}</dd>
            <dt>{t('Teacher')}</dt><dd>{teacher.full_name}</dd>
            <dt>{t('Program')}</dt><dd>{programName || (session?.program ? programLabel(session.program_id, session.program) : t('Not set'))}</dd>
            <dt>{t('Teaching language')}</dt><dd>{mode === 'reschedule' ? t('Unchanged') : languageName(teachingLanguage)}</dd>
            <dt>{t('Appointment type')}</dt><dd>{t(mode === 'trial' || session?.session_type === 'trial' ? 'Free trial' : mode === 'recurring' ? 'Weekly recurring sessions' : 'Regular session')}</dd>
            <dt>{t('Duration')}</dt><dd>{t('{{count}} minutes', { count: duration })}</dd>
            {mode !== 'recurring' && <><dt>{t('Date and time')}</dt><dd>
              <ul className="booking-times">
                {timeViews.map((view) => (
                  <li key={view.key}>
                    <strong>{t(`${view.key} time`)}</strong>: {view.dateLabel}, {view.time} ({view.zone}, {view.offset})
                    {view.differentDay && <span className="academy-warning-inline"> · {t('different calendar day')}</span>}
                  </li>
                ))}
              </ul>
            </dd></>}
            {mode === 'recurring' && (
              <>
                <dt>{t('Weekly times')}</dt>
                <dd>{pattern.map((row) => `${t(row.dayOfWeek)} ${row.startTime}`).join(', ')} ({scheduleZone})</dd>
                <dt>{t('Starts')}</dt><dd>{fromDate}</dd>
                <dt>{t('Scope')}</dt>
                <dd>
                  <select value={weeks} onChange={(event) => setWeeks(Number(event.target.value))} aria-label={t('Scope')}>
                    {recurringWeeks.map((count) => <option key={count} value={count}>{t('{{count}} weeks, until {{date}}', { count, date: addDays(fromDate, count * 7 - 1) })}</option>)}
                  </select>
                  <p className="academy-muted">{t('Replaces the learner\'s current weekly schedule: its future classes are cancelled with their reminders, as before.')}</p>
                </dd>
                <dt>{t('Schedule time zone')}</dt>
                <dd>
                  <select value={scheduleZone} onChange={(event) => setScheduleZone(event.target.value)} aria-label={t('Schedule time zone')}>
                    {timezoneOptions([scheduleZone, learnerZone, teacher.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                  </select>
                  <p className="academy-muted">{t('The wall-clock time stays the same in this zone across daylight-saving changes.')}</p>
                </dd>
              </>
            )}
          </dl>

          {mode === 'recurring' && (
            !preview ? <div className="dashboard-loading" role="status">{t('Checking every date')}</div> : blockingIssues.length ? (
              <div className="dashboard-inline-error" role="alert">
                <strong>{t('{{count}} of {{total}} dates cannot be booked. Nothing will be saved until every date fits.', { count: blockingIssues.length, total: preview.occurrences })}</strong>
                <ul>
                  {blockingIssues.slice(0, 10).map((issue) => (
                    <li key={issue.starts_at}>{issue.class_date} {formatTime(issue.starts_at, scheduleZone, locale)} ({scheduleZone}): {t(issueLabels[issue.problem] || issue.problem)}</li>
                  ))}
                </ul>
              </div>
            ) : unconfirmedIssues.length ? (
              <div className="unconfirmed-panel" role="status">
                <strong>{t('{{count}} of {{total}} dates are not confirmed by the teacher\'s records (allowed in preparation mode). No date clashes with another booking.', { count: unconfirmedIssues.length, total: preview.occurrences })}</strong>
                <ul>
                  {unconfirmedIssues.slice(0, 5).map((issue) => (
                    <li key={issue.starts_at}>{issue.class_date} {formatTime(issue.starts_at, scheduleZone, locale)} ({scheduleZone}): {t(issueLabels[issue.problem] || issue.problem)}</li>
                  ))}
                </ul>
              </div>
            ) : <p className="academy-note" role="status">{t('All {{count}} dates fit the teacher\'s hours and both calendars.', { count: preview.occurrences })}</p>
          )}

          {summaryUnconfirmed.length > 0 && (
            <div className="unconfirmed-panel" role="note">
              <strong>{t('Booking with unconfirmed details')}</strong>
              <ul>{summaryUnconfirmed.map((code) => <li key={code}>{t(unconfirmedLabels[code])}</li>)}</ul>
              {picked.some((slot) => slot.manual) && <p>{t('The time was chosen manually; it was checked only against existing bookings.')}</p>}
              {needsAcknowledgement && (
                <label className="unconfirmed-panel__ack">
                  <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                  <span>{t('I have confirmed this time with the teacher.')}</span>
                </label>
              )}
            </div>
          )}

          {!summaryUnconfirmed.length && picked.some((slot) => !slot.learnerConfirmed) && <p className="academy-warning-inline">{t('Learner availability unconfirmed')}</p>}

          <div className="convert-form-grid dashboard-fields">
            {mode !== 'reschedule' && (
              <label className="convert-form-grid__wide">
                <span>{t('Meeting link')}</span>
                <input type="url" value={meetingLink} onChange={(event) => setMeetingLink(event.target.value)} placeholder="https://zoom.us/j/..." />
              </label>
            )}
            {mode === 'trial' && (
              <label className="convert-form-grid__wide">
                <span>{t('Preparation notes for the teacher')}</span>
                <textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
              </label>
            )}
            {mode === 'reschedule' && (
              <label className="convert-form-grid__wide">
                <span>{t('Reason')}</span>
                <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required />
              </label>
            )}
          </div>

          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="copper" onClick={confirm}
              disabled={busy || (mode === 'reschedule' && !reason.trim()) || (mode === 'recurring' && (!preview || blockingIssues.length > 0)) || (needsAcknowledgement && !acknowledged)}>
              {t(busy ? 'Saving...' : 'Confirm booking')}
            </ActionButton>
            <ActionButton type="button" variant="ghost" onClick={() => setStep('slot')}>{t('Back')}</ActionButton>
          </div>
        </div>
      )}

      {step === 'done' && result && (
        <div className="booking-step" role="status">
          <p className="academy-success">
            {mode === 'recurring' ? t('Weekly schedule saved. {{count}} classes were generated.', { count: result.count || 0 })
              : mode === 'reschedule' ? t('Session moved. The old time is free again.')
                : result.created ? t('Booking confirmed.') : t('This booking already exists. Nothing was duplicated.')}
          </p>
          <div className="dashboard-form-actions">
            {result.classId && <Link className="dashboard-action dashboard-action--copper" to={`/dashboard/admin/sessions/${result.classId}`}>{t('Open session details')}</Link>}
            <Link className="dashboard-action dashboard-action--secondary"
              to={`/dashboard/admin/timetable?${learnerRef.studentId ? `student=${learnerRef.studentId}` : `lead=${learnerRef.leadId}`}&week=${weekStartInZone(new Date(selectedStart || Date.now()), ACADEMY_TIMEZONE)}`}>
              {t('View on timetable')}
            </Link>
            <ActionButton type="button" variant="ghost" onClick={() => onDone({ classId: result.classId, created: result.created })}>{t('Close')}</ActionButton>
          </div>
        </div>
      )}
    </DashboardModal>
  );
}

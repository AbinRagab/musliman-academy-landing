import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardPageHeader from '../components/DashboardPageHeader';
import ProgramSelect from '../components/ProgramSelect';
import SectionCard from '../components/SectionCard';
import SelectedValueHint from '../components/SelectedValueHint';
import WeekTimetable, { statusLabels } from '../components/timetable/WeekTimetable';
import SchedulingModePanel from '../components/scheduling/SchedulingModePanel';
import { useAuth } from '../auth/AuthProvider';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import {
  ACADEMY_TIMEZONE,
  addDays,
  formatDayHeader,
  offsetLabel,
  weekRange,
  weekStartInZone,
} from '../services/schedulingTime';
import { browserTimezone } from '../services/sessionTime';
import {
  listScheduleAttention,
  listTimetable,
  type ScheduleAttention,
  type TimetableAppointment,
} from '../services/timetableService';

export type TimetableScope = 'staff' | 'teacher' | 'student';

type ZoneChoice = 'academy' | 'teacher' | 'learner' | 'browser';

export default function TimetablePage({ scope = 'staff' }: { scope?: TimetableScope }) {
  const { t, language } = useDashboardLanguage();
  const { role } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';

  const teacherId = params.get('teacher') || '';
  const studentId = params.get('student') || '';
  const leadId = params.get('lead') || '';
  const programId = params.get('program') || '';
  const sessionType = (params.get('type') || '') as '' | 'trial' | 'regular';
  const status = params.get('status') || '';
  const zoneChoice = (params.get('zone') || 'academy') as ZoneChoice;

  const [appointments, setAppointments] = useState<TimetableAppointment[]>([]);
  const [options, setOptions] = useState<TimetableAppointment[]>([]);
  const [attention, setAttention] = useState<ScheduleAttention[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // The zone the grid is drawn in; the label always names it.
  const teacherZone = appointments.find((item) => item.teacher_id === teacherId)?.teacher_timezone || null;
  const learnerZone = appointments.find((item) => (studentId && item.student_id === studentId) || (leadId && item.lead_id === leadId))?.learner_timezone || null;
  const zone = zoneChoice === 'teacher' && teacherZone ? teacherZone
    : zoneChoice === 'learner' && learnerZone ? learnerZone
      : zoneChoice === 'browser' ? browserTimezone()
        : ACADEMY_TIMEZONE;

  const weekStart = params.get('week') || weekStartInZone(new Date(), zone);
  const [from, to] = useMemo(() => weekRange(weekStart, zone), [weekStart, zone]);

  const update = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([key, value]) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });
    setParams(next, { replace: true });
  }, [params, setParams]);

  const load = useCallback(() => {
    setLoading(true);
    const filters = {
      teacherId: teacherId || null, studentId: studentId || null, leadId: studentId ? null : leadId || null,
      programId: programId || null, sessionType: sessionType || null, status: status || null,
    };
    Promise.all([
      listTimetable(from, to, filters),
      scope === 'staff' ? listTimetable(from, to) : Promise.resolve([] as TimetableAppointment[]),
    ])
      .then(([rows, all]) => {
        setAppointments(rows);
        setOptions(scope === 'staff' ? all : rows);
        setError('');
      })
      .catch((loadError) => setError(loadError instanceof Error ? loadError.message : String(loadError)))
      .finally(() => setLoading(false));
  }, [from, to, teacherId, studentId, leadId, programId, sessionType, status, scope]);

  useEffect(load, [load]);
  useEffect(() => {
    if (scope === 'staff' && role && ['super_admin', 'admin', 'academic_manager'].includes(role)) {
      listScheduleAttention().then(setAttention).catch(() => setAttention([]));
    }
  }, [scope, role]);

  const teacherOptions = useMemo(() => {
    const map = new Map<string, string>();
    options.forEach((item) => item.teacher_id && map.set(item.teacher_id, item.teacher_name || t('No teacher')));
    if (teacherId && !map.has(teacherId)) map.set(teacherId, appointments.find((item) => item.teacher_id === teacherId)?.teacher_name || t('Selected teacher'));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [options, appointments, teacherId, t]);

  const learnerSelect = useRef<HTMLSelectElement>(null);
  const learnerOptions = useMemo(() => {
    const map = new Map<string, string>();
    options.forEach((item) => {
      if (item.student_id) map.set(`student:${item.student_id}`, item.learner_name || '');
      else if (item.lead_id) map.set(`lead:${item.lead_id}`, `${item.learner_name || ''} (${t('trial lead')})`);
    });
    const selected = studentId ? `student:${studentId}` : leadId ? `lead:${leadId}` : '';
    if (selected && !map.has(selected)) {
      const match = appointments.find((item) => item.student_id === studentId || (leadId && item.lead_id === leadId));
      map.set(selected, match?.learner_name || t('Selected learner'));
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [options, appointments, studentId, leadId, t]);
  // The selected learner's label, shown in full under the field when the select clips its beginning.
  const selectedLearnerName = learnerOptions.find(([key]) => key === (studentId ? `student:${studentId}` : leadId ? `lead:${leadId}` : ''))?.[1] || '';

  function open(item: TimetableAppointment) {
    if (scope === 'teacher') return navigate('/dashboard/teacher/sessions');
    if (scope === 'student') return navigate('/dashboard/student/classes');
    if (item.class_id) return navigate(`/dashboard/admin/sessions/${item.class_id}`);
    return navigate('/dashboard/admin/free-trials');
  }

  const lastDay = addDays(weekStart, 6);
  const rangeLabel = `${formatDayHeader(weekStart, locale).date} – ${formatDayHeader(lastDay, locale).date} ${lastDay.slice(0, 4)}`;
  const counts = {
    trials: appointments.filter((item) => item.session_type === 'trial').length,
    regular: appointments.filter((item) => item.session_type === 'regular').length,
  };
  const title = scope === 'staff' ? 'Academy Timetable' : 'My Timetable';

  return (
    <div className="dashboard-page academy-page timetable-page">
      <DashboardPageHeader
        eyebrow="TIMETABLE"
        title={title}
        subtitle="Every free trial and regular session for the week, from the same records the booking screens use."
        action={scope === 'staff' ? <Link className="dashboard-action dashboard-action--secondary" to="/dashboard/admin/leads">{t('Book from the CRM')}</Link> : undefined}
      />

      {scope === 'staff' && <SchedulingModePanel />}

      <SectionCard>
        <div className="timetable-toolbar dashboard-fields">
          <div className="timetable-toolbar__nav" role="group" aria-label={t('Week navigation')}>
            <ActionButton variant="ghost" onClick={() => update({ week: addDays(weekStart, -7) })}>{t('Previous week')}</ActionButton>
            <ActionButton variant="secondary" onClick={() => update({ week: null })}>{t('Today')}</ActionButton>
            <ActionButton variant="ghost" onClick={() => update({ week: addDays(weekStart, 7) })}>{t('Next week')}</ActionButton>
            <strong className="timetable-toolbar__range" aria-live="polite">{rangeLabel}</strong>
          </div>
          <label className="timetable-toolbar__zone">
            <span>{t('Show times in')}</span>
            <select value={zoneChoice} onChange={(event) => update({ zone: event.target.value === 'academy' ? null : event.target.value })}>
              <option value="academy">{t('Academy time')} ({ACADEMY_TIMEZONE})</option>
              {teacherZone && <option value="teacher">{t('Teacher time')} ({teacherZone})</option>}
              {learnerZone && <option value="learner">{t('Learner time')} ({learnerZone})</option>}
              <option value="browser">{t('My device time')} ({browserTimezone()})</option>
            </select>
          </label>
        </div>
        <p className="timetable-zone-label">
          <bdi>{t('Times shown in {{zone}} ({{offset}}).', { zone, offset: offsetLabel(from, zone) })}</bdi>
          <span aria-hidden="true"> | </span>
          <bdi>{t('{{trials}} free trials · {{regular}} regular sessions', counts)}</bdi>
        </p>

        <div className="timetable-filters dashboard-fields">
          {scope === 'staff' && (
            <label className="timetable-filters__teacher">
              <span>{t('Teacher')}</span>
              <select value={teacherId} onChange={(event) => update({ teacher: event.target.value || null })}>
                <option value="">{t('All teachers')}</option>
                {teacherOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          {scope === 'staff' && (
            <label className="timetable-filters__learner">
              <span>{t('Learner or trial lead')}</span>
              <select
                ref={learnerSelect}
                aria-describedby={selectedLearnerName ? 'timetable-selected-learner' : undefined}
                value={studentId ? `student:${studentId}` : leadId ? `lead:${leadId}` : ''}
                onChange={(event) => {
                  const [kind, id] = event.target.value.split(':');
                  update({ student: kind === 'student' ? id : null, lead: kind === 'lead' ? id : null });
                }}
              >
                <option value="">{t('All learners')}</option>
                {learnerOptions.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
              <SelectedValueHint selectRef={learnerSelect} text={selectedLearnerName} id="timetable-selected-learner" />
            </label>
          )}
          <ProgramSelect label={t('Program')} value={programId} onChange={(value) => update({ program: value && value !== 'all' ? value : null })} includeAllOption allLabel="All programs" />
          <label>
            <span>{t('Appointment type')}</span>
            <select value={sessionType} onChange={(event) => update({ type: event.target.value || null })}>
              <option value="">{t('All types')}</option>
              <option value="trial">{t('Free trial')}</option>
              <option value="regular">{t('Regular session')}</option>
            </select>
          </label>
          <label className="timetable-filters__status">
            <span>{t('Status')}</span>
            <select value={status} onChange={(event) => update({ status: event.target.value || null })}>
              <option value="">{t('All statuses')}</option>
              <option value="active">{t('Upcoming or live')}</option>
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
          </label>
          {(teacherId || studentId || leadId || programId || sessionType || status) && (
            <div className="timetable-filters__actions">
              <ActionButton variant="ghost" onClick={() => update({ teacher: null, student: null, lead: null, program: null, type: null, status: null })}>{t('Clear filters')}</ActionButton>
            </div>
          )}
        </div>

        <div className="timetable-legend" aria-hidden="true">
          <span className="timetable-legend__item timetable-legend__item--trial">{t('Trial')}</span>
          <span className="timetable-legend__item timetable-legend__item--regular">{t('Regular')}</span>
          <span className="timetable-legend__item timetable-legend__item--inactive">{t('Cancelled or ended')}</span>
        </div>

        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        {loading && !appointments.length ? (
          <div className="dashboard-loading" role="status">{t('Loading timetable')}</div>
        ) : (
          <WeekTimetable appointments={appointments} weekStart={weekStart} zone={zone} onOpen={open} />
        )}
        {!loading && !error && !appointments.length && <p className="academy-note">{t('No appointments this week for these filters.')}</p>}
      </SectionCard>

      {attention.length > 0 && (
        <SectionCard title="Weekly classes that could not be generated" subtitle="These dates of a recurring schedule were already taken when the rolling schedule was extended. Nothing was double-booked: choose another time for each.">
          <ul className="academy-history">
            {attention.map((item) => (
              <li key={`${item.schedule_id}:${item.class_date}`}>
                <strong>{item.student_name || t('Learner')}</strong> · {item.class_date} {item.start_time} ({item.timezone}) · {t(item.reason === 'TEACHER_CONFLICT' ? 'Teacher already booked' : 'Learner already booked')}
                {' '}<Link to={`/dashboard/admin/timetable?student=${item.student_id}&week=${weekStartInZone(new Date(`${item.class_date}T12:00:00Z`), ACADEMY_TIMEZONE)}`}>{t('View timetable')}</Link>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}

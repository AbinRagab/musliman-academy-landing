import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import SectionCard from '../SectionCard';
import WeeklyWindowsEditor from './WeeklyWindowsEditor';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { usePrograms } from '../../../shared/services/programsService';
import { timezoneOptions } from '../../services/sessionTime';
import { WEEKDAY_KEYS, formatTime, zonedParts } from '../../services/schedulingTime';
import {
  addTeacherAvailabilityException,
  deleteTeacherAvailabilityException,
  getTeacherSchedulingProfile,
  listTeachingLanguages,
  saveTeacherQualifications,
  saveTeacherWeeklyAvailability,
  type AttentionItem,
  type Qualification,
  type TeacherSchedulingProfile,
  type TeachingLanguage,
  type WeeklyWindow,
} from '../../services/timetableService';

const problemLabels: Record<string, string> = {
  TEACHER_TIME_OFF: 'Falls on time off',
  OUTSIDE_TEACHER_HOURS: 'Outside the new weekly hours',
  AVAILABILITY_NOT_CONFIGURED: 'Hours not configured',
};

export default function TeacherAvailabilityPanel({ teacherId }: { teacherId: string }) {
  const { t, language } = useDashboardLanguage();
  const { programs } = usePrograms();
  const [profile, setProfile] = useState<TeacherSchedulingProfile | null>(null);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [zone, setZone] = useState('');
  const [windows, setWindows] = useState<WeeklyWindow[]>([]);
  const [qualifications, setQualifications] = useState<Qualification[]>([]);
  const [exception, setException] = useState({ date: '', kind: 'day_off', start: '', end: '', note: '' });
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [saving, setSaving] = useState('');

  const load = useCallback(() => {
    getTeacherSchedulingProfile(teacherId)
      .then((value) => {
        setProfile(value);
        setZone(value.timezone || '');
        setWindows(value.weekly.map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time })));
        setQualifications(value.qualifications);
        setAttention(value.attention);
      })
      .catch((error) => setMessage({ type: 'error', text: error.message }));
  }, [teacherId]);

  useEffect(load, [load]);
  useEffect(() => { listTeachingLanguages().then(setLanguages).catch(() => setLanguages([])); }, []);

  async function run(label: string, action: () => Promise<unknown>, success: string) {
    setSaving(label);
    setMessage(null);
    try {
      await action();
      setMessage({ type: 'success', text: t(success) });
      load();
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving('');
    }
  }

  function toggleQualification(programId: string, code: string) {
    setQualifications((current) => current.some((item) => item.program_id === programId && item.language_code === code)
      ? current.filter((item) => !(item.program_id === programId && item.language_code === code))
      : [...current, { program_id: programId, language_code: code }]);
  }

  function addException(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const kind = exception.kind === 'extra' ? 'extra' : 'time_off';
    const timed = exception.kind !== 'day_off';
    void run('exception', async () => {
      const value = await addTeacherAvailabilityException(teacherId, {
        date: exception.date, kind, startTime: timed ? exception.start : null, endTime: timed ? (exception.end === '23:59' ? '24:00' : exception.end) : null, note: exception.note,
      });
      setException({ date: '', kind: 'day_off', start: '', end: '', note: '' });
      if (value.attention.length) setAttention(value.attention);
    }, 'Date change saved. The weekly pattern is unchanged.');
  }

  if (!profile) return message ? <div className="dashboard-inline-error">{message.text}</div> : <p className="academy-note">{t('Loading availability')}</p>;
  const canManage = profile.can_manage;
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';

  return (
    <div id="availability" className="teacher-availability">
      <SectionCard
        title="Teaching hours"
        subtitle="The normal weekly pattern, in the teacher's own time zone. New bookings are offered only inside these hours or an extra window."
        action={<Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/timetable?teacher=${teacherId}`}>{t('View timetable')}</Link>}
      >
        {!profile.configured && <p className="academy-warning" role="status">{t('Availability not configured')}: {t('this teacher cannot be booked until weekly hours are saved.')}</p>}
        {profile.legacy.availability && <p className="academy-muted">{t('Previous free-text note')}: {profile.legacy.availability}</p>}
        <label className="teacher-availability__zone">
          <span>{t('Teacher time zone')}</span>
          <select value={zone} onChange={(event) => setZone(event.target.value)} disabled={!canManage} required>
            <option value="">{t('Choose a time zone')}</option>
            {timezoneOptions([zone]).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <WeeklyWindowsEditor windows={windows} onChange={setWindows} disabled={!canManage} idPrefix={`teacher-${teacherId}`} />
        {canManage && (
          <ActionButton type="button" variant="copper" disabled={saving === 'weekly' || !zone}
            onClick={() => run('weekly', async () => {
              const value = await saveTeacherWeeklyAvailability(teacherId, zone, windows);
              setAttention(value.attention);
            }, 'Weekly hours saved. Existing bookings were kept.')}>
            {t(saving === 'weekly' ? 'Saving...' : 'Save weekly hours')}
          </ActionButton>
        )}
      </SectionCard>

      <SectionCard title="Date changes" subtitle="One date only: time off, a shortened day or an extra window. The weekly pattern is not changed.">
        <ul className="academy-history">
          {profile.exceptions.length === 0 && <li className="academy-muted">{t('No date changes.')}</li>}
          {profile.exceptions.map((item) => (
            <li key={item.id}>
              <strong>{item.date}</strong> ({t(WEEKDAY_KEYS[zonedParts(`${item.date}T12:00:00Z`, 'UTC').weekday])}) · {item.kind === 'extra'
                ? t('Extra window {{from}}–{{to}}', { from: item.start_time || '', to: item.end_time || '' })
                : item.start_time ? t('Unavailable {{from}}–{{to}}', { from: item.start_time, to: item.end_time || '' }) : t('Whole day off')}
              {item.note ? ` · ${item.note}` : ''}
              {canManage && <> <ActionButton type="button" variant="ghost" onClick={() => run('delete', () => deleteTeacherAvailabilityException(item.id), 'Date change removed.')}>{t('Remove')}</ActionButton></>}
            </li>
          ))}
        </ul>
        {canManage && (
          <form className="dashboard-form teacher-availability__exception" onSubmit={addException}>
            <div className="convert-form-grid">
              <label><span>{t('Date (teacher\'s calendar)')}</span><input type="date" value={exception.date} onChange={(event) => setException({ ...exception, date: event.target.value })} required /></label>
              <label>
                <span>{t('Change')}</span>
                <select value={exception.kind} onChange={(event) => setException({ ...exception, kind: event.target.value })}>
                  <option value="day_off">{t('Whole day off')}</option>
                  <option value="part_off">{t('Shortened day: unavailable for part of the day')}</option>
                  <option value="extra">{t('Extra available window')}</option>
                </select>
              </label>
              {exception.kind !== 'day_off' && (
                <>
                  <label><span>{t(exception.kind === 'extra' ? 'Available from' : 'Unavailable from')}</span><input type="time" step={900} value={exception.start} onChange={(event) => setException({ ...exception, start: event.target.value })} required /></label>
                  <label><span>{t('Until')}</span><input type="time" step={900} value={exception.end} onChange={(event) => setException({ ...exception, end: event.target.value })} required /></label>
                </>
              )}
              <label className="convert-form-grid__wide"><span>{t('Note')}</span><input value={exception.note} onChange={(event) => setException({ ...exception, note: event.target.value })} /></label>
            </div>
            <ActionButton type="submit" variant="secondary" disabled={saving === 'exception' || !profile.timezone}>{t('Add for this date only')}</ActionButton>
          </form>
        )}
      </SectionCard>

      {attention.length > 0 && (
        <SectionCard title="Bookings that need attention" subtitle="These existing bookings no longer fit the teacher's availability. They were not changed or cancelled: reschedule each one with the usual workflow.">
          <ul className="academy-history">
            {attention.map((item) => (
              <li key={item.appointment_id}>
                <strong>{item.learner_name || t('Learner')}</strong> · {zonedParts(item.starts_at, profile.timezone || item.timezone).date} {formatTime(item.starts_at, profile.timezone || item.timezone, locale)} ({profile.timezone || item.timezone})
                {' '}· {t(item.session_type === 'trial' ? 'Free trial' : 'Regular session')} · {t(problemLabels[item.problem] || item.problem)}
                {' '}{item.class_id ? <Link to={`/dashboard/admin/sessions/${item.class_id}`}>{t('Open to reschedule')}</Link> : <Link to="/dashboard/admin/free-trials">{t('Open trial')}</Link>}
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <SectionCard title="Programs and teaching languages" subtitle="Tick each program this teacher teaches and the language they teach it in. Only these pairs are matched; nothing is guessed from free text.">
        {profile.legacy.languages?.length ? <p className="academy-muted">{t('Languages listed on the profile (free text, not used for matching)')}: {profile.legacy.languages.join(', ')}</p> : null}
        <div className="qualification-matrix" role="table" aria-label={t('Programs and teaching languages')}>
          <div className="qualification-matrix__row qualification-matrix__head" role="row">
            <span role="columnheader">{t('Program')}</span>
            {languages.map((item) => <span key={item.code} role="columnheader">{language === 'ar' ? item.name_ar : item.name_en}</span>)}
          </div>
          {programs.map((program) => (
            <div key={program.id} className="qualification-matrix__row" role="row">
              <span role="rowheader">{program.name}</span>
              {languages.map((item) => {
                const checked = qualifications.some((q) => q.program_id === program.id && q.language_code === item.code);
                return (
                  <span key={item.code} role="cell">
                    <input type="checkbox" checked={checked} disabled={!canManage} onChange={() => toggleQualification(program.id, item.code)}
                      aria-label={t('{{program}} taught in {{language}}', { program: program.name, language: language === 'ar' ? item.name_ar : item.name_en })} />
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        {canManage && (
          <ActionButton type="button" variant="copper" disabled={saving === 'qualifications'}
            onClick={() => run('qualifications', () => saveTeacherQualifications(teacherId, qualifications), 'Qualifications saved.')}>
            {t(saving === 'qualifications' ? 'Saving...' : 'Save qualifications')}
          </ActionButton>
        )}
      </SectionCard>

      {message && <div className={message.type === 'error' ? 'dashboard-inline-error' : 'academy-note'} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
    </div>
  );
}

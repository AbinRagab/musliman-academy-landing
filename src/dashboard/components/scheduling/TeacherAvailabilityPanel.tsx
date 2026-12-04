import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import ActionButton from '../ActionButton';
import SectionCard from '../SectionCard';
import TeacherSetupForm from '../teachers/TeacherSetupForm';
import { QualificationLines, WeeklyHoursLines } from '../teachers/TeacherSetupSummary';
import { draftMissing, onboardingGapLabels } from '../teachers/teacherSetupModel';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { usePrograms } from '../../../shared/services/programsService';
import { WEEKDAY_KEYS, formatTime, zonedParts } from '../../services/schedulingTime';
import {
  addTeacherAvailabilityException,
  deleteTeacherAvailabilityException,
  getTeacherSchedulingProfile,
  listTeachingLanguages,
  type AttentionItem,
  type TeacherSchedulingProfile,
  type TeachingLanguage,
} from '../../services/timetableService';

const problemLabels: Record<string, string> = {
  TEACHER_TIME_OFF: 'Falls on time off',
  OUTSIDE_TEACHER_HOURS: 'Outside the new weekly hours',
  AVAILABILITY_NOT_CONFIGURED: 'Hours not configured',
};

export default function TeacherAvailabilityPanel({ teacherId, email }: { teacherId: string; email?: string | null }) {
  const { t, language } = useDashboardLanguage();
  const { programs } = usePrograms();
  const [profile, setProfile] = useState<TeacherSchedulingProfile | null>(null);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const location = useLocation();
  const [editing, setEditing] = useState(false);
  const [exception, setException] = useState({ date: '', kind: 'day_off', start: '', end: '', note: '' });
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  // 'exception' and 'delete' messages are shown in the date-changes card, next to the form.
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string; source?: string } | null>(null);
  const [saving, setSaving] = useState('');

  const load = useCallback(() => {
    getTeacherSchedulingProfile(teacherId)
      .then((value) => {
        setProfile(value);
        setAttention(value.attention);
      })
      .catch((error) => setMessage({ type: 'error', text: error.message }));
  }, [teacherId]);

  useEffect(load, [load]);
  // Links such as "Complete setup" open this card (and its editor when setup is incomplete).
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!profile || arrived || !['#availability', '#date-changes'].includes(location.hash)) return;
    setArrived(true);
    if (location.hash === '#availability' && profile.can_manage && (!profile.timezone || profile.weekly.length === 0 || profile.qualifications.length === 0)) setEditing(true);
    window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, [profile, arrived, location.hash]);
  useEffect(() => { listTeachingLanguages().then(setLanguages).catch(() => setLanguages([])); }, []);

  async function run(label: string, action: () => Promise<unknown>, success: string) {
    setSaving(label);
    setMessage(null);
    try {
      await action();
      setMessage({ type: 'success', text: t(success), source: label });
      load();
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : String(error), source: label });
    } finally {
      setSaving('');
    }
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
  const dateMessage = message && (message.source === 'exception' || message.source === 'delete') ? message : null;
  // Same items as the server's readiness check: an extra dated window also counts as hours.
  const missing = draftMissing({ timezone: profile.timezone || '', windows: profile.weekly, qualifications: profile.qualifications })
    .filter((gap) => !(gap === 'hours' && profile.exceptions.some((item) => item.kind === 'extra')));
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';

  return (
    <div id="availability" className="teacher-availability">
      <SectionCard
        title="Teaching setup"
        subtitle="Programs, teaching languages and weekly hours used to match this teacher with learners. The same form is used when a teacher is added."
        action={<Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/timetable?teacher=${teacherId}`}>{t('View timetable')}</Link>}
      >
        {editing && canManage ? (
          <TeacherSetupForm
            mode="edit"
            teacherId={teacherId}
            accountSummary={{ full_name: profile.full_name, email, status: profile.status }}
            initialSetup={{
              timezone: profile.timezone || '',
              windows: profile.weekly.map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time })),
              qualifications: profile.qualifications.map(({ program_id, program_name, language_code }) => ({ program_id, program_name, language_code })),
            }}
            onCancel={() => setEditing(false)}
            onSaved={(result) => {
              setEditing(false);
              setProfile(result.profile);
              setAttention(result.attention.length ? result.attention : result.profile.attention);
              setMessage({ type: 'success', text: t(result.missing.length ? 'Teaching setup saved with incomplete items. Existing bookings were kept.' : 'Teaching setup saved. Existing bookings were kept.') });
            }}
          />
        ) : (
          <>
            {missing.length === 0
              ? <p className="academy-success" role="status">{t('Ready for matching')}</p>
              : <p className="academy-warning" role="status">{t('Setup incomplete')}: {missing.map((gap) => t(onboardingGapLabels[gap])).join(' · ')}</p>}
            <dl className="booking-facts teacher-setup__review">
              <dt>{t('Programs and teaching languages')}</dt>
              <dd><QualificationLines qualifications={profile.qualifications} programs={programs} languages={languages} /></dd>
              <dt>{t('Time zone')}</dt>
              <dd>{profile.timezone || t('Not set')}</dd>
              <dt>{t('Weekly hours')}</dt>
              <dd><WeeklyHoursLines windows={profile.weekly} /></dd>
            </dl>
            {profile.legacy.languages?.length ? <p className="academy-muted">{t('Languages listed on the profile (free text, not used for matching)')}: {profile.legacy.languages.join(', ')}</p> : null}
            {profile.legacy.availability && <p className="academy-muted">{t('Previous free-text note')}: {profile.legacy.availability}</p>}
            {canManage && (
              <ActionButton type="button" variant="copper" onClick={() => { setMessage(null); setEditing(true); }}>
                {t(missing.length ? 'Complete teaching setup' : 'Edit teaching setup')}
              </ActionButton>
            )}
          </>
        )}
      </SectionCard>

      <span id="date-changes" />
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
          <form className="dashboard-form dashboard-fields teacher-availability__exception" onSubmit={addException}>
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
            {!profile.timezone && <p className="dashboard-field-error">{t('Set the teacher\'s time zone in the teaching setup first.')}</p>}
            {dateMessage && <div className={dateMessage.type === 'error' ? 'dashboard-inline-error' : 'academy-note'} role={dateMessage.type === 'error' ? 'alert' : 'status'}>{dateMessage.text}</div>}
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

      {message && !dateMessage && <div className={message.type === 'error' ? 'dashboard-inline-error' : 'academy-note'} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
    </div>
  );
}

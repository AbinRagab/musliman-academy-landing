import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import ProgramSelect from '../ProgramSelect';
import { bookTrialSession, listTrialTeacherOptions, newBookingKey, toAcademyError, type TrialTeacherOption } from '../../services/academyOpsService';
import { timezoneOptions } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';

const durations = [20, 30, 45, 60];

export default function BookTrialModal({ lead, onClose, onBooked }: {
  lead: { id: string; full_name: string; program_id: string | null; programName?: string; preferred_time?: string | null; assigned_teacher_id?: string | null };
  onClose: () => void;
  onBooked: (result: { trialId: string; classId: string; created: boolean }) => void;
}) {
  const { t } = useDashboardLanguage();
  const { programLabel } = useCatalogLabels();
  // One key per opened form: double clicks and retries return the same booking.
  const [bookingKey] = useState(newBookingKey);
  const [teachers, setTeachers] = useState<TrialTeacherOption[]>([]);
  const [teacherId, setTeacherId] = useState(lead.assigned_teacher_id || '');
  const [programId, setProgramId] = useState(lead.program_id || '');
  const [classDate, setClassDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [timezone, setTimezone] = useState(timezoneOptions()[0]);
  const [duration, setDuration] = useState(30);
  const [meetingLink, setMeetingLink] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; existingTrial?: string | null } | null>(null);

  useEffect(() => {
    listTrialTeacherOptions()
      .then((rows) => {
        setTeachers(rows);
        setTeacherId((current) => current && rows.some((row) => row.id === current) ? current : rows[0]?.id || '');
      })
      .catch((loadError) => setError({ message: toAcademyError(loadError).message }));
  }, []);

  const selected = useMemo(() => teachers.find((teacher) => teacher.id === teacherId), [teachers, teacherId]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await bookTrialSession({
        leadId: lead.id, teacherId, programId: programId || null, classDate, startTime, timezone,
        durationMinutes: duration, meetingLink: meetingLink.trim(), preparationNotes: notes, bookingKey,
      });
      onBooked({ trialId: result.trial_id, classId: result.class_id, created: result.created });
    } catch (bookError) {
      const parsed = toAcademyError(bookError);
      setError({ message: parsed.message, existingTrial: parsed.code === 'TRIAL_ALREADY_BOOKED' ? parsed.hint : null });
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Book Free Trial" subtitle={t('{{name}} - {{program}}', { name: lead.full_name, program: lead.programName ? programLabel(lead.program_id, lead.programName) : '' })} onClose={onClose} wide>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        {lead.preferred_time && <p className="academy-note">{t('Preferred time from the form: {{time}}', { time: lead.preferred_time })}</p>}
        <div className="convert-form-grid">
          <label className="convert-form-grid__wide">
            <span>{t('Trial teacher')}</span>
            <select value={teacherId} onChange={(event) => setTeacherId(event.target.value)} required>
              {teachers.map((teacher) => (
                <option key={teacher.id} value={teacher.id}>
                  {teacher.full_name}{teacher.specialization ? ` - ${teacher.specialization}` : ''} · {t('{{count}} students', { count: teacher.active_students })} · {t('{{count}} upcoming trials', { count: teacher.upcoming_trials })}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <p className="academy-note convert-form-grid__wide">
              {t('Availability')}: {selected.availability || t('Not recorded')} · {t('Teacher time zone')}: {selected.timezone || t('Not recorded')}
              {selected.languages?.length ? ` · ${selected.languages.join(', ')}` : ''}
            </p>
          )}
          <ProgramSelect label={t('Program')} value={programId} onChange={setProgramId} required />
          <label><span>{t('Date')}</span><input type="date" value={classDate} onChange={(event) => setClassDate(event.target.value)} required /></label>
          <label><span>{t('Start time')}</span><input type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} required /></label>
          <label>
            <span>{t('Time zone of this time')}</span>
            <select value={timezone} onChange={(event) => setTimezone(event.target.value)} required>
              {timezoneOptions([selected?.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Duration')}</span>
            <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
              {durations.map((minutes) => <option key={minutes} value={minutes}>{t('{{count}} minutes', { count: minutes })}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Meeting link')}</span>
            <input type="url" value={meetingLink} onChange={(event) => setMeetingLink(event.target.value)} placeholder="https://zoom.us/j/..." />
          </label>
          <label className="convert-form-grid__wide">
            <span>{t('Preparation notes for the teacher')}</span>
            <textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </label>
        </div>
        {!meetingLink.trim() && <p className="academy-warning">{t('No meeting link yet: the trial will show "link missing" until one is added.')}</p>}
        {error && (
          <div className="dashboard-inline-error" role="alert">
            {error.message}
            {error.existingTrial && <> <Link to="/dashboard/admin/free-trials">{t('Open Trial Classes')}</Link></>}
          </div>
        )}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving || !teacherId}>{t(saving ? 'Booking...' : 'Book Trial')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}

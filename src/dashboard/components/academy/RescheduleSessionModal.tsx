import { FormEvent, useState } from 'react';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import { rescheduleSession, toAcademyError } from '../../services/academyOpsService';
import { localPartsInZone, timezoneOptions } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

// Moves the same occurrence: its id, invitation link and history stay, the old
// time is kept in the history, and reminders for the old time stop.
export default function RescheduleSessionModal({ session, onClose, onSaved }: {
  session: { id: string; starts_at: string; timezone: string; duration_minutes: number; version: number; title: string; teacherTimezone?: string | null };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useDashboardLanguage();
  const current = localPartsInZone(session.starts_at, session.timezone);
  const [classDate, setClassDate] = useState(current.date);
  const [startTime, setStartTime] = useState(current.time);
  const [timezone, setTimezone] = useState(session.timezone);
  const [duration, setDuration] = useState(session.duration_minutes);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await rescheduleSession({ classId: session.id, classDate, startTime, timezone, durationMinutes: duration, reason, expectedVersion: session.version });
      onSaved();
    } catch (saveError) {
      setError(toAcademyError(saveError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Reschedule Session" subtitle={session.title} onClose={onClose}>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        <label><span>{t('New date')}</span><input type="date" value={classDate} onChange={(event) => setClassDate(event.target.value)} required /></label>
        <label><span>{t('New start time')}</span><input type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} required /></label>
        <label>
          <span>{t('Time zone of this time')}</span>
          <select value={timezone} onChange={(event) => setTimezone(event.target.value)}>
            {timezoneOptions([session.timezone, session.teacherTimezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </label>
        <label><span>{t('Duration (minutes)')}</span><input type="number" min={10} max={240} value={duration} onChange={(event) => setDuration(Number(event.target.value))} required /></label>
        <label><span>{t('Reason')}</span><textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Reschedule')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}

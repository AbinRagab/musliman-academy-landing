import { useEffect, useState } from 'react';
import ActionButton from '../ActionButton';
import WeeklyWindowsEditor from './WeeklyWindowsEditor';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { timezoneOptions } from '../../services/sessionTime';
import { WEEKDAY_KEYS } from '../../services/schedulingTime';
import {
  getLearnerSchedulingProfile,
  saveLearnerAvailability,
  type LearnerSchedulingProfile,
  type WeeklyWindow,
} from '../../services/timetableService';

// The learner's preferred times: a preference for matching, never a booking.
export default function LearnerAvailabilityEditor({ studentId, leadId, onSaved, compact = false }: {
  studentId?: string | null;
  leadId?: string | null;
  onSaved?: (profile: LearnerSchedulingProfile) => void;
  compact?: boolean;
}) {
  const { t } = useDashboardLanguage();
  const [profile, setProfile] = useState<LearnerSchedulingProfile | null>(null);
  const [windows, setWindows] = useState<WeeklyWindow[]>([]);
  const [zone, setZone] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    getLearnerSchedulingProfile({ studentId, leadId })
      .then((value) => {
        setProfile(value);
        setWindows(value.availability.map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time })));
        setZone(value.availability[0]?.timezone || value.timezone || '');
      })
      .catch((error) => setMessage({ type: 'error', text: error.message }));
  }, [studentId, leadId]);

  async function save() {
    if (!zone) {
      setMessage({ type: 'error', text: t('Choose the learner\'s time zone first.') });
      return;
    }
    setSaving(true);
    try {
      const next = await saveLearnerAvailability({ studentId, leadId }, zone, windows);
      setProfile(next);
      setEditing(false);
      setMessage({ type: 'success', text: t('Learner availability saved.') });
      onSaved?.(next);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  }

  if (!profile) return message ? <div className="dashboard-inline-error">{message.text}</div> : <p className="academy-note">{t('Loading availability')}</p>;

  const summary = profile.availability.length
    ? profile.availability.map((item) => `${t(WEEKDAY_KEYS[item.weekday])} ${item.start_time}–${item.end_time}`).join(' · ')
    : null;

  return (
    <div className={`learner-availability${compact ? ' learner-availability--compact' : ''}`}>
      <p className="learner-availability__summary">
        <strong>{t('Learner availability')}:</strong>{' '}
        {summary ? <>{summary} ({profile.availability[0]?.timezone})</> : <span className="academy-warning-inline">{t('Not recorded: suggested times will be labelled "Learner availability unconfirmed".')}</span>}
        {profile.availability_source === 'lead' && profile.kind === 'student' && <> · <em>{t('carried over from the lead')}</em></>}
      </p>
      <p className="academy-muted">{t('Preferences only. Booked sessions are shown on the timetable.')}</p>
      {!editing ? (
        <ActionButton type="button" variant="secondary" onClick={() => setEditing(true)}>{t(summary ? 'Edit availability' : 'Record availability')}</ActionButton>
      ) : (
        <div className="learner-availability__editor">
          <label>
            <span>{t('Learner time zone')}</span>
            <select value={zone} onChange={(event) => setZone(event.target.value)} required>
              <option value="">{t('Choose a time zone')}</option>
              {timezoneOptions([zone, profile.timezone]).map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <WeeklyWindowsEditor windows={windows} onChange={setWindows} idPrefix={`learner-${studentId || leadId}`} />
          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="copper" onClick={save} disabled={saving}>{t(saving ? 'Saving...' : 'Save availability')}</ActionButton>
            <ActionButton type="button" variant="ghost" onClick={() => setEditing(false)}>{t('Cancel')}</ActionButton>
          </div>
        </div>
      )}
      {message && <div className={message.type === 'error' ? 'dashboard-inline-error' : 'academy-note'} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
    </div>
  );
}

import { useState } from 'react';
import ActionButton from '../ActionButton';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { formatTime, zonedParts, zonedToInstant } from '../../services/schedulingTime';
import { assessManualSlot, type ManualSlotAssessment, type UnconfirmedCode } from '../../services/timetableService';
import { unconfirmedLabels } from './schedulingLabels';

export type ManualPick = { startsAt: string; learnerConfirmed: boolean; manual: true; unconfirmed: UnconfirmedCode[] };

// A time staff type in themselves. The server checks both calendars and lists
// everything it could not confirm; the time is never shown as a free slot.
export default function ManualTimeEntry({
  teacherId, studentId, leadId, programId, language, durationMinutes, excludeClassId, zone, defaultDate, onUse,
}: {
  teacherId: string;
  studentId?: string | null;
  leadId?: string | null;
  programId?: string | null;
  language?: string | null;
  durationMinutes: number;
  excludeClassId?: string | null;
  zone: string;
  defaultDate: string;
  onUse: (pick: ManualPick) => void;
}) {
  const { t, language: uiLanguage } = useDashboardLanguage();
  const locale = uiLanguage === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState('');
  const [result, setResult] = useState<ManualSlotAssessment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function check() {
    if (!date || !time) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await assessManualSlot({
        teacherId, startsAt: zonedToInstant(date, time, zone).toISOString(), durationMinutes, programId, language, studentId, leadId, excludeClassId,
      }));
    } catch (checkError) {
      setError(checkError instanceof Error ? checkError.message : String(checkError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="manual-time" role="group" aria-label={t('Manual time')}>
      <p className="manual-time__title"><strong>{t('Choose a time manually')}</strong></p>
      <div className="manual-time__fields dashboard-fields">
        <label><span>{t('Date ({{zone}})', { zone })}</span><input type="date" value={date} onChange={(event) => { setDate(event.target.value); setResult(null); }} /></label>
        <label><span>{t('Start time ({{zone}})', { zone })}</span><input type="time" step={300} value={time} onChange={(event) => { setTime(event.target.value); setResult(null); }} /></label>
        <ActionButton type="button" variant="secondary" disabled={!date || !time || busy} onClick={check}>{t(busy ? 'Checking...' : 'Check this time')}</ActionButton>
      </div>
      {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
      {result?.conflict && (
        <div className="dashboard-inline-error" role="alert">
          {t(result.conflict.kind === 'teacher' ? 'Not possible: the teacher already has a session {{from}}–{{to}}.' : 'Not possible: the learner already has a session {{from}}–{{to}}.', {
            from: formatTime(result.conflict.starts_at, zone, locale), to: formatTime(result.conflict.ends_at, zone, locale),
          })}
        </div>
      )}
      {result && !result.conflict && result.blocking && (
        <div className="dashboard-inline-error" role="alert">
          {t('Refused while the scheduling rules are enforced')}: {result.unconfirmed.map((code) => t(unconfirmedLabels[code])).join(' · ')}
        </div>
      )}
      {result && !result.blocking && (
        <div className="manual-time__result" role="status">
          <p className="academy-warning-inline">
            <strong>{t('Not a confirmed free slot.')}</strong>{' '}
            {t('{{date}} {{time}} ({{zone}}) does not clash with the teacher\'s or the learner\'s bookings.', {
              date: zonedParts(result.starts_at, zone).date, time: formatTime(result.starts_at, zone, locale), zone,
            })}
          </p>
          {result.unconfirmed.length > 0 && (
            <>
              <p>{t('Unconfirmed')}:</p>
              <ul className="manual-time__unconfirmed">
                {result.unconfirmed.map((code) => <li key={code}>{t(unconfirmedLabels[code])}</li>)}
              </ul>
            </>
          )}
          <ActionButton type="button" variant="copper"
            onClick={() => onUse({ startsAt: result.starts_at, learnerConfirmed: !result.unconfirmed.some((code) => code.startsWith('LEARNER') || code === 'OUTSIDE_LEARNER_AVAILABILITY'), manual: true, unconfirmed: result.unconfirmed })}>
            {t('Use this time (unconfirmed)')}
          </ActionButton>
        </div>
      )}
    </div>
  );
}

import { FormEvent, useState } from 'react';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import { recordSessionOutcome, toAcademyError } from '../../services/academyOpsService';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

// Teachers record what happened once; academic staff correct it with a reason.
// Package usage and teacher earnings follow automatically and only once.
export default function SessionOutcomeModal({ classId, title, sessionType, durationMinutes, currentStatus, currentMinutes, mode, onClose, onSaved }: {
  classId: string;
  title: string;
  sessionType: 'trial' | 'regular';
  durationMinutes: number;
  currentStatus?: string;
  currentMinutes?: number | null;
  mode: 'teacher' | 'admin';
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useDashboardLanguage();
  const recorded = ['completed', 'student_absent', 'teacher_absent', 'cancelled'].includes(currentStatus || '');
  const [outcome, setOutcome] = useState<'completed' | 'student_absent' | 'teacher_absent'>(
    currentStatus === 'student_absent' || currentStatus === 'teacher_absent' ? currentStatus : 'completed');
  const [minutes, setMinutes] = useState(String(currentMinutes || durationMinutes));
  const [attendance, setAttendance] = useState('present');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [payable, setPayable] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // The outcome was saved but the package deduction could not be re-applied (original package used up).
  const [blocked, setBlocked] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const result = await recordSessionOutcome({
        classId, outcome,
        completedMinutes: outcome === 'completed' ? Number(minutes) : null,
        studentAttendance: sessionType === 'regular' && outcome !== 'teacher_absent' ? (outcome === 'completed' ? attendance : 'absent') : null,
        note, reason: mode === 'admin' ? reason : undefined,
        payableMinutesOverride: mode === 'admin' && payable !== '' ? Number(payable) : null,
      });
      if (result?.package_status === 'blocked') {
        setBlocked(true);
        return;
      }
      onSaved();
    } catch (saveError) {
      setError(toAcademyError(saveError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title={mode === 'admin' && recorded ? 'Correct Session Outcome' : 'Record Session Outcome'} subtitle={title} onClose={onClose}>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        <label>
          <span>{t('Outcome')}</span>
          <select value={outcome} onChange={(event) => setOutcome(event.target.value as typeof outcome)}>
            <option value="completed">{t(sessionType === 'trial' ? 'Trial took place' : 'Class completed')}</option>
            <option value="student_absent">{t(sessionType === 'trial' ? 'Learner did not attend (no-show)' : 'Student absent')}</option>
            {mode === 'admin' && <option value="teacher_absent">{t('Teacher absent')}</option>}
          </select>
        </label>
        {outcome === 'completed' && (
          <>
            <label><span>{t('Minutes taught')}</span><input type="number" min={1} max={mode === 'admin' ? 600 : durationMinutes} value={minutes} onChange={(event) => setMinutes(event.target.value)} required /></label>
            {sessionType === 'regular' && (
              <label>
                <span>{t('Student attendance')}</span>
                <select value={attendance} onChange={(event) => setAttendance(event.target.value)}>
                  <option value="present">{t('Present')}</option>
                  <option value="late">{t('Late')}</option>
                  <option value="excused">{t('Excused')}</option>
                </select>
              </label>
            )}
          </>
        )}
        <label><span>{t('Note (optional)')}</span><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        {mode === 'admin' && (
          <>
            <label><span>{t('Reason for this change')}</span><textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required={recorded} /></label>
            <label><span>{t('Payable minutes override (optional)')}</span><input type="number" min={0} max={600} value={payable} onChange={(event) => setPayable(event.target.value)} /></label>
          </>
        )}
        <p className="academy-note">{t('A join click is not attendance. Record what actually happened.')}</p>
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        {blocked && <div className="dashboard-inline-error" role="alert">{t('Outcome saved, but the package deduction is blocked: the original package has no session left. No balance was changed. It is listed under Operations, Sessions needing a package decision.')}</div>}
        <div className="dashboard-form-actions">
          {blocked
            ? <ActionButton type="button" variant="copper" onClick={onSaved}>{t('Close')}</ActionButton>
            : <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Save Outcome')}</ActionButton>}
          {!blocked && <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>}
        </div>
      </form>
    </DashboardModal>
  );
}

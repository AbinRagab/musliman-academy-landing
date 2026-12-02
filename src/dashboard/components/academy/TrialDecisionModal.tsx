import { FormEvent, useEffect, useState } from 'react';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import { recordTrialDecision, toAcademyError } from '../../services/academyOpsService';
import { fetchAssignableProfiles } from '../../services/leadsService';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { declineReasons } from './academyOptions';


// The family's decision, recorded separately from the teacher's recommendation.
export default function TrialDecisionModal({ trialId, learnerName, recommendation, onClose, onSaved }: {
  trialId: string;
  learnerName: string;
  recommendation: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useDashboardLanguage();
  const [decision, setDecision] = useState<'awaiting_decision' | 'declined' | 'follow_up_required'>('awaiting_decision');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [followUpAt, setFollowUpAt] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [owners, setOwners] = useState<Array<{ id: string; full_name: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchAssignableProfiles(['super_admin', 'admin', 'admissions']).then((rows) => setOwners(rows as Array<{ id: string; full_name: string }>)).catch(() => setOwners([]));
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await recordTrialDecision({
        trialId, decision, declineReason: decision === 'declined' ? reason : null, note,
        followUpAt: decision === 'follow_up_required' && followUpAt ? new Date(followUpAt).toISOString() : null,
        followUpOwnerId: decision === 'follow_up_required' ? ownerId || null : null,
      });
      onSaved();
    } catch (saveError) {
      setError(toAcademyError(saveError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Record Family Decision" subtitle={learnerName} onClose={onClose}>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        <p className="academy-note">{t('Teacher recommendation')}: <strong>{t(recommendation ? recommendation.replace(/_/g, ' ') : 'Not submitted yet')}</strong></p>
        <label>
          <span>{t('Family decision')}</span>
          <select value={decision} onChange={(event) => setDecision(event.target.value as typeof decision)}>
            <option value="awaiting_decision">{t('Awaiting decision')}</option>
            <option value="follow_up_required">{t('Follow-up required')}</option>
            <option value="declined">{t('Declined')}</option>
          </select>
        </label>
        {decision === 'declined' && (
          <label>
            <span>{t('Reason for declining')}</span>
            <select value={reason} onChange={(event) => setReason(event.target.value)} required>
              <option value="">{t('Choose a reason')}</option>
              {declineReasons.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
          </label>
        )}
        {decision === 'follow_up_required' && (
          <>
            <label><span>{t('Next follow-up')}</span><input type="datetime-local" value={followUpAt} onChange={(event) => setFollowUpAt(event.target.value)} required /></label>
            <label>
              <span>{t('Responsible staff member')}</span>
              <select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
                <option value="">{t('Me')}</option>
                {owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.full_name}</option>)}
              </select>
            </label>
          </>
        )}
        <label><span>{t('Note (optional)')}</span><textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <p className="academy-note">{t('Enrollment is recorded with Enroll, which also creates the student record.')}</p>
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Save Decision')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import StatusBadge from '../StatusBadge';
import ManualDeliveryControl from './ManualDeliveryControl';
import SessionTimeText from './SessionTimeText';
import TrialDecisionModal from './TrialDecisionModal';
import LearnerAvailabilityEditor from '../scheduling/LearnerAvailabilityEditor';
import {
  getLeadOperations,
  getSessionGuestLink,
  queueSessionInvitation,
  toAcademyError,
  updateLeadEmail,
  type LeadOperations,
  type LeadTrial,
} from '../../services/academyOpsService';
import { guestJoinUrl } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { ProgramName } from '../../i18n/CatalogText';
import { formatDateTime } from '../../i18n/format';

const stageTone: Record<LeadTrial['stage'], 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  scheduled: 'info',
  feedback_due: 'warning',
  awaiting_decision: 'warning',
  follow_up: 'warning',
  declined: 'danger',
  enrolled: 'success',
  no_show: 'danger',
  cancelled: 'neutral',
};

const invitationLabels: Record<string, string> = {
  no_email: 'No email on file',
  not_queued: 'Invitation not sent',
  pending: 'Invitation queued',
  processing: 'Invitation sending',
  sent: 'Invitation sent',
  failed: 'Invitation failed',
  cancelled: 'Invitation cancelled',
};

// Trial pipeline for one lead: booked -> invited -> held -> report -> decision -> enrolled.
export default function LeadOperationsPanel({ leadId, learnerName, refreshKey, onBookTrial, onEnroll, notify }: {
  leadId: string;
  learnerName: string;
  refreshKey: number;
  onBookTrial: () => void;
  onEnroll: (trialId: string | null) => void;
  notify: (message: string, type?: 'success' | 'error' | 'info') => void;
}) {
  const { t } = useDashboardLanguage();
  const [operations, setOperations] = useState<LeadOperations | null>(null);
  const [email, setEmail] = useState('');
  const [decisionTrial, setDecisionTrial] = useState<LeadTrial | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    getLeadOperations(leadId)
      .then((data) => {
        setOperations(data);
        setEmail(data.email || '');
        setError('');
      })
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [leadId]);

  useEffect(load, [load, refreshKey]);

  async function saveEmail() {
    try {
      await updateLeadEmail(leadId, email);
      notify(t('Email saved.'), 'success');
      load();
    } catch (saveError) {
      notify(toAcademyError(saveError).message, 'error');
    }
  }

  async function copyGuestLink(classId: string) {
    try {
      const url = guestJoinUrl(await getSessionGuestLink(classId));
      await navigator.clipboard.writeText(url);
      notify(t('Guest invitation link copied. It opens a page with a Join button for this session only.'), 'success');
    } catch (copyError) {
      notify(toAcademyError(copyError).message, 'error');
    }
  }

  async function sendInvitation(classId: string) {
    try {
      await queueSessionInvitation(classId);
      notify(t('Invitation queued.'), 'success');
      load();
    } catch (sendError) {
      notify(toAcademyError(sendError).message, 'error');
    }
  }

  const upcoming = operations?.trials.find((trial) => trial.stage === 'scheduled');

  return (
    <div className="lead-drawer__section academy-lead-ops">
      <div className="lead-drawer__section-header">
        <h3>{t('Trial and Enrollment')}</h3>
        <div className="academy-inline-actions">
          {!upcoming && !operations?.converted_student_id && <ActionButton variant="copper" onClick={onBookTrial}>{t('Book Free Trial')}</ActionButton>}
          {operations?.converted_student_id
            ? <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/students/${operations.converted_student_id}`}>{t('Open Student Record')}</Link>
            : <ActionButton variant="secondary" onClick={() => onEnroll(operations?.trials.find((trial) => ['awaiting_decision', 'follow_up'].includes(trial.stage))?.trial_id || null)}>{t('Enroll')}</ActionButton>}
          <Link className="dashboard-action dashboard-action--ghost" to={`/dashboard/admin/timetable?lead=${leadId}`}>{t('View timetable')}</Link>
        </div>
      </div>

      <LearnerAvailabilityEditor key={`${leadId}:${refreshKey}`} leadId={leadId} compact />

      <div className="academy-email-row">
        <label>
          <span>{t('Learner or guardian email (for invitations)')}</span>
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" />
        </label>
        <ActionButton variant="secondary" onClick={saveEmail} disabled={(operations?.email || '') === email.trim().toLowerCase()}>{t('Save')}</ActionButton>
      </div>
      {operations?.student_account_status && (
        <p className="academy-note">{t('Dashboard access')}: <StatusBadge label={operations.student_account_status.replace(/_/g, ' ')} /></p>
      )}
      {error && <div className="dashboard-inline-error">{error}</div>}
      {operations && operations.trials.length === 0 && <p className="academy-note">{t('No trial booked yet.')}</p>}

      {operations?.trials.map((trial) => (
        <article key={trial.trial_id} className="academy-trial-card">
          <header>
            <StatusBadge label={trial.stage.replace(/_/g, ' ')} tone={stageTone[trial.stage]} />
            <SessionTimeText startsAt={trial.starts_at} timezone={trial.timezone} compact />
          </header>
          <div className="academy-trial-card__facts">
            <span>{t('Teacher')}: <strong>{trial.teacher_name || '-'}</strong></span>
            <span>{t('Program')}: <strong>{trial.program ? <ProgramName name={trial.program} /> : '-'}</strong></span>
            <span>{t('Duration')}: <strong>{t('{{count}} minutes', { count: trial.duration_minutes || 30 })}</strong></span>
            {trial.invitation_status && <span>{t('Email invitation')}: <strong>{t(invitationLabels[trial.invitation_status] || trial.invitation_status)}</strong></span>}
            <span>{t('Meeting link')}: <strong>{t(trial.link_status === 'ready' ? 'Ready' : trial.link_status === 'missing' ? 'Missing' : 'Needs review')}</strong></span>
            <span>{t('Learner pressed Join')}: <strong>{t(trial.learner_joined ? 'Yes' : 'No')}</strong></span>
            {trial.recommendation && <span>{t('Teacher recommendation')}: <strong>{t(trial.recommendation.replace(/_/g, ' '))}</strong></span>}
            {trial.family_decision && <span>{t('Family decision')}: <strong>{t(trial.family_decision.replace(/_/g, ' '))}{trial.decline_reason ? ` (${t(trial.decline_reason.replace(/_/g, ' '))})` : ''}</strong></span>}
            {trial.follow_up_at && <span>{t('Follow up')}: <strong>{formatDateTime(trial.follow_up_at)}</strong></span>}
          </div>
          {trial.class_id && (trial.manual_status !== 'not_shared' || trial.stage === 'scheduled') && (
            <ManualDeliveryControl
              classId={trial.class_id}
              status={trial.manual_status}
              lastShared={trial.manual_last_shared}
              upcoming={trial.stage === 'scheduled'}
              canRecord
              onRecorded={load}
              notify={notify}
            />
          )}
          {trial.preparation_notes && <p className="academy-note">{t('Preparation notes')}: {trial.preparation_notes}</p>}
          <div className="academy-inline-actions">
            {trial.class_id && <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/sessions/${trial.class_id}`}>{t('Open Session')}</Link>}
            {trial.class_id && trial.stage === 'scheduled' && trial.invitation_status === 'not_queued' && (
              <ActionButton variant="secondary" onClick={() => sendInvitation(trial.class_id!)}>{t('Send Invitation')}</ActionButton>
            )}
            {trial.class_id && trial.stage === 'scheduled' && (
              <ActionButton variant="ghost" onClick={() => copyGuestLink(trial.class_id!)}>{t('Copy Guest Link')}</ActionButton>
            )}
            {['awaiting_decision', 'follow_up', 'declined', 'no_show'].includes(trial.stage) && (
              <ActionButton variant="secondary" onClick={() => setDecisionTrial(trial)}>{t('Record Decision')}</ActionButton>
            )}
            {trial.stage === 'no_show' && !upcoming && <ActionButton variant="ghost" onClick={onBookTrial}>{t('Rebook Trial')}</ActionButton>}
          </div>
        </article>
      ))}

      {decisionTrial && (
        <TrialDecisionModal
          trialId={decisionTrial.trial_id}
          learnerName={learnerName}
          recommendation={decisionTrial.recommendation}
          onClose={() => setDecisionTrial(null)}
          onSaved={() => {
            setDecisionTrial(null);
            notify(t('Decision saved.'), 'success');
            load();
          }}
        />
      )}
    </div>
  );
}

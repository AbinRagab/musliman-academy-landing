import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardModal from '../components/DashboardModal';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import SessionTimeText from '../components/academy/SessionTimeText';
import { dismissAcademyEmail, listEmailBacklog, toAcademyError, type EmailBacklogRow } from '../services/academyOpsService';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

function age(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 2880) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}

// Administrators review queued academy emails before customer delivery is
// enabled. Only invitations and change notices can be dismissed, one at a time
// with a reason; reminders follow the schedule and are never dismissed here.
export default function EmailBacklogReview({ notify }: { notify: (message: string, type?: 'success' | 'error' | 'info') => void }) {
  const { t } = useDashboardLanguage();
  const [rows, setRows] = useState<EmailBacklogRow[] | null>(null);
  const [target, setTarget] = useState<EmailBacklogRow | null>(null);
  const [reason, setReason] = useState('');
  const [showReminders, setShowReminders] = useState(false);

  const load = useCallback(() => {
    listEmailBacklog().then(setRows).catch((error) => notify(toAcademyError(error).message, 'error'));
  }, [notify]);
  useEffect(load, [load]);

  async function dismiss(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) return;
    try {
      await dismissAcademyEmail(target.event_id, reason);
      notify(t('Email dismissed. Reminders for the session are unchanged.'), 'success');
      setTarget(null);
      setReason('');
      load();
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    }
  }

  const visible = (rows || []).filter((row) => showReminders || row.category !== 'reminder');

  return (
    <SectionCard title="Email backlog review" subtitle="Queued academy emails that would go out when customer delivery is enabled. Decide on old invitations and late change notices first.">
      <label className="dashboard-check-filter"><input type="checkbox" checked={showReminders} onChange={(event) => setShowReminders(event.target.checked)} />{t('Show reminders too')}</label>
      {!rows ? <p className="academy-note">{t('Loading')}</p> : visible.length === 0 ? <p className="academy-note">{t('Nothing queued.')}</p> : (
        <div className="academy-table-wrap">
          <table className="academy-table">
            <thead>
              <tr>
                <th>{t('Email')}</th><th>{t('Learner')}</th><th>{t('Session time')}</th><th>{t('Queued')}</th><th>{t('Version')}</th>
                <th>{t('WhatsApp')}</th><th>{t('If sent now')}</th><th />
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.event_id}>
                  <td>{t(row.category === 'invitation' ? 'Invitation' : row.category === 'change_notice' ? 'Change notice' : 'Reminder')} · {t(row.recipient_role)}<div className="academy-muted">{row.recipient_email || '-'}</div></td>
                  <td><Link to={`/dashboard/admin/sessions/${row.class_id}`}>{row.learner_name || t('Session')}</Link></td>
                  <td><SessionTimeText startsAt={row.session_starts_at} timezone={row.learner_timezone} compact /><div className="academy-muted">{t(row.session_status)}</div></td>
                  <td>{t('{{age}} ago', { age: age(row.age_minutes) })}</td>
                  <td>{row.event_version ?? '-'} / {row.current_version}{!row.version_is_current && <> <StatusBadge label="outdated" tone="warning" /></>}</td>
                  <td><StatusBadge label={row.whatsapp_shared_current_version ? 'current time shared' : row.whatsapp_status.replace(/_/g, ' ')} tone={row.whatsapp_shared_current_version ? 'success' : 'neutral'} /></td>
                  <td>{row.would_be_cancelled_because ? <span className="academy-muted">{t('Not sent')}: {row.would_be_cancelled_because}</span> : <StatusBadge label="would send" tone="warning" />}</td>
                  <td>{row.category !== 'reminder' && <ActionButton variant="secondary" onClick={() => setTarget(row)}>{t('Dismiss')}</ActionButton>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {target && (
        <DashboardModal title="Dismiss queued email" subtitle={target.learner_name || ''} onClose={() => setTarget(null)}>
          <form className="dashboard-form" onSubmit={dismiss}>
            <p className="academy-note">{t('This cancels only this email. Reminders for the session are not affected.')}</p>
            <label><span>{t('Reason')}</span><textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
            <div className="dashboard-form-actions">
              <ActionButton type="submit" variant="danger">{t('Dismiss')}</ActionButton>
              <ActionButton type="button" variant="secondary" onClick={() => setTarget(null)}>{t('Cancel')}</ActionButton>
            </div>
          </form>
        </DashboardModal>
      )}
    </SectionCard>
  );
}

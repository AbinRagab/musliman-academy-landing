import { useEffect, useState } from 'react';
import { Badge, Button } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { formatDateTime } from '../../i18n/format';
import {
  fetchContactAttempts,
  fetchDuplicateCandidates,
  type ContactAttempt,
  type DuplicateCandidate,
  type LeadRecord,
} from '../../services/leadsService';
import { CHANNEL_LABELS, OUTCOME_LABELS } from './ContactDialogs';
import { evidenceText } from './duplicateEvidence';
import { CAIRO } from './followUp';
import { STATUS_LABELS } from './queues';

type Load<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

const cairo = (value: string) => formatDateTime(value, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: CAIRO });

/**
 * Contact history and duplicate links in the lead details (Phase 4B).
 * D5: history shows only recorded attempts; a lead without attempts says so, and a contact date recorded before
 * contact logging is marked as not verified. D2: candidates show their evidence; a shared phone alone is not proof.
 */
export default function LeadCrmSections({
  lead,
  refreshKey,
  canManage,
  onLinkDuplicate,
  onUnlinkDuplicate,
  onOpenLead,
}: {
  lead: LeadRecord;
  refreshKey: number;
  canManage: boolean;
  onLinkDuplicate: (primary: DuplicateCandidate) => void;
  onUnlinkDuplicate: () => void;
  onOpenLead: (leadId: string) => void;
}) {
  const { t, language } = useDashboardLanguage();
  const [attempts, setAttempts] = useState<Load<ContactAttempt[]>>({ status: 'loading' });
  const [candidates, setCandidates] = useState<Load<DuplicateCandidate[]>>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setAttempts({ status: 'loading' });
    setCandidates({ status: 'loading' });
    fetchContactAttempts(lead.id)
      .then((data) => { if (!cancelled) setAttempts({ status: 'ready', data }); })
      .catch(() => { if (!cancelled) setAttempts({ status: 'error' }); });
    fetchDuplicateCandidates(lead.id)
      .then((data) => { if (!cancelled) setCandidates({ status: 'ready', data }); })
      .catch(() => { if (!cancelled) setCandidates({ status: 'error' }); });
    return () => { cancelled = true; };
  }, [lead.id, refreshKey]);

  const primary = candidates.status === 'ready' ? candidates.data.find((row) => row.lead_id === lead.duplicate_of) : undefined;
  const linkedHere = candidates.status === 'ready' ? candidates.data.filter((row) => row.duplicate_of === lead.id) : [];
  const legacyContact = Boolean(lead.last_contact_at) && !lead.last_contact_attempt_at;

  return (
    <>
      <section className="lead-drawer__section" aria-labelledby="lead-contacts-title">
        <div className="lead-drawer__section-header"><h3 id="lead-contacts-title">{t('Contact history')}</h3></div>
        {legacyContact && (
          <p className="dashboard-form__hint">{t('A contact date of {{date}} was recorded before contact logging. It is not verified and has no details.', { date: cairo(lead.last_contact_at!) })}</p>
        )}
        {attempts.status === 'loading' && <p className="dashboard-loading" role="status">{t('Loading contact history')}</p>}
        {attempts.status === 'error' && <p className="dashboard-inline-error" role="alert">{t("Couldn't load the contact history. The lead details above are complete.")}</p>}
        {attempts.status === 'ready' && (attempts.data.length === 0 ? (
          <p className="lead-contact-empty">{t('No contact attempts recorded yet. Earlier contact, if any, was not logged.')}</p>
        ) : (
          <ol className="lead-contact-list">
            {attempts.data.map((attempt) => (
              <li key={attempt.id} className="lead-contact-item">
                <div className="lead-contact-item__head">
                  <strong>{t(CHANNEL_LABELS[attempt.channel])}</strong>
                  <Badge tone={attempt.outcome === 'reached' ? 'success' : 'neutral'}>{t(OUTCOME_LABELS[attempt.outcome])}</Badge>
                  <span>{cairo(attempt.attempted_at)}</span>
                </div>
                {attempt.note && <p>{attempt.note}</p>}
                {attempt.status_after && attempt.status_after !== attempt.status_before && (
                  <p className="dashboard-form__hint">{t('Stage: {{from}} → {{to}}', { from: t(STATUS_LABELS[attempt.status_before!] ?? ''), to: t(STATUS_LABELS[attempt.status_after]) })}</p>
                )}
                {attempt.next_action && <p className="dashboard-form__hint">{t('Next step:')} {attempt.next_action}</p>}
                <small>{t('Recorded by {{name}} on {{date}}', { name: attempt.recordedByName || t('Staff member'), date: cairo(attempt.created_at) })}</small>
              </li>
            ))}
          </ol>
        ))}
      </section>

      <section className="lead-drawer__section" aria-labelledby="lead-duplicates-title">
        <div className="lead-drawer__section-header"><h3 id="lead-duplicates-title">{t('Duplicates')}</h3></div>
        {lead.duplicate_of ? (
          <div className="lead-duplicate-link" role="status">
            <p>
              <strong>{t('Linked as a duplicate of')}</strong>{' '}
              <button type="button" className="dashboard-link-button" onClick={() => onOpenLead(lead.duplicate_of!)}><bdi>{primary?.full_name ?? t('another record')}</bdi></button>
            </p>
            {lead.duplicate_reason && <p className="dashboard-form__hint">{t('Reason:')} {lead.duplicate_reason}</p>}
            <p className="dashboard-form__hint">{t('This record is kept with its history. It is hidden from the lists by default and counted once in unique-lead figures.')}</p>
            {canManage && <Button variant="secondary" size="sm" onClick={onUnlinkDuplicate}>{t('Remove Link')}</Button>}
          </div>
        ) : (
          <>
            {linkedHere.length > 0 && (
              <p>{t('{{count}} records are linked to this lead as duplicates.', { count: linkedHere.length })}</p>
            )}
            {candidates.status === 'loading' && <p className="dashboard-loading" role="status">{t('Checking for possible duplicates')}</p>}
            {candidates.status === 'error' && <p className="dashboard-inline-error" role="alert">{t("Couldn't check for possible duplicates.")}</p>}
            {candidates.status === 'ready' && (() => {
              const open = candidates.data.filter((row) => row.duplicate_of !== lead.id);
              if (!open.length) return <p className="lead-contact-empty">{t('No other records share this WhatsApp number or email.')}</p>;
              return (
                <>
                  <p className="dashboard-form__hint">{t('These records share a WhatsApp number or email. A shared phone number alone does not prove a duplicate: check the name, age and dates first.')}</p>
                  <ul className="lead-duplicate-candidates">
                    {open.map((row) => {
                      const evidence = [row.same_phone && t('Same WhatsApp number'), row.same_email && t('Same email'), row.same_name && t('Same name'),
                        row.minutes_apart <= 10 && t('{{count}} minutes apart', { count: row.minutes_apart })].filter(Boolean);
                      return (
                        <li key={row.lead_id}>
                          <button type="button" className="dashboard-link-button" onClick={() => onOpenLead(row.lead_id)}><bdi>{row.full_name}</bdi></button>
                          <span> · {t(STATUS_LABELS[row.status])} · {cairo(row.created_at)}</span>
                          <span className="lead-duplicate-candidates__evidence">{evidenceText(evidence as string[], language)}</span>
                          {canManage && !row.duplicate_of && lead.status !== 'enrolled' && !lead.converted_student_id && linkedHere.length === 0 && (
                            <Button variant="ghost" size="sm" onClick={() => onLinkDuplicate(row)}>{t('Link as duplicate of this record')}</Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              );
            })()}
          </>
        )}
      </section>
    </>
  );
}

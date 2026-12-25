import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { READINESS_LABEL } from '../admin/people/readiness';
import {
  fetchStudentProfileStatus,
  STUDENT_MISSING,
  studentFixHref,
  type StudentProfileStatus as Status,
} from '../services/peopleReadinessService';

const ACCOUNT_LABEL: Record<string, string> = {
  linked: 'Dashboard account linked',
  linked_suspended: 'Dashboard account suspended',
  linked_inactive: 'Dashboard account inactive',
  account_exists_unlinked: 'An account with this email exists but is not linked',
  no_account: 'No dashboard account',
  no_email: 'No email for an account',
};
const READINESS_TONE = { ready: 'success', needs_setup: 'warning', inactive: 'neutral' } as const;

/**
 * Phase 5B: the top of the unified student profile. Readiness (essential requirements only) and the four statuses
 * the academy keeps apart (owner clarification 6): academic, subscription, payment and account. None of the last
 * three affects readiness. Finance details appear only for roles that can already read payments.
 */
export default function StudentProfileStatus({ studentId }: { studentId: string }) {
  const { t } = useDashboardLanguage();
  const [status, setStatus] = useState<Status | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    fetchStudentProfileStatus(studentId)
      .then((result) => { if (cancelled) return; setStatus(result); setState(result ? 'ready' : 'unavailable'); })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [studentId]);

  if (state === 'unavailable') return null;
  if (state === 'error') return <p className="dashboard-inline-error" role="alert">{t('Readiness and statuses could not be loaded.')}</p>;
  if (state === 'loading' || !status) return <p className="academic-history__totals">{t('Loading readiness…')}</p>;

  const { readiness } = status;
  const subscription = status.subscription;
  const subscriptionText = !status.finance_visible
    ? t('Visible to finance and administrators')
    : subscription?.package_name || subscription?.sessions_included
      ? t('{{name}}: {{left}} of {{total}} sessions left', {
        name: subscription.package_name || t('Package'),
        left: subscription.sessions_remaining ?? 0,
        total: subscription.sessions_included ?? 0,
      })
      : t('No package');
  const paymentText = !status.finance_visible
    ? t('Visible to finance and administrators')
    : status.payment?.status && status.payment.status !== 'none' ? status.payment.status : t('No payments');

  return (
    <SectionCard className="people-profile-status" title="Profile status" subtitle="Readiness uses only what teaching needs. Subscription, payment and account are tracked separately.">
      <div className="people-profile-status__readiness">
        <StatusBadge label={READINESS_LABEL[readiness.state]} tone={READINESS_TONE[readiness.state]} />
        {readiness.state === 'needs_setup' && readiness.missing.length > 0 && (
          <ul className="people-readiness__missing" aria-label={t('Missing for readiness')}>
            {readiness.missing.map((key) => {
              const item = STUDENT_MISSING[key];
              if (!item) return null;
              return (
                <li key={key}>
                  <Link className="people-readiness__fix" to={studentFixHref(studentId, item.fix)} title={t(item.fixLabel)}>
                    {t('Missing: {{item}}', { item: t(item.label) })}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <dl className="people-profile-status__grid">
        <div><dt>{t('Academic status')}</dt><dd><StatusBadge label={status.academic_status} /></dd></div>
        <div><dt>{t('Subscription')}</dt><dd>{subscriptionText}</dd></div>
        <div><dt>{t('Payment')}</dt><dd>{status.finance_visible && status.payment?.status && status.payment.status !== 'none' ? <StatusBadge label={paymentText} /> : paymentText}</dd></div>
        <div><dt>{t('Account')}</dt><dd>{t(ACCOUNT_LABEL[status.account_status] || status.account_status)}</dd></div>
      </dl>
    </SectionCard>
  );
}

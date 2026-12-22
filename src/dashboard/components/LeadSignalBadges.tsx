import StatusBadge from './StatusBadge';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { isFollowUpOverdue } from '../kpi/leadIndicators';
import type { LeadSignal } from '../services/kpiService';
import type { LeadRecord } from '../services/leadsService';

// The same indicators in the lead table and on pipeline (Kanban) cards. They are hints for staff
// to review; nothing is merged, excluded or changed automatically.
export default function LeadSignalBadges({ lead, signal }: { lead: LeadRecord; signal?: LeadSignal }) {
  const { t } = useDashboardLanguage();
  const badges: Array<{ key: string; label: string; tone: 'warning' | 'danger' | 'info' | 'neutral'; title: string }> = [];
  if (lead.is_internal) badges.push({ key: 'internal', label: 'Internal/Test', tone: 'neutral', title: lead.internal_reason || 'Excluded from admissions KPIs' });
  if (isFollowUpOverdue(lead)) badges.push({ key: 'follow-up-overdue', label: 'Follow-up overdue', tone: 'danger', title: 'The follow-up date has passed' });
  if (signal?.trialAwaitingOutcome) badges.push({ key: 'trial-awaiting-outcome', label: 'Trial awaiting outcome', tone: 'warning', title: 'The trial ended without an outcome' });
  if (signal && signal.possibleDuplicateCount > 0) badges.push({ key: 'possible-duplicate', label: 'Possible duplicate', tone: 'warning', title: 'Same contact and same learner details as another lead. Review before merging anything.' });
  else if (signal && signal.sharedContactCount > 0) badges.push({ key: 'shared-contact', label: 'Shared contact', tone: 'info', title: 'Another lead uses the same WhatsApp number or email (for example a sibling).' });
  if (!badges.length) return null;
  return (
    <span className="lead-signal-badges" data-lead-signals={badges.map((badge) => badge.key).join(' ')}>
      {badges.map((badge) => <span key={badge.key} title={t(badge.title)}><StatusBadge label={badge.label} tone={badge.tone} /></span>)}
    </span>
  );
}

import type { LeadRecord } from '../services/leadsService';
import type { LeadSignal } from '../services/kpiService';
import LeadSignalBadges from './LeadSignalBadges';
import ActionButton from './ActionButton';
import LeadStatusBadge from './LeadStatusBadge';
import LeadTypeBadge from './LeadTypeBadge';
import { DashboardText } from '../i18n/DashboardLanguageProvider';
import { ProgramName } from '../i18n/CatalogText';
import LtrText from './ui/LtrText';
import { formatDateTime } from '../i18n/format';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { followUpState } from '../admin/admissions/followUp';
import { countryLabel } from '../i18n/countries';
import { Badge } from './ui';

function formatFollowUp(value: string | null, t: (message: string) => string) {
  if (!value) {
    return t('No follow-up set');
  }

  return formatDateTime(value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' });
}

export default function LeadCard({
  lead,
  signal,
  onOpen,
  onQuickStatus,
}: {
  lead: LeadRecord;
  signal?: LeadSignal;
  onOpen: (lead: LeadRecord) => void;
  onQuickStatus: (lead: LeadRecord) => void;
}) {
  const { language, t } = useDashboardLanguage();
  const isTeacherTraining = lead.lead_type === 'teacher_training';
  const assignmentLabel = isTeacherTraining ? (lead.assignedOwnerName || t('No reviewer')) : (lead.assignedTeacherName || t('Unassigned'));

  return (
    // The whole card opens the lead on click; keyboard and screen-reader users use its Details button,
    // so the card is not a second interactive control around that button (axe nested-interactive).
    <article
      className="lead-card lead-card--compact"
      onClick={() => onOpen(lead)}
    >
      <div className="lead-card__top">
        <div>
          <h3>{lead.full_name}</h3>
          <p><ProgramName id={lead.program_id} name={lead.programName} /> - {lead.country ? countryLabel(lead.country, language) : <DashboardText>Country not set</DashboardText>}</p>
          <LeadSignalBadges lead={lead} signal={signal} />
        </div>
        <div className="lead-card__badges">
          <LeadTypeBadge type={lead.lead_type} />
          <LeadStatusBadge status={lead.status} />
        </div>
      </div>
      <div className="lead-card__meta">
        <span><LtrText>{lead.whatsapp || '-'}</LtrText></span>
        <span><DashboardText>{assignmentLabel}</DashboardText></span>
        <span>
          {formatFollowUp(lead.next_follow_up_at, t)}
          {followUpState(lead) === 'overdue' && <> <Badge tone="danger">{t('Overdue')}</Badge></>}
          {followUpState(lead) === 'today' && <> <Badge tone="warning">{t('Due today')}</Badge></>}
        </span>
      </div>
      <div className="lead-card__actions">
        <ActionButton
          variant="ghost"
          onClick={(event) => {
            event.stopPropagation();
            onOpen(lead);
          }}
        >
          <DashboardText>Details</DashboardText>
        </ActionButton>
      </div>
    </article>
  );
}

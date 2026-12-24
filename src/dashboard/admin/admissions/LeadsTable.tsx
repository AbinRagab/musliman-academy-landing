import type { ReactNode } from 'react';
import DashboardActionMenu from '../../components/DashboardActionMenu';
import DataTable, { type DataTableColumn } from '../../components/DataTable';
import LeadSignalBadges from '../../components/LeadSignalBadges';
import LeadStatusBadge from '../../components/LeadStatusBadge';
import { Badge, LtrText } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { formatDate, formatDateTime } from '../../i18n/format';
import type { LeadRecord, LeadStatus } from '../../services/leadsService';
import { getLeadAcquisition } from '../../services/leadAttribution';
import type { LeadSignal } from '../../services/kpiService';
import { followUpState } from './followUp';
import { countryLabel } from '../../i18n/countries';
import type { QueueConfig } from './queues';

export type LeadRowActions = {
  open: (lead: LeadRecord, mode?: 'view' | 'edit') => void;
  setStatus: (lead: LeadRecord, status: LeadStatus) => void;
  /** Phase 4B: record a real contact attempt (replaces "Mark Contacted" when available). */
  recordContact?: (lead: LeadRecord) => void;
  assignOwner: (lead: LeadRecord) => void;
  assignTeacher: (lead: LeadRecord) => void;
  bookTrial: (lead: LeadRecord) => void;
  followUp: (lead: LeadRecord) => void;
  markLost: (lead: LeadRecord) => void;
  enroll: (lead: LeadRecord) => void;
  classify?: (lead: LeadRecord) => void;
};

function Cell({ primary, secondary, children }: { primary?: ReactNode; secondary?: ReactNode; children?: ReactNode }) {
  return (
    <div className="lead-table-cell">
      {children ?? <strong>{primary || '-'}</strong>}
      {secondary && <span>{secondary}</span>}
    </div>
  );
}

/** Next follow-up with its state (Overdue / Due today) and the next step, if one was written. */
export function FollowUpCell({ lead, nextStep }: { lead: LeadRecord; nextStep?: string | null }) {
  const { t } = useDashboardLanguage();
  const state = followUpState(lead);
  if (!lead.next_follow_up_at || state === 'none') {
    return <span className="admissions-follow-up">{lead.status === 'enrolled' || lead.status === 'lost' ? '-' : t('No follow-up set')}</span>;
  }
  return (
    <span className="admissions-follow-up">
      <span>{formatDateTime(lead.next_follow_up_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' })}</span>
      {state === 'overdue' && <Badge tone="danger">{t('Overdue')}</Badge>}
      {state === 'today' && <Badge tone="warning">{t('Due today')}</Badge>}
      {nextStep && <span className="admissions-next-step">{nextStep}</span>}
    </span>
  );
}

function RowActions({ lead, queue, actions }: { lead: LeadRecord; queue: QueueConfig; actions: LeadRowActions }) {
  const { t } = useDashboardLanguage();
  const open = lead.status !== 'enrolled' && lead.status !== 'lost';
  const enrolNext = queue.conversion && lead.status === 'trial_completed';
  return (
    <DashboardActionMenu
      label={t('Actions for {{name}}', { name: lead.full_name })}
      primaryAction={{
        label: enrolNext ? 'Enroll' : 'View Details',
        onClick: () => (enrolNext ? actions.enroll(lead) : actions.open(lead)),
        variant: enrolNext ? 'primary' : 'secondary',
      }}
      actions={[
        { label: 'Edit Lead', onClick: () => actions.open(lead, 'edit') },
        { label: 'Schedule Follow-up', onClick: () => actions.followUp(lead), hidden: !open },
        actions.recordContact
          ? { label: 'Record Contact', onClick: () => actions.recordContact!(lead), hidden: lead.status === 'enrolled' || lead.status === 'lost' }
          : { label: 'Mark Contacted', onClick: () => actions.setStatus(lead, 'contacted'), hidden: lead.status !== 'new' },
        { label: queue.id === 'training' ? 'Assign Reviewer' : 'Assign Owner', onClick: () => actions.assignOwner(lead) },
        ...(queue.conversion
          ? [
              { label: 'Assign Teacher', onClick: () => actions.assignTeacher(lead), hidden: !open },
              { label: 'Book Free Trial', onClick: () => actions.bookTrial(lead), hidden: !open },
              { label: 'Enroll', onClick: () => actions.enroll(lead), hidden: enrolNext || lead.status === 'enrolled' || lead.status === 'lost' },
            ]
          : []),
        { label: 'Mark Lost', onClick: () => actions.markLost(lead), danger: true, hidden: !open },
        ...(actions.classify ? [{ label: lead.is_internal ? 'Mark as regular lead' : 'Mark as Internal/Test', onClick: () => actions.classify!(lead) }] : []),
      ]}
    />
  );
}

export default function LeadsTable({
  queue,
  rows,
  signals,
  nextSteps,
  actions,
}: {
  queue: QueueConfig;
  rows: LeadRecord[];
  signals: Map<string, LeadSignal>;
  nextSteps: Map<string, string>;
  actions: LeadRowActions;
}) {
  const { language, t } = useDashboardLanguage();
  const { programLabel, sourceLabel } = useCatalogLabels();
  const columns: Array<DataTableColumn<LeadRecord>> = [
    {
      header: t(queue.noun),
      accessor: (row) => (
        <Cell secondary={row.country ? countryLabel(row.country, language) : t('Country not set')}>
          <button type="button" className="dashboard-link-button lead-table__name" onClick={() => actions.open(row)}><bdi>{row.full_name}</bdi></button>
          <LeadSignalBadges lead={row} signal={signals.get(row.id)} />
          {row.duplicate_of && <Badge tone="neutral">{t('Linked duplicate')}</Badge>}
        </Cell>
      ),
    },
    {
      header: t('Contact'),
      accessor: (row) => <Cell secondary={row.email ? <LtrText>{row.email}</LtrText> : null}><strong><LtrText>{row.whatsapp || '-'}</LtrText></strong></Cell>,
    },
    {
      header: t('Program'),
      accessor: (row) => <Cell primary={row.programName ? programLabel(row.program_id, row.programName) : '-'} secondary={sourceLabel(getLeadAcquisition(row).primary)} />,
    },
    { header: t('Status'), accessor: (row) => <LeadStatusBadge status={row.status} /> },
    {
      header: t(queue.id === 'training' ? 'Reviewer' : 'Assignment'),
      accessor: (row) => (
        <Cell
          primary={row.assigned_to ? row.assignedOwnerName || t('Assigned owner') : t('Unassigned')}
          secondary={queue.conversion ? (row.assigned_teacher_id ? t(row.assignedTeacherName || 'Assigned teacher') : t('No teacher')) : null}
        />
      ),
    },
    { header: t('Next follow-up'), accessor: (row) => <FollowUpCell lead={row} nextStep={nextSteps.get(row.id)} /> },
    { header: t('Created'), accessor: (row) => formatDate(row.created_at, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Africa/Cairo' }) },
    { header: t('Actions'), accessor: (row) => <RowActions lead={row} queue={queue} actions={actions} /> },
  ];
  return <DataTable className="lead-crm-table-wrap" tableClassName="lead-crm-table" columns={columns} rows={rows} getRowKey={(row) => row.id} />;
}

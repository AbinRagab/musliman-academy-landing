import { useSearchParams } from 'react-router-dom';
import { FormEvent, useEffect, useMemo, useState, type ReactNode } from 'react';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import DashboardSkeleton from '../components/DashboardSkeleton';
import DashboardActionMenu from '../components/DashboardActionMenu';
import AssignTeacherModal from '../components/AssignTeacherModal';
import EnrollLearnerModal from '../components/academy/EnrollLearnerModal';
import DashboardPageHeader from '../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import FilterBar from '../components/FilterBar';
import FollowUpModal from '../components/FollowUpModal';
import LeadDetailDrawer from '../components/LeadDetailDrawer';
import LeadKanbanBoard from '../components/LeadKanbanBoard';
import LeadStatusBadge from '../components/LeadStatusBadge';
import LeadTypeBadge from '../components/LeadTypeBadge';
import ProgramSelect from '../components/ProgramSelect';
import { useCatalogLabels } from '../i18n/catalogLabels';
import BookingWizard from '../components/scheduling/BookingWizard';
import SectionCard from '../components/SectionCard';
import KpiCard from '../components/KpiCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import { useAuth, type AuthRole } from '../auth/AuthProvider';
import {
  addLeadNote,
  addLeadFollowUp,
  assignLeadOwner,
  assignLeadTeacher,
  createLead,
  fetchAssignableProfiles,
  fetchLeadActivity,
  fetchLeadById,
  fetchLeads,
  fetchTeacherOptions,
  updateLead,
  updateLeadStatus,
  type LeadActivity,
  type LeadRecord,
  type LeadStatus,
  type LeadType,
  type TeacherOption,
  type UpdateLeadPayload,
} from '../services/leadsService';
import {
  getLeadAcquisition,
  leadMatchesAttributionSearch,
  marketingAttributionFieldKeys,
} from '../services/leadAttribution';
import { usePrograms, type ProgramRecord } from '../../shared/services/programsService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ADMISSIONS_STUDENT_KPIS, ADMISSIONS_TRAINING_KPIS } from '../kpi/definitions';
import { useDashboardKpis } from '../kpi/useDashboardKpis';
import { isFollowUpDue, isFollowUpOverdue } from '../kpi/leadIndicators';
import { fetchLeadSignals, setLeadClassification, type LeadSignal } from '../services/kpiService';
import { toAcademyError } from '../services/academyOpsService';

type ProgramOption = ProgramRecord;
type OwnerOption = { id: string; full_name: string; email: string; role: string; status: string };

const statusOptions: Array<{ value: LeadStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'no_response', label: 'No Response' },
  { value: 'follow_up_later', label: 'Follow-up Later' },
  { value: 'trial_scheduled', label: 'Trial Scheduled' },
  { value: 'trial_completed', label: 'Trial Completed' },
  { value: 'enrolled', label: 'Enrolled' },
  { value: 'lost', label: 'Lost' },
];

const statusLabels: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  no_response: 'No Response',
  follow_up_later: 'Follow-up Later',
  trial_scheduled: 'Trial Scheduled',
  trial_completed: 'Trial Completed',
  enrolled: 'Enrolled',
  lost: 'Lost',
};

const leadManagerRoles: AuthRole[] = ['super_admin', 'admin', 'admissions', 'academic_manager'];
const teacherTrainingStatuses: LeadStatus[] = ['new', 'contacted', 'follow_up_later', 'lost'];
const studentPipelineStatuses: LeadStatus[] = [
  'new',
  'contacted',
  'no_response',
  'follow_up_later',
  'trial_scheduled',
  'trial_completed',
  'lost',
];
const pageSizeOptions = [25, 50, 100];
type LeadsSortKey = 'created_desc' | 'created_asc' | 'follow_up_asc' | 'name_asc' | 'status_asc';

function formatDate(value?: string | null, locale = 'en') {
  if (!value) {
    return '-';
  }

  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}

function LeadSignals({ lead, signal }: { lead: LeadRecord; signal?: LeadSignal }) {
  const { t } = useDashboardLanguage();
  const badges: Array<{ label: string; tone: 'warning' | 'danger' | 'info' | 'neutral'; title: string }> = [];
  if (lead.is_internal) badges.push({ label: 'Internal/Test', tone: 'neutral', title: lead.internal_reason || 'Excluded from admissions KPIs' });
  if (isFollowUpOverdue(lead)) badges.push({ label: 'Follow-up overdue', tone: 'danger', title: 'The follow-up date has passed' });
  if (signal?.trialAwaitingOutcome) badges.push({ label: 'Trial awaiting outcome', tone: 'warning', title: 'The trial ended without an outcome' });
  if (signal && signal.possibleDuplicateCount > 0) badges.push({ label: 'Possible duplicate', tone: 'warning', title: 'Same contact and same learner details as another lead. Review before merging anything.' });
  else if (signal && signal.sharedContactCount > 0) badges.push({ label: 'Shared contact', tone: 'info', title: 'Another lead uses the same WhatsApp number or email (for example a sibling).' });
  if (!badges.length) return null;
  return (
    <span className="lead-signal-badges">
      {badges.map((badge) => <span key={badge.label} title={t(badge.title)}><StatusBadge label={badge.label} tone={badge.tone} /></span>)}
    </span>
  );
}

function csvEscape(value: unknown) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportLeadRows(rows: LeadRecord[]) {
  const keys: Array<keyof LeadRecord> = [
    'full_name',
    'whatsapp',
    'country',
    'programName',
    'source',
    'status',
    'assignedOwnerName',
    'assignedTeacherName',
    'next_follow_up_at',
    'created_at',
    ...marketingAttributionFieldKeys,
  ];
  const csv = [keys.join(','), ...rows.map((row) => keys.map((key) => csvEscape(row[key])).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `musliman-leads-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function CompactCell({
  primary,
  secondary,
  tertiary,
  children,
}: {
  primary?: string | null;
  secondary?: string | null;
  tertiary?: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="lead-table-cell">
      {children || <strong>{primary || '-'}</strong>}
      {secondary && <span>{secondary}</span>}
      {tertiary && <small>{tertiary}</small>}
    </div>
  );
}

function LeadActions({
  lead,
  onDetails,
  onEdit,
  onStatus,
  onOwner,
  onTeacher,
  onTrial,
  onFollowUp,
  onLost,
  onConvert,
  onClassify,
}: {
  lead: LeadRecord;
  onClassify?: () => void;
  onDetails: () => void;
  onEdit: () => void;
  onStatus: (status: LeadStatus) => void;
  onOwner: () => void;
  onTeacher: () => void;
  onTrial: () => void;
  onFollowUp: () => void;
  onLost: () => void;
  onConvert: () => void;
}) {
  const isTeacherTraining = lead.lead_type === 'teacher_training';
  const primaryLabel =
    lead.status === 'trial_scheduled'
      ? 'View Trial'
      : lead.status === 'trial_completed'
        ? 'Convert to Student'
        : 'View Details';
  const primaryAction = lead.status === 'trial_completed' && !isTeacherTraining ? onConvert : onDetails;

  return (
    <DashboardActionMenu
      label={`Actions for ${lead.full_name}`}
      primaryAction={{
        label: primaryLabel,
        onClick: primaryAction,
        variant: lead.status === 'trial_completed' && !isTeacherTraining ? 'primary' : 'secondary',
      }}
      actions={[
        { label: 'Edit Lead', onClick: onEdit },
        { label: 'Mark Contacted', onClick: () => onStatus('contacted') },
        { label: isTeacherTraining ? 'Assign Reviewer' : 'Assign Owner', onClick: onOwner },
        ...(isTeacherTraining
          ? [
              { label: 'Review Application', onClick: onDetails },
              { label: 'Contact Applicant', onClick: onFollowUp },
            ]
          : [
              { label: 'Assign Teacher', onClick: onTeacher },
              { label: 'Schedule Trial', onClick: onTrial },
              { label: 'Add Follow-up', onClick: onFollowUp },
              { label: 'Enroll', onClick: onConvert, hidden: lead.status === 'trial_completed' },
            ]),
        { label: 'Mark Lost', onClick: onLost, danger: true },
        ...(onClassify ? [{ label: lead.is_internal ? 'Mark as regular lead' : 'Mark as Internal/Test', onClick: onClassify }] : []),
      ]}
    />
  );
}

export default function LeadsCRMPage() {
  const { t, language } = useDashboardLanguage();
  const locale = language === 'ar' ? 'ar-EG' : 'en';
  const { role } = useAuth();
  const { programs } = usePrograms();
  const { programLabel, sourceLabel } = useCatalogLabels();
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [activities, setActivities] = useState<LeadActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [signals, setSignals] = useState<Map<string, LeadSignal>>(new Map());
  const [signalsError, setSignalsError] = useState(false);
  const [classifyLead, setClassifyLead] = useState<LeadRecord | null>(null);
  const [classifyReason, setClassifyReason] = useState('');
  const [classifyConfirmed, setClassifyConfirmed] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
  const [usingMockFallback, setUsingMockFallback] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'all'>('all');
  const [leadTypeFilter, setLeadTypeFilter] = useState<LeadType | 'all'>('all');
  const [programFilter, setProgramFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [teacherFilter, setTeacherFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [followUpToday, setFollowUpToday] = useState(false);
  const [selectedLead, setSelectedLead] = useState<LeadRecord | null>(null);
  const [drawerMode, setDrawerMode] = useState<'view' | 'edit'>('view');
  const [savingLead, setSavingLead] = useState(false);
  const [teacherLead, setTeacherLead] = useState<LeadRecord | null>(null);
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [ownerLead, setOwnerLead] = useState<LeadRecord | null>(null);
  const [selectedOwnerId, setSelectedOwnerId] = useState('');
  const [trialLead, setTrialLead] = useState<LeadRecord | null>(null);
  const [followUpLead, setFollowUpLead] = useState<LeadRecord | null>(null);
  const [convertLead, setConvertLead] = useState<LeadRecord | null>(null);
  const [convertTrialId, setConvertTrialId] = useState<string | null>(null);
  const [opsRefreshKey, setOpsRefreshKey] = useState(0);
  const [lostLead, setLostLead] = useState<LeadRecord | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [addLeadOpen, setAddLeadOpen] = useState(false);
  const [view, setView] = useState<'pipeline' | 'table'>(() => {
    if (typeof window === 'undefined') {
      return 'table';
    }

    const storedView = localStorage.getItem('musliman-leads-view');
    return storedView === 'pipeline' || storedView === 'table' ? storedView : 'table';
  });
  const [sortBy, setSortBy] = useState<LeadsSortKey>('created_desc');
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);
  const canDragLeads = role ? leadManagerRoles.includes(role) : false;
  const canClassifyLeads = role === 'super_admin' || role === 'admin';

  async function loadLeads() {
    setLoading(true);

    try {
      const [leadRows, ownerRows, teacherRows] = await Promise.all([
        fetchLeads(),
        fetchAssignableProfiles(),
        fetchTeacherOptions(),
      ]);
      setLeads(leadRows);
      setOwners(ownerRows as OwnerOption[]);
      setTeachers(teacherRows);
      setUsingMockFallback(false);
      setLoadError(null);
      setSignalsError(false);
      fetchLeadSignals(leadRows.map((lead) => lead.id))
        .then(setSignals)
        .catch((error) => {
          if (import.meta.env.DEV) console.error('Lead signals load failed:', error);
          setSignals(new Map());
          setSignalsError(true);
        });
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Leads CRM load failed:', error);
      }
      setLeads([]);
      setOwners([]);
      setTeachers([]);
      setUsingMockFallback(false);
      setLoadError(error instanceof Error ? error.message : 'Live leads could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLeads();
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('musliman-leads-view', view);
    }
  }, [view]);

  const [searchParams] = useSearchParams();
  const requestedLeadId = searchParams.get('lead');
  useEffect(() => {
    if (!requestedLeadId || selectedLead?.id === requestedLeadId) return;
    fetchLeadById(requestedLeadId).then((lead) => openLead(lead)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedLeadId]);

  async function openLead(lead: LeadRecord, mode: 'view' | 'edit' = 'view') {
    setSelectedLead(lead);
    setDrawerMode(mode);

    try {
      setActivities(await fetchLeadActivity(lead.id));
    } catch {
      setActivities([]);
    }
  }

  async function handleLeadSave(payload: UpdateLeadPayload) {
    if (!selectedLead) {
      return;
    }

    setSavingLead(true);

    try {
      const updated = await updateLead(selectedLead.id, payload);
      setSelectedLead(updated);
      await loadLeads();
      setActivities(await fetchLeadActivity(selectedLead.id));

      setDrawerMode('view');
      setToast({ type: 'success', message: 'Lead updated successfully.' });
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Lead update failed:', error);
      }

      setToast({ type: 'error', message: 'Lead could not be updated.' });
    } finally {
      setSavingLead(false);
    }
  }

  const sources = useMemo(() => Array.from(new Set(leads.map((lead) => lead.source || 'website'))), [leads]);

  const filteredLeads = useMemo(() => {
    const query = search.trim().toLowerCase();

    return leads.filter((lead) => {
      const matchesSearch =
        !query ||
        lead.full_name.toLowerCase().includes(query) ||
        (lead.whatsapp || '').toLowerCase().includes(query) ||
        leadMatchesAttributionSearch(lead, query);
      const matchesStatus = statusFilter === 'all' || lead.status === statusFilter;
      const matchesLeadType = leadTypeFilter === 'all' || (lead.lead_type || 'student') === leadTypeFilter;
      const matchesProgram =
        programFilter === 'all' || lead.program_id === programFilter || lead.programName === programFilter;
      const matchesSource = sourceFilter === 'all' || (lead.source || 'website') === sourceFilter;
      const matchesOwner = ownerFilter === 'all' || lead.assigned_to === ownerFilter;
      const matchesTeacher = teacherFilter === 'all' || lead.assigned_teacher_id === teacherFilter;
      const matchesFollowUp = !followUpToday || isFollowUpDue(lead);
      const createdTime = new Date(lead.created_at).getTime();
      const matchesDateFrom = !dateFrom || createdTime >= new Date(`${dateFrom}T00:00:00`).getTime();
      const matchesDateTo = !dateTo || createdTime <= new Date(`${dateTo}T23:59:59`).getTime();
      return (
        matchesSearch &&
        matchesStatus &&
        matchesLeadType &&
        matchesProgram &&
        matchesSource &&
        matchesOwner &&
        matchesTeacher &&
        matchesFollowUp &&
        matchesDateFrom &&
        matchesDateTo
      );
    });
  }, [
    dateFrom,
    dateTo,
    followUpToday,
    leadTypeFilter,
    leads,
    ownerFilter,
    programFilter,
    search,
    sourceFilter,
    statusFilter,
    teacherFilter,
  ]);

  const sortedLeads = useMemo(() => {
    return [...filteredLeads].sort((first, second) => {
      if (sortBy === 'created_asc') {
        return new Date(first.created_at).getTime() - new Date(second.created_at).getTime();
      }

      if (sortBy === 'follow_up_asc') {
        const firstTime = first.next_follow_up_at
          ? new Date(first.next_follow_up_at).getTime()
          : Number.MAX_SAFE_INTEGER;
        const secondTime = second.next_follow_up_at
          ? new Date(second.next_follow_up_at).getTime()
          : Number.MAX_SAFE_INTEGER;
        return firstTime - secondTime;
      }

      if (sortBy === 'name_asc') {
        return first.full_name.localeCompare(second.full_name);
      }

      if (sortBy === 'status_asc') {
        return statusLabels[first.status].localeCompare(statusLabels[second.status]);
      }

      return new Date(second.created_at).getTime() - new Date(first.created_at).getTime();
    });
  }, [filteredLeads, sortBy]);

  const totalPages = Math.max(1, Math.ceil(sortedLeads.length / pageSize));
  const paginatedLeads = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedLeads.slice(start, start + pageSize);
  }, [currentPage, pageSize, sortedLeads]);
  const tableStart = sortedLeads.length ? (currentPage - 1) * pageSize + 1 : 0;
  const tableEnd = Math.min(currentPage * pageSize, sortedLeads.length);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    dateFrom,
    dateTo,
    followUpToday,
    leadTypeFilter,
    ownerFilter,
    pageSize,
    programFilter,
    search,
    sortBy,
    sourceFilter,
    statusFilter,
    teacherFilter,
  ]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  async function handleStatusChange(lead: LeadRecord, status: LeadStatus) {
    if (usingMockFallback) {
      setLeads((current) => current.map((item) => (item.id === lead.id ? { ...item, status } : item)));
      setToast({ type: 'success', message: 'Lead status updated locally.' });
      return;
    }

    await updateLeadStatus(lead.id, status, lead.status);
    setToast({ type: 'success', message: 'Lead status updated.' });
    await loadLeads();
  }

  async function handlePipelineMove(lead: LeadRecord, status: LeadStatus) {
    if (!canDragLeads || lead.status === status) {
      return;
    }

    if (status === 'enrolled' && !lead.converted_student_id) {
      setToast({ type: 'error', message: 'Convert this lead to a student before marking it as enrolled.' });
      return;
    }

    if (lead.lead_type === 'teacher_training' && !teacherTrainingStatuses.includes(status)) {
      setToast({ type: 'error', message: 'Teacher training leads follow a separate review flow.' });
      return;
    }

    if (
      (lead.lead_type || 'student') === 'student' &&
      status !== 'enrolled' &&
      !studentPipelineStatuses.includes(status)
    ) {
      setToast({ type: 'error', message: 'This status is not available for student leads.' });
      return;
    }

    const previousLeads = leads;
    const oldStatus = lead.status;
    const movedLead = { ...lead, status, updated_at: new Date().toISOString() };

    setLeads((current) => current.map((item) => (item.id === lead.id ? movedLead : item)));
    if (selectedLead?.id === lead.id) {
      setSelectedLead(movedLead);
    }

    try {
      if (!usingMockFallback) {
        const updated = await updateLeadStatus(lead.id, status, oldStatus);
        setLeads((current) => current.map((item) => (item.id === lead.id ? { ...item, ...updated } : item)));
        if (selectedLead?.id === lead.id) {
          setSelectedLead((current) => (current ? { ...current, ...updated } : current));
        }
      }

      setToast({ type: 'success', message: `Lead moved to ${statusLabels[status]}.` });
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Lead drag status update failed:', error);
      }

      setLeads(previousLeads);
      if (selectedLead?.id === lead.id) {
        setSelectedLead(previousLeads.find((item) => item.id === lead.id) || lead);
      }
      setToast({ type: 'error', message: 'Could not update lead status. Please try again.' });
    }
  }

  async function handleFollowUpSave(dateTime: string, note: string) {
    if (!followUpLead) return;

    if (usingMockFallback) {
      setLeads((current) =>
        current.map((lead) =>
          lead.id === followUpLead.id
            ? {
                ...lead,
                next_follow_up_at: new Date(dateTime).toISOString(),
                notes: [lead.notes, note].filter(Boolean).join('\n\n'),
              }
            : lead,
        ),
      );
    } else {
      await addLeadFollowUp(followUpLead.id, new Date(dateTime).toISOString(), note || 'Follow-up added.');
    }

    setFollowUpLead(null);
    setToast({ type: 'success', message: 'Follow-up added.' });
    await loadLeads();
  }

  async function handleAddNote(note: string) {
    if (!selectedLead) return;

    if (!usingMockFallback) {
      await addLeadNote(selectedLead.id, note);
      const updated = await fetchLeadActivity(selectedLead.id);
      setActivities(updated);
      await loadLeads();
    }

    setSelectedLead((current) =>
      current ? { ...current, notes: [current.notes, note].filter(Boolean).join('\n\n') } : current,
    );
    setToast({ type: 'success', message: 'Lead note added.' });
  }

  async function handleClassify() {
    if (!classifyLead || classifying) return;
    setClassifying(true);
    try {
      await setLeadClassification(classifyLead.id, !classifyLead.is_internal, classifyReason);
      setToast({ type: 'success', message: classifyLead.is_internal ? t('Lead marked as a regular lead.') : t('Lead marked as Internal/Test.') });
      setClassifyLead(null);
      setClassifyReason('');
      setClassifyConfirmed(false);
      await loadLeads();
      reloadKpis();
    } catch (error) {
      setToast({ type: 'error', message: t(toAcademyError(error).message) });
    } finally {
      setClassifying(false);
    }
  }

  async function handleMarkLost() {
    if (!lostLead) return;

    if (!lostReason.trim()) {
      setToast({ type: 'error', message: 'Add a lost reason before closing the lead.' });
      return;
    }

    if (usingMockFallback) {
      setLeads((current) =>
        current.map((lead) =>
          lead.id === lostLead.id
            ? { ...lead, status: 'lost', lost_reason: lostReason.trim(), updated_at: new Date().toISOString() }
            : lead,
        ),
      );
      setToast({ type: 'success', message: 'Lead marked lost locally.' });
    } else {
      await updateLead(lostLead.id, { status: 'lost', lost_reason: lostReason.trim() });
      setToast({ type: 'success', message: 'Lead marked lost.' });
      await loadLeads();
    }

    setLostLead(null);
    setLostReason('');
  }

  const tableColumns: Array<DataTableColumn<LeadRecord>> = [
    {
      header: t('Lead'),
      accessor: (row) => (
        <CompactCell secondary={row.country || t('Country not set')}>
          <strong>{row.full_name}</strong>
          <LeadSignals lead={row} signal={signals.get(row.id)} />
        </CompactCell>
      ),
    },
    {
      header: t('Contact'),
      accessor: (row) => <CompactCell primary={row.whatsapp || '-'} secondary={sourceLabel(row.source || 'website')} />,
    },
    {
      header: t('Program'),
      accessor: (row) => (
        <CompactCell
          secondary={
            row.form_type === 'teacher_training'
              ? t('Teacher Training form')
              : row.form_type === 'free_trial'
                ? t('Free Trial form')
                : row.form_type || undefined
          }
        >
          <strong>{row.programName ? programLabel(row.program_id, row.programName) : '-'}</strong>
          <LeadTypeBadge type={row.lead_type} />
        </CompactCell>
      ),
    },
    {
      header: t('Acquisition'),
      accessor: (row) => {
        const acquisition = getLeadAcquisition(row);

        return (
          <CompactCell
            primary={sourceLabel(acquisition.primary)}
            secondary={acquisition.secondary}
            tertiary={acquisition.tertiary ? `Ad: ${acquisition.tertiary}` : null}
          />
        );
      },
    },
    { header: t('Status'), accessor: (row) => <LeadStatusBadge status={row.status} /> },
    {
      header: t('Assignment'),
      accessor: (row) => (
        <CompactCell
          primary={row.assigned_to ? row.assignedOwnerName || t('Assigned owner') : t('Unassigned')}
          secondary={row.lead_type === 'teacher_training' ? t('Reviewer') : (row.assignedTeacherName ? t(row.assignedTeacherName) : t('No teacher'))}
        />
      ),
    },
    {
      header: t('Dates'),
      accessor: (row) => (
        <CompactCell
          primary={formatDate(row.next_follow_up_at, locale)}
          secondary={t('Created {{date}}', { date: formatDate(row.created_at, locale) })}
        />
      ),
    },
    {
      header: t('Actions'),
      accessor: (row) => (
        <LeadActions
          lead={row}
          onDetails={() => openLead(row, 'view')}
          onEdit={() => openLead(row, 'edit')}
          onStatus={(status) => handleStatusChange(row, status)}
          onOwner={() => {
            setOwnerLead(row);
            setSelectedOwnerId(row.assigned_to || owners[0]?.id || '');
          }}
          onTeacher={() => {
            setTeacherLead(row);
            setSelectedTeacherId(row.assigned_teacher_id || teachers[0]?.id || '');
          }}
          onTrial={() => setTrialLead(row)}
          onFollowUp={() => setFollowUpLead(row)}
          onLost={() => setLostLead(row)}
          onConvert={() => setConvertLead(row)}
          onClassify={canClassifyLeads ? () => { setClassifyLead(row); setClassifyReason(''); setClassifyConfirmed(false); } : undefined}
        />
      ),
    },
  ];

  async function handleAddLead(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);

    await createLead({
      full_name: String(formData.get('full_name') || ''),
      whatsapp: String(formData.get('whatsapp') || ''),
      country: String(formData.get('country') || ''),
      program_id: String(formData.get('program_id') || '') || undefined,
      program_name: String(formData.get('program_name') || '') || undefined,
      source: 'dashboard',
      form_type: String(formData.get('lead_type') || '') === 'teacher_training' ? 'teacher_training' : 'manual',
      lead_type: String(formData.get('lead_type') || '') === 'teacher_training' ? 'teacher_training' : 'student',
      preferred_time: String(formData.get('preferred_time') || ''),
      message: String(formData.get('message') || ''),
    });
    setAddLeadOpen(false);
    setToast({ type: 'success', message: 'Lead added successfully.' });
    await loadLeads();
  }

  return (
    <div className="dashboard-page dashboard-page--leads">
      <Toast toast={toast} onClose={() => setToast(null)} />
      <DashboardPageHeader
        eyebrow={t('LEADS CRM')}
        title={t('Admissions Pipeline')}
        subtitle={t('Track new inquiries, parent follow-ups, sources, trial readiness, and enrollment progress.')}
        action={
          <div className="dashboard-page-actions">
            <ActionButton variant="copper" onClick={() => setAddLeadOpen(true)}>
              <Icon name="plus" size={18} /> {t('Add Lead')}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => exportLeadRows(sortedLeads)}>
              <Icon name="download" size={18} /> {t('Export Leads')}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => { loadLeads(); reloadKpis(); }}>
              <Icon name="shieldCheck" size={18} /> {t('Refresh')}
            </ActionButton>
          </div>
        }
      />

      <div className="dashboard-stats-grid dashboard-stats-grid--leads">
        {[...ADMISSIONS_STUDENT_KPIS, ...ADMISSIONS_TRAINING_KPIS].map((id) => (
          <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} periodLabel={t('This month (Cairo)')} />
        ))}
      </div>

      <SectionCard className="dashboard-card--lead-workspace">
        <div className="lead-toolbar">
          <FilterBar search={search} onSearchChange={setSearch}>
            <label>
              <span>{t('Status')}</span>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value as LeadStatus | 'all')}
              >
                {statusOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('Lead Type')}</span>
              <select
                value={leadTypeFilter}
                onChange={(event) => setLeadTypeFilter(event.target.value as LeadType | 'all')}
              >
                <option value="all">{t('All lead types')}</option>
                <option value="student">{t('Student')}</option>
                <option value="teacher_training">{t('Teacher Training')}</option>
              </select>
            </label>
            <ProgramSelect label={t('Program')} value={programFilter} onChange={setProgramFilter} includeAllOption />
            <label>
              <span>{t('Source')}</span>
              <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
                <option value="all">{t('All sources')}</option>
                {sources.map((source) => (
                  <option key={source} value={source}>
                    {sourceLabel(source)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('Owner')}</span>
              <select value={ownerFilter} onChange={(event) => setOwnerFilter(event.target.value)}>
                <option value="all">{t('All owners')}</option>
                {owners.map((owner) => (
                  <option key={owner.id} value={owner.id}>
                    {owner.full_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('Teacher')}</span>
              <select value={teacherFilter} onChange={(event) => setTeacherFilter(event.target.value)}>
                <option value="all">{t('All teachers')}</option>
                {teachers.map((teacher) => (
                  <option key={teacher.id} value={teacher.id}>
                    {teacher.full_name}
                  </option>
                ))}
              </select>
            </label>
          </FilterBar>
          <div className="lead-toolbar__bottom">
            <label className="dashboard-check-filter">
              <input
                type="checkbox"
                checked={followUpToday}
                onChange={(event) => setFollowUpToday(event.target.checked)}
              />{' '}
              {t('Follow-up due or overdue')}
            </label>
            <div className="lead-date-range">
              <label>
                <span>{t('From')}</span>
                <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
              </label>
              <label>
                <span>{t('To')}</span>
                <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
              </label>
            </div>
            <div className="dashboard-view-toggle">
              <button className={view === 'table' ? 'is-active' : ''} type="button" onClick={() => setView('table')}>
                {t('Table')}
              </button>
              <button
                className={view === 'pipeline' ? 'is-active' : ''}
                type="button"
                onClick={() => setView('pipeline')}
              >
                {t('Pipeline')}
              </button>
            </div>
          </div>
        </div>

        {loading && <DashboardSkeleton cards={4} rows={7} label={t('Loading admissions pipeline')} />}
        {!loading && loadError && (
          <div className="dashboard-inline-error" role="alert">
            {t('Live leads could not be loaded. No lead records are displayed.')} {loadError}{' '}
            <button type="button" className="dashboard-stat__retry" onClick={loadLeads}>{t('Retry')}</button>
          </div>
        )}
        {!loading && signalsError && (
          <p className="dashboard-list-note" role="status">{t('Duplicate and trial indicators could not be loaded. The lead list is complete.')}</p>
        )}
        {!loading && !loadError && filteredLeads.length === 0 && (
          <EmptyState
            title={t('No leads found')}
            description={t('New website form submissions and manually added leads will appear here.')}
          />
        )}
        {!loading && filteredLeads.length > 0 && view === 'pipeline' && (
          <LeadKanbanBoard
            leads={filteredLeads}
            canDrag={canDragLeads}
            onMoveLead={handlePipelineMove}
            onOpenLead={openLead}
            onQuickStatus={(lead) => handleStatusChange(lead, lead.status === 'new' ? 'contacted' : 'follow_up_later')}
          />
        )}
        {!loading && filteredLeads.length > 0 && view === 'table' && (
          <>
            <div className="lead-table-operations">
              <div>
                <strong>{t('{{count}} leads', { count: sortedLeads.length })}</strong>
                <span>{t('Showing {{start}}-{{end}}', { start: tableStart, end: tableEnd })}</span>
              </div>
              <label>
                {t('Sort')}
                <select value={sortBy} onChange={(event) => setSortBy(event.target.value as LeadsSortKey)}>
                  <option value="created_desc">{t('Newest first')}</option>
                  <option value="created_asc">{t('Oldest first')}</option>
                  <option value="follow_up_asc">{t('Follow-up due')}</option>
                  <option value="name_asc">{t('Name A-Z')}</option>
                  <option value="status_asc">{t('Status A-Z')}</option>
                </select>
              </label>
              <label>
                {t('Rows')}
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                  {pageSizeOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <DataTable
              className="lead-crm-table-wrap"
              tableClassName="lead-crm-table"
              columns={tableColumns}
              rows={paginatedLeads}
              getRowKey={(row) => row.id}
            />
            <div className="lead-table-pagination">
              <ActionButton
                variant="secondary"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
              >
                {t('Previous')}
              </ActionButton>
              <span>{t('Page {{current}} of {{total}}', { current: currentPage, total: totalPages })}</span>
              <ActionButton
                variant="secondary"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
              >
                {t('Next')}
              </ActionButton>
            </div>
          </>
        )}
      </SectionCard>

      {selectedLead && (
        <LeadDetailDrawer
          lead={selectedLead}
          activities={activities}
          mode={drawerMode}
          programs={programs}
          owners={owners}
          teachers={teachers}
          saving={savingLead}
          onClose={() => setSelectedLead(null)}
          onEdit={() => setDrawerMode('edit')}
          onSave={handleLeadSave}
          onAddFollowUp={() => setFollowUpLead(selectedLead)}
          onAssignOwner={() => {
            setOwnerLead(selectedLead);
            setSelectedOwnerId(selectedLead.assigned_to || owners[0]?.id || '');
          }}
          onAssignTeacher={() => {
            setTeacherLead(selectedLead);
            setSelectedTeacherId(selectedLead.assigned_teacher_id || teachers[0]?.id || '');
          }}
          onScheduleTrial={() => setTrialLead(selectedLead)}
          onAddNote={handleAddNote}
          onMarkLost={() => setLostLead(selectedLead)}
          onConvert={(trialId) => {
            setConvertTrialId(trialId || null);
            setConvertLead(selectedLead);
          }}
          opsRefreshKey={opsRefreshKey}
          onNotify={(message, type = 'info') => setToast({ type, message })}
        />
      )}

      {teacherLead && (
        <AssignTeacherModal
          lead={teacherLead}
          teachers={teachers}
          selectedTeacherId={selectedTeacherId}
          onSelectTeacher={setSelectedTeacherId}
          onClose={() => setTeacherLead(null)}
          onSave={async () => {
            await assignLeadTeacher(teacherLead.id, selectedTeacherId);
            setTeacherLead(null);
            setToast({ type: 'success', message: t('Teacher assigned.') });
            await loadLeads();
          }}
        />
      )}
      {followUpLead && (
        <FollowUpModal lead={followUpLead} onClose={() => setFollowUpLead(null)} onSave={handleFollowUpSave} />
      )}
      {trialLead && (
        <BookingWizard
          mode="trial"
          leadId={trialLead.id}
          onClose={() => {
            setTrialLead(null);
            setOpsRefreshKey((key) => key + 1);
            void loadLeads();
          }}
          onDone={async (result) => {
            setTrialLead(null);
            setToast({ type: 'success', message: t(result.created ? 'Free trial booked.' : 'This booking already exists. Nothing was duplicated.') });
            setOpsRefreshKey((key) => key + 1);
            await loadLeads();
          }}
        />
      )}
      {convertLead && (
        <EnrollLearnerModal
          lead={convertLead}
          trialId={convertTrialId}
          onClose={() => {
            setConvertLead(null);
            setConvertTrialId(null);
          }}
          onEnrolled={async (result) => {
            setToast({ type: 'success', message: t(result.created ? 'Learner enrolled.' : 'This lead is already enrolled. No second student record was created.') });
            setOpsRefreshKey((key) => key + 1);
            await loadLeads();
          }}
        />
      )}

      {ownerLead && (
        <div
          className="dashboard-modal"
          role="dialog"
          aria-modal="true"
          aria-label={t('Assign owner to {{name}}', { name: ownerLead.full_name })}
        >
          <div className="dashboard-modal__panel dashboard-modal__panel--small">
            <div className="dashboard-card__header">
              <div>
                <h2>{t('Assign Owner')}</h2>
                <p>{ownerLead.full_name}</p>
              </div>
            </div>
            <div className="dashboard-form">
              <label>
                <span>{t('Admissions owner')}</span>
                <select value={selectedOwnerId} onChange={(event) => setSelectedOwnerId(event.target.value)}>
                  {owners.map((owner) => (
                    <option key={owner.id} value={owner.id}>
                      {owner.full_name} - {owner.role}
                    </option>
                  ))}
                </select>
              </label>
              <div className="dashboard-form-actions">
                <ActionButton
                  variant="copper"
                  onClick={async () => {
                    await assignLeadOwner(ownerLead.id, selectedOwnerId);
                    setOwnerLead(null);
                    setToast({ type: 'success', message: t('Owner assigned.') });
                    await loadLeads();
                  }}
                >
                  {t('Save Owner')}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => setOwnerLead(null)}>
                  <DashboardText>Cancel</DashboardText>
                </ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {classifyLead && (
        <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={classifyLead.is_internal ? t('Mark as regular lead') : t('Mark as Internal/Test')}>
          <div className="dashboard-modal__panel dashboard-modal__panel--small">
            <div className="dashboard-card__header">
              <div>
                <h2>{classifyLead.is_internal ? t('Mark as regular lead') : t('Mark as Internal/Test')}</h2>
                <p>
                  {classifyLead.is_internal
                    ? t('This lead will count again in admissions and conversion KPIs.')
                    : t('This lead and its trials will be left out of admissions and conversion KPIs. The record, its history and any payments stay unchanged. Other leads with the same contact are not affected.')}
                </p>
              </div>
            </div>
            <div className="dashboard-form">
              <label>
                <span>{t('Reason (required)')}</span>
                <textarea
                  rows={3}
                  value={classifyReason}
                  onChange={(event) => setClassifyReason(event.target.value)}
                  placeholder={t('For example: staff booking used to test the website form')}
                />
              </label>
              <label className="dashboard-check-filter">
                <input type="checkbox" checked={classifyConfirmed} onChange={(event) => setClassifyConfirmed(event.target.checked)} />{' '}
                {t('I confirm this change for {{name}}', { name: classifyLead.full_name })}
              </label>
              <div className="dashboard-form-actions">
                <ActionButton variant="copper" onClick={handleClassify} disabled={!classifyConfirmed || classifyReason.trim().length < 10 || classifying}>
                  {classifying ? t('Saving…') : t('Confirm')}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => { setClassifyLead(null); setClassifyReason(''); setClassifyConfirmed(false); }}>
                  <DashboardText>Cancel</DashboardText>
                </ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {lostLead && (
        <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Mark {{name}} lost', { name: lostLead.full_name })}>
          <div className="dashboard-modal__panel dashboard-modal__panel--small">
            <div className="dashboard-card__header">
              <div>
                <h2>{t('Mark Lost')}</h2>
                <p>{t('This closes the lead without enrollment.')}</p>
              </div>
            </div>
            <div className="dashboard-form">
              <label>
                <span>{t('Lost reason')}</span>
                <textarea
                  rows={3}
                  value={lostReason}
                  onChange={(event) => setLostReason(event.target.value)}
                  placeholder={t('Budget, timing, no response, chose another academy...')}
                />
              </label>
              <div className="dashboard-form-actions">
                <ActionButton variant="danger" onClick={handleMarkLost}>
                  {t('Confirm Mark Lost')}
                </ActionButton>
                <ActionButton
                  variant="secondary"
                  onClick={() => {
                    setLostLead(null);
                    setLostReason('');
                  }}
                >
                  <DashboardText>Cancel</DashboardText>
                </ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {addLeadOpen && (
        <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Add Lead')}>
          <div className="dashboard-modal__panel">
            <div className="dashboard-card__header">
              <div>
                <h2>{t('Add Lead')}</h2>
                <p>{t('Create a manual admissions lead.')}</p>
              </div>
              <ActionButton variant="ghost" onClick={() => setAddLeadOpen(false)}>
                <DashboardText>Close</DashboardText>
              </ActionButton>
            </div>
            <form className="dashboard-form" onSubmit={handleAddLead}>
              <label>
                <span>{t('Full name')}</span>
                <input name="full_name" required />
              </label>
              <label>
                <span><DashboardText>WhatsApp</DashboardText></span>
                <input name="whatsapp" />
              </label>
              <label>
                <span>{t('Country')}</span>
                <input name="country" />
              </label>
              <label>
                <span>{t('Lead type')}</span>
                <select name="lead_type" defaultValue="student">
                  <option value="student">{t('Student free trial')}</option>
                  <option value="teacher_training">{t('Teacher training')}</option>
                </select>
              </label>
              <ProgramSelect label={t('Program')} name="program_id" />
              <label>
                <span>{t('Program name fallback')}</span>
                <input name="program_name" placeholder={t('Used if no program is selected')} />
              </label>
              <label>
                <span>{t('Preferred time')}</span>
                <input name="preferred_time" />
              </label>
              <label>
                <span>{t('Message')}</span>
                <textarea name="message" rows={3} />
              </label>
              <div className="dashboard-form-actions">
                <ActionButton variant="copper" type="submit">
                  {t('Create Lead')}
                </ActionButton>
                <ActionButton variant="secondary" type="button" onClick={() => setAddLeadOpen(false)}>
                  <DashboardText>Cancel</DashboardText>
                </ActionButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

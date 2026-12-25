import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { currentLanguage } from '../i18n/format';
import { translate } from '../i18n/translate';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import { type DashboardMenuAction, type DashboardPrimaryAction } from '../components/DashboardActionMenu';
import DashboardDrawer from '../components/DashboardDrawer';
import DashboardPageHeader from '../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import FilterBar from '../components/FilterBar';
import ProgramSelect from '../components/ProgramSelect';
import SectionCard from '../components/SectionCard';
import KpiCard from '../components/KpiCard';
import KpiReports from './KpiReports';
import { PAYMENTS_KPIS } from '../kpi/definitions';
import { useDashboardKpis } from '../kpi/useDashboardKpis';
import { countTableRows } from '../services/kpiService';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import EnrollLearnerModal, { type EnrollLead } from '../components/academy/EnrollLearnerModal';
import TeacherSetupStatus from '../components/scheduling/TeacherSetupStatus';
import TrialDecisionModal from '../components/academy/TrialDecisionModal';
import { fetchLeadById } from '../services/leadsService';
import {
  fetchStudentActionLookups,
  type StudentActionTeacher,
  type StudentProgramOption,
} from '../services/studentsService';
import { usePrograms } from '../../shared/services/programsService';
import {
  assignTrialTeacher,
  cancelClassOccurrence,
  createAdminMessage,
  fetchAcademySettingsRows,
  fetchAdminAttendanceRows,
  fetchAdminClassRows,
  fetchAdminPaymentRows,
  fetchAdminTrialRows,
  markAttendanceFollowUpDone,
  openPaymentReceipt,
  rescheduleClassOccurrence,
  rescheduleTrial,
  reviewAttendance,
  saveAcademySetting,
  saveAdminHomework,
  saveAdminPayment,
  updatePaymentStatus,
  updateTrialOutcome,
  upsertProgram,
} from '../services/adminOperationsService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { createActionsColumn, statusColumn } from './shared/adminColumns';
import { isUuid, statusTone, type AdminActionType, type GenericRow } from './shared/adminRows';

type AdminSection =
  | 'leads'
  | 'free-trials'
  | 'classes'
  | 'attendance'
  | 'payments'
  | 'reports'
  | 'settings';

type DetailAction = {
  label: string;
  tone?: 'primary' | 'danger' | 'secondary';
  onClick?: () => void;
};

type DrawerContent = {
  title: string;
  subtitle: string;
  sections: Array<{
    title: string;
    items: Array<{ label: string; value: ReactNode }>;
  }>;
  actions: DetailAction[];
};

// Lists capped at 250 rows by their loaders; the page shows "N of total" from an exact count.
const cappedSectionTables: Partial<Record<AdminSection, string>> = { classes: 'classes', attendance: 'attendance', payments: 'payments' };
const CAPPED_LIST_SIZE = 250;
// PostgREST returns at most 1000 rows per request; other lists say so if they reach it.
const IMPLICIT_ROW_LIMIT = 1000;

function PaymentStatusCards() {
  const { state, reload } = useDashboardKpis();
  return (
    <div className="dashboard-stats-grid">
      {PAYMENTS_KPIS.map((id) => <KpiCard key={id} id={id} state={state} onRetry={reload} />)}
    </div>
  );
}
const settingsTabs = ['Academy Info', 'Programs', 'Roles & Permissions', 'Notifications', 'Payment Settings', 'Schedule Defaults', 'Integrations', 'Security'] as const;

function rowMatches(row: GenericRow, search: string) {
  const query = search.trim().toLowerCase();

  if (!query) {
    return true;
  }

  return Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(query));
}

function csvEscape(value: unknown) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportRows(section: AdminSection, rows: GenericRow[]) {
  const keys = Array.from(new Set(rows.flatMap((row) => Object.keys(row)))).filter((key) => key !== 'actions');
  const csv = [
    keys.join(','),
    ...rows.map((row) => keys.map((key) => csvEscape(row[key])).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `musliman-${section}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function DetailDrawer({
  content,
  onClose,
}: {
  content: DrawerContent;
  onClose: () => void;
}) {
  const { t } = useDashboardLanguage();
  return (
    <div className="lead-drawer admin-detail-drawer" role="dialog" aria-modal="true" aria-label={content.title}>
      <button type="button" className="lead-drawer__backdrop" aria-label={t('Close details')} onClick={onClose} />
      <aside className="lead-drawer__panel">
        <div className="lead-drawer__header">
          <div>
            <span className="dashboard-eyebrow"><DashboardText>ADMIN DETAILS</DashboardText></span>
            <h2>{content.title}</h2>
            <p>{t(content.subtitle)}</p>
          </div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close details')} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>

        {content.sections.map((section) => (
          <section className="lead-drawer__section" key={section.title}>
            <h3>{t(section.title)}</h3>
            <div className="lead-summary-grid">
              {section.items.map((item) => (
                <span key={item.label}>
                  {t(item.label)}
                  <strong>{typeof item.value === 'string' ? t(item.value) : item.value}</strong>
                </span>
              ))}
            </div>
          </section>
        ))}

        <div className="lead-drawer__footer">
          {content.actions.map((action) => (
            <ActionButton
              key={action.label}
              variant={action.tone === 'danger' ? 'danger' : action.tone === 'secondary' ? 'secondary' : 'copper'}
              onClick={action.onClick || onClose}
            >
              {action.label}
            </ActionButton>
          ))}
        </div>
      </aside>
    </div>
  );
}

// Class title in the dashboard language ("Quran Reading with <student>"); className stays English for search and export.
// Without an assigned student the title is the program name only; the Students column flags the missing student.
function classTitle(row: GenericRow) {
  if (!row.classProgram) return String(row.className || '');
  const language = currentLanguage();
  if (!row.classStudent) return translate(language, String(row.classProgram));
  return translate(language, '{{program}} with {{student}}', {
    program: translate(language, String(row.classProgram)),
    student: translate(language, String(row.classStudent || '')),
  });
}

function BasicTable({
  rows,
  columns,
  statusFilter,
  onStatusFilterChange,
  enableProgramFilter = false,
}: {
  rows: GenericRow[];
  columns: Array<DataTableColumn<GenericRow>>;
  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  enableProgramFilter?: boolean;
}) {
  const { t, language } = useDashboardLanguage();
  const [search, setSearch] = useState('');
  const [programFilter, setProgramFilter] = useState('all');
  const { programs: filterPrograms } = usePrograms();
  const statuses = useMemo(() => Array.from(new Set(rows.map((row) => String(row.status || '')).filter(Boolean))), [rows]);
  const selectedProgramName = filterPrograms.find((program) => program.id === programFilter)?.name || '';
  const filteredRows = useMemo(() => rows.filter((row) => {
    const matchesStatus = statusFilter === 'all' || String(row.status || '').toLowerCase() === statusFilter;
    const matchesProgram = !enableProgramFilter
      || programFilter === 'all'
      || row.programId === programFilter
      || row.program_id === programFilter
      || row.program === selectedProgramName
      || row.programName === selectedProgramName;
    return matchesStatus && matchesProgram && rowMatches(row, search);
  }), [enableProgramFilter, programFilter, rows, search, selectedProgramName, statusFilter]);

  // Same wording as StatusBadge: the label as written, else the normalised status key ("teacher_absent").
  const statusOptionLabel = (status: string) => {
    const normalized = status.toLowerCase().replace(/_/g, ' ');
    const text = t(status) !== status ? t(status) : t(normalized);
    return language === 'en' && text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  };

  return (
    <>
      <FilterBar search={search} onSearchChange={setSearch}>
        <label>
          <span><DashboardText>Status</DashboardText></span>
          <select value={statusFilter} onChange={(event) => onStatusFilterChange(event.target.value)}>
            <option value="all"><DashboardText>All statuses</DashboardText></option>
            {statuses.map((status) => (
              <option key={status} value={status.toLowerCase()}>{statusOptionLabel(status)}</option>
            ))}
          </select>
        </label>
        {enableProgramFilter && <ProgramSelect label="Program" value={programFilter} onChange={setProgramFilter} includeAllOption />}
      </FilterBar>
      {filteredRows.length > 0 ? (
        <DataTable columns={columns} rows={filteredRows} getRowKey={(row, index) => String(row.id || Object.values(row)[0] || index)} />
      ) : (
        <EmptyState title="No matching records" description="Adjust filters or create the next academy record from the related workflow." />
      )}
    </>
  );
}


function buildRows(section: AdminSection, operationRows: GenericRow[] | null): GenericRow[] {
  if (['free-trials', 'classes', 'attendance', 'payments', 'reports', 'settings'].includes(section)) {
    return operationRows || [];
  }

  return [];
}

function getDrawerContent(section: AdminSection, row: GenericRow, notify: (message: string, type?: ToastMessage['type']) => void, navigate: (path: string) => void): DrawerContent {
  if (section === 'free-trials') {
    return {
      title: String(row.student),
      subtitle: 'Trial coordination, assignment, teacher feedback, and conversion readiness.',
      sections: [
        { title: 'Trial Details', items: [
          { label: 'Lead', value: row.lead },
          { label: 'Parent WhatsApp', value: row.whatsapp },
          { label: 'Program', value: row.program },
          { label: 'Date/time', value: row.dateTime },
          { label: 'Assigned teacher', value: row.teacher },
          { label: 'Meeting link', value: row.meetingLink },
        ] },
        { title: 'Conversion Readiness', items: [
          { label: 'Trial status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
          { label: 'Teacher feedback', value: 'Pending after trial' },
          { label: 'Recommended level', value: row.recommendedLevel },
          { label: 'Result', value: row.result },
        ] },
      ],
      actions: [
        { label: 'Open Leads CRM', onClick: () => navigate('/dashboard/admin/leads') },
        { label: 'View Feedback', tone: 'secondary' },
      ],
    };
  }

  if (section === 'classes') {
    return {
      title: classTitle(row),
      subtitle: 'Class schedule, meeting link, lesson notes, homework, attendance, and report status.',
      sections: [
        { title: 'Class Details', items: [
          { label: 'Date/time', value: row.time },
          { label: 'Teacher', value: row.teacher },
          { label: 'Students', value: row.students },
          { label: 'Meeting link', value: row.meeting },
          { label: 'Class status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
        ] },
        { title: 'Teacher Operations', items: [
          { label: 'Attendance submitted?', value: row.attendanceSubmitted },
          { label: 'Homework set?', value: row.homeworkSet },
          { label: 'Teacher report submitted?', value: row.reportSubmitted || 'Not recorded' },
          { label: 'Lesson covered', value: row.lesson },
          { label: 'Reschedule history', value: 'No recent changes' },
        ] },
      ],
      actions: [
        { label: 'Open Meeting', onClick: () => row.meeting && row.meeting !== 'Pending' ? window.open(String(row.meeting), '_blank', 'noopener,noreferrer') : notify('Meeting link is not available.', 'info') },
        { label: 'View Attendance', tone: 'secondary', onClick: () => navigate('/dashboard/admin/attendance') },
      ],
    };
  }

  if (section === 'attendance') {
    return {
      title: String(row.student),
      subtitle: 'Attendance record, teacher submission, notes, and parent follow-up.',
      sections: [
        { title: 'Attendance Record', items: [
          { label: 'Student', value: row.student },
          { label: 'Class', value: classTitle(row) },
          { label: 'Teacher', value: row.teacher },
          { label: 'Status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
          { label: 'Notes', value: row.notes },
        ] },
        { title: 'Submission', items: [
          { label: 'Submitted by', value: row.submittedBy },
          { label: 'Submitted at', value: row.submittedAt },
          { label: 'Parent follow-up required', value: row.status === 'absent' || row.status === 'late' ? 'Yes' : 'No' },
        ] },
      ],
      actions: [
        { label: 'Use Row Actions to Review', onClick: () => notify('Use the attendance row actions to confirm, request correction, or mark follow-up done.', 'info') },
        { label: 'View Student', tone: 'secondary', onClick: () => navigate('/dashboard/admin/students') },
      ],
    };
  }

  if (section === 'payments') {
    const isPaid = row.status === 'paid';
    return {
      title: String(row.student),
      subtitle: 'Package, payment collection, invoice, receipt, and next due details.',
      sections: [
        { title: 'Payment Details', items: [
          { label: 'Program', value: row.program },
          { label: 'Package', value: row.packageName },
          { label: 'Amount', value: row.amount },
          { label: 'Currency', value: row.currency },
          { label: 'Status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
        ] },
        { title: 'Billing', items: [
          { label: 'Paid date', value: row.paidDate },
          { label: 'Next due', value: row.nextDue },
          { label: 'Remaining sessions', value: row.remainingSessions },
        ] },
      ],
      actions: [
        { label: isPaid ? 'View Receipt' : 'Record Payment', onClick: () => navigate('/dashboard/admin/payments') },
        { label: row.status === 'overdue' ? 'Contact Parent' : 'View Invoice', tone: 'secondary', onClick: () => navigate('/dashboard/admin/payments') },
      ],
    };
  }

  if (section === 'reports') {
    return {
      title: String(row.report),
      subtitle: 'Academy health report across admissions, academics, attendance, teachers, or finance.',
      sections: [
        { title: 'Report Summary', items: [
          { label: 'Category', value: row.category },
          { label: 'Owner', value: row.owner },
          { label: 'Period', value: row.period },
          { label: 'Status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
          { label: 'Metric', value: row.metric },
          { label: 'Export', value: row.exportFormat },
        ] },
      ],
      actions: [
        { label: 'Export Report', tone: 'secondary', onClick: () => exportRows('reports', [row]) },
      ],
    };
  }

  if (section === 'settings') {
    return {
      title: String(row.area),
      subtitle: 'Role permission defaults and dashboard access rules.',
      sections: [
        { title: 'Permission Matrix', items: [
          { label: 'Super Admin', value: row.superAdmin ? 'Enabled' : 'Disabled' },
          { label: 'Admin', value: row.admin ? 'Enabled' : 'Disabled' },
          { label: 'Teacher', value: row.teacher ? 'Enabled' : 'Disabled' },
          { label: 'Student', value: row.student ? 'Enabled' : 'Disabled' },
          { label: 'Finance', value: row.finance ? 'Enabled' : 'Disabled' },
        ] },
      ],
      actions: [
        { label: 'Export Permissions', tone: 'secondary', onClick: () => exportRows('settings', [row]) },
      ],
    };
  }

  return {
    title: String(row.report || row.area || 'Details'),
    subtitle: 'Operational dashboard details.',
    sections: [
      { title: 'Summary', items: Object.entries(row).filter(([key]) => key !== 'id').slice(0, 8).map(([key, value]) => ({ label: key, value: String(value) })) },
    ],
    actions: [],
  };
}

function reportActionLabel(row: GenericRow) {
  return row.status === 'scheduled' ? 'View Scheduled Report' : 'View Report';
}

function paymentActionLabel(row: GenericRow) {
  if (row.status === 'paid') return 'View Receipt';
  if (row.status === 'overdue') return 'Follow-up Payment';
  return 'Record Payment';
}

function AdminOperationDrawer({
  section,
  action,
  row,
  teachers,
  programs,
  saving,
  activeSettingsTab,
  onClose,
  onSubmit,
}: {
  section: AdminSection;
  action: AdminActionType;
  row: GenericRow;
  teachers: StudentActionTeacher[];
  programs: StudentProgramOption[];
  saving: boolean;
  activeSettingsTab: string;
  onClose: () => void;
  onSubmit: (formData: FormData) => void;
}) {
  const formId = `admin-operation-${section}-${action}`;
  // Teacher changes follow the server's matching rule (checked before saving).
  const [teacherChoice, setTeacherChoice] = useState(String(row.teacherId || ''));
  const [teacherBlocked, setTeacherBlocked] = useState(false);
  const titleByAction: Partial<Record<AdminActionType, string>> = {
    assign_teacher: 'Assign Teacher',
    reschedule: section === 'free-trials' ? 'Reschedule Trial' : 'Reschedule Class',
    set_homework: 'Set/Edit Homework',
    cancel: 'Cancel Class',
    request_correction: 'Request Attendance Correction',
    contact_parent: 'Contact Parent / Student',
    record_payment: row.id ? 'Edit Payment' : 'Record Payment',
    save_setting: `Save ${activeSettingsTab}`,
    edit_program: row.id ? 'Edit Program' : 'Create Program',
  };

  return (
    <DashboardDrawer
      title={titleByAction[action] || 'Admin Action'}
      subtitle={String(row.student || row.className || row.area || row.name || 'Operational record')}
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <ActionButton type="submit" form={formId} variant={action === 'cancel' ? 'danger' : 'copper'} disabled={saving || (action === 'assign_teacher' && teacherBlocked)}>{saving ? 'Saving' : 'Save'}</ActionButton>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        </>
      )}
    >
      <form id={formId} className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
        {action === 'assign_teacher' && (
          <>
            <label><span><DashboardText>Teacher</DashboardText></span><select name="teacherId" value={teacherChoice} onChange={(event) => setTeacherChoice(event.target.value)} required><option value=""><DashboardText>Select teacher</DashboardText></option>{teachers.map((teacher) => <option key={teacher.teacherId} value={teacher.teacherId}>{teacher.full_name}</option>)}</select></label>
            {teacherChoice && (
              <TeacherSetupStatus teacherId={teacherChoice} programId={row.programId ? String(row.programId) : undefined}
                learner={{ leadId: row.leadId ? String(row.leadId) : null, studentId: row.studentId ? String(row.studentId) : null }} onBlockedChange={setTeacherBlocked} />
            )}
          </>
        )}
        {action === 'reschedule' && section === 'free-trials' && (
          <>
            <label><span><DashboardText>Trial date</DashboardText></span><input name="trialDate" type="date" defaultValue={String(row.trialDate || '')} required /></label>
            <label><span><DashboardText>Trial time</DashboardText></span><input name="trialTime" type="time" defaultValue={String(row.trialTime || '')} required /></label>
            <label><span><DashboardText>Meeting link</DashboardText></span><input name="meetingLink" type="url" defaultValue={String(row.meetingLink || '')} /></label>
          </>
        )}
        {action === 'reschedule' && section === 'classes' && (
          <>
            <label><span><DashboardText>Class date</DashboardText></span><input name="classDate" type="date" defaultValue={String(row.classDate || '')} required /></label>
            <label><span><DashboardText>Start time</DashboardText></span><input name="startTime" type="time" defaultValue={String(row.startTime || '')} required /></label>
            <label><span><DashboardText>Duration</DashboardText></span><input name="durationMinutes" type="number" min="15" step="15" defaultValue={String(row.durationMinutes || 30)} required /></label>
            <label><span><DashboardText>Meeting link</DashboardText></span><input name="meetingLink" type="url" defaultValue={String(row.meetingLink || '')} /></label>
            <label><span><DashboardText>Reason</DashboardText></span><textarea name="reason" rows={3} /></label>
          </>
        )}
        {action === 'set_homework' && (
          <>
            <label><span><DashboardText>Title</DashboardText></span><input name="title" defaultValue={String(row.homeworkSet && row.homeworkSet !== 'Not set' ? row.homeworkSet : 'Homework assignment')} required /></label>
            <label><span><DashboardText>Instructions</DashboardText></span><textarea name="instructions" rows={5} defaultValue={String(row.homeworkInstructions || row.homework || '')} required /></label>
            <label><span><DashboardText>Due date</DashboardText></span><input name="dueAt" type="datetime-local" /></label>
          </>
        )}
        {action === 'cancel' && (
          <label><span><DashboardText>Cancellation reason</DashboardText></span><textarea name="reason" rows={4} required defaultValue={String(row.cancellationReason || '')} /></label>
        )}
        {action === 'request_correction' && (
          <label><span><DashboardText>Correction note</DashboardText></span><textarea name="note" rows={4} required /></label>
        )}
        {action === 'contact_parent' && (
          <>
            <label><span><DashboardText>Subject</DashboardText></span><input name="subject" defaultValue={`Follow-up for ${String(row.student || row.name || 'academy record')}`} required /></label>
            <label><span><DashboardText>Message</DashboardText></span><textarea name="body" rows={5} required /></label>
          </>
        )}
        {action === 'record_payment' && (
          <>
            <label><span><DashboardText>Student ID</DashboardText></span><input name="studentId" defaultValue={String(row.studentId || '')} required /></label>
            <label><span><DashboardText>Program</DashboardText></span><select name="programId" defaultValue={String(row.programId || '')}><option value=""><DashboardText>No program</DashboardText></option>{programs.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}</select></label>
            <label><span><DashboardText>Package ID</DashboardText></span><input name="packageId" defaultValue={String(row.packageId || '')} /></label>
            <label><span><DashboardText>Currency</DashboardText></span><input name="currency" defaultValue={String(row.currency || 'USD')} maxLength={3} required /></label>
            <label><span><DashboardText>Amount</DashboardText></span><input name="amount" type="number" min="0" step="0.01" defaultValue={String(row.amount || '')} required /></label>
            <label><span><DashboardText>Status</DashboardText></span><select name="status" defaultValue={String(row.status || 'pending')}><option value="paid"><DashboardText>Paid</DashboardText></option><option value="pending"><DashboardText>Pending</DashboardText></option><option value="overdue"><DashboardText>Overdue</DashboardText></option><option value="refunded"><DashboardText>Refunded</DashboardText></option><option value="cancelled"><DashboardText>Cancelled</DashboardText></option></select></label>
            <label><span><DashboardText>Payment method</DashboardText></span><input name="paymentMethod" defaultValue={String(row.paymentMethod || '')} /></label>
            <label><span><DashboardText>Payment date</DashboardText></span><input name="paidDate" type="date" defaultValue={String(row.paidDate || '')} /></label>
            <label><span><DashboardText>Next due date</DashboardText></span><input name="nextDue" type="date" defaultValue={String(row.nextDue || '')} /></label>
            <label><span><DashboardText>Sessions included</DashboardText></span><input name="sessionsIncluded" type="number" min="0" defaultValue={String(row.sessionsIncluded || 0)} /></label>
            <label><span><DashboardText>Sessions remaining</DashboardText></span><input name="remainingSessions" type="number" min="0" defaultValue={String(row.remainingSessions || row.sessionsIncluded || 0)} /></label>
            <label><span><DashboardText>Receipt file path</DashboardText></span><input name="receiptFilePath" defaultValue={String(row.receiptFilePath || '')} /></label>
            <label><span><DashboardText>External receipt URL</DashboardText></span><input name="receiptUrl" type="url" defaultValue={String(row.receiptUrl || '')} /></label>
            <label><span><DashboardText>Invoice URL</DashboardText></span><input name="invoiceUrl" type="url" defaultValue={String(row.invoiceUrl || '')} /></label>
            <label><span><DashboardText>Notes</DashboardText></span><textarea name="notes" rows={3} defaultValue={String(row.notes || '')} /></label>
          </>
        )}
        {action === 'save_setting' && (
          <>
            <label><span><DashboardText>Setting key</DashboardText></span><input name="settingKey" defaultValue={activeSettingsTab.toLowerCase().replace(/[^a-z0-9]+/g, '_')} required /></label>
            <label><span><DashboardText>Value JSON</DashboardText></span><textarea name="settingValue" rows={7} defaultValue={String(row.value || '{\n  "enabled": true\n}')} required /></label>
          </>
        )}
        {action === 'edit_program' && (
          <>
            <label><span><DashboardText>Program name</DashboardText></span><input name="programName" defaultValue={String(row.name || row.area || '')} required /></label>
            <label><span><DashboardText>Description</DashboardText></span><textarea name="description" rows={3} defaultValue={String(row.description || '')} /></label>
            <label><span><DashboardText>Status</DashboardText></span><select name="status" defaultValue={String(row.status || 'active')}><option value="active"><DashboardText>Active</DashboardText></option><option value="inactive"><DashboardText>Inactive</DashboardText></option></select></label>
          </>
        )}
      </form>
    </DashboardDrawer>
  );
}

const pageCopy: Record<AdminSection, { eyebrow: string; title: string; subtitle: string; exportLabel: string }> = {
  leads: { eyebrow: 'LEADS CRM', title: 'Admissions Pipeline', subtitle: 'Admissions pipeline from form submission to enrollment.', exportLabel: 'Export Leads' },
  'free-trials': { eyebrow: 'TRIAL CLASSES', title: 'Free Trial Classes', subtitle: 'Coordinate trial sessions, teacher assignment, parent contact, and conversion result.', exportLabel: 'Export Trials' },
  classes: { eyebrow: 'CLASS OPERATIONS', title: 'Classes', subtitle: 'Manage scheduled classes, meeting links, lesson notes, homework, attendance, and reschedules.', exportLabel: 'Export Classes' },
  attendance: { eyebrow: 'ATTENDANCE', title: 'Attendance', subtitle: 'Monitor attendance patterns by student, teacher, class, and program.', exportLabel: 'Export Attendance' },
  payments: { eyebrow: 'FINANCE', title: 'Payments', subtitle: 'Review package status, payment collection, invoices, and next due dates.', exportLabel: 'Export Payments' },
  reports: { eyebrow: 'REPORTS & INSIGHTS', title: 'Reports & Insights', subtitle: 'Track academy health across admissions, attendance, academics, teachers, and finance.', exportLabel: 'Export Reports' },
  settings: { eyebrow: 'SYSTEM SETTINGS', title: 'Settings', subtitle: 'Configure academy defaults, communication preferences, and dashboard access rules.', exportLabel: 'Export Permissions' },
};

export default function AdminSectionPage({ section }: { section: AdminSection }) {
  const navigate = useNavigate();
  const page = pageCopy[section];
  const { t } = useDashboardLanguage();
  const [operationRows, setOperationRows] = useState<GenericRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<GenericRow | null>(null);
  const [activeAction, setActiveAction] = useState<AdminActionType | null>(null);
  const [teachers, setTeachers] = useState<StudentActionTeacher[]>([]);
  const [programs, setPrograms] = useState<StudentProgramOption[]>([]);
  const [savingAction, setSavingAction] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [recordTotal, setRecordTotal] = useState<number | null>(null);
  const [activeSettingsTab, setActiveSettingsTab] = useState<(typeof settingsTabs)[number]>('Academy Info');
  const [enrollTarget, setEnrollTarget] = useState<{ lead: EnrollLead; trialId: string } | null>(null);
  const [decisionTarget, setDecisionTarget] = useState<GenericRow | null>(null);

  function notify(message: string, type: ToastMessage['type'] = 'info') {
    setToast({ type, message });
  }

  async function loadOperationRows(currentSection = section) {
    if (!['free-trials', 'classes', 'attendance', 'payments', 'settings'].includes(currentSection)) {
      return;
    }

    setLoadError(null);
    setRecordTotal(null);
    const countTable = cappedSectionTables[currentSection];
    if (countTable) {
      countTableRows(countTable)
        .then(setRecordTotal)
        .catch((error) => {
          if (import.meta.env.DEV) console.error(`Admin ${currentSection} count failed:`, error);
          setRecordTotal(null);
        });
    }

    try {
      const loaders: Partial<Record<AdminSection, () => Promise<GenericRow[]>>> = {
        'free-trials': async () => fetchAdminTrialRows(),
        classes: async () => fetchAdminClassRows(),
        attendance: async () => fetchAdminAttendanceRows(),
        payments: async () => fetchAdminPaymentRows(),
        settings: async () => fetchAcademySettingsRows(),
      };
      const rows = await loaders[currentSection]?.();
      setOperationRows(rows || []);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load admin records.';
      setOperationRows([]);
      setLoadError(message);
      if (import.meta.env.DEV) {
        console.error(`Admin ${currentSection} load failed:`, error);
      }
    }
  }

  useEffect(() => {
    if (!['free-trials', 'classes', 'payments', 'settings'].includes(section)) {
      return;
    }

    fetchStudentActionLookups()
      .then((lookups) => {
        setTeachers(lookups.teachers);
        setPrograms(lookups.programs);
      })
      .catch((error) => {
        if (import.meta.env.DEV) {
          console.error('Student action lookups failed:', error);
        }
        setTeachers([]);
        setPrograms([]);
      });
  }, [section]);

  useEffect(() => {
    setSelectedRow(null);
    setActiveAction(null);
    setStatusFilter('all');
    loadOperationRows(section);
  }, [section]);

  const rows = useMemo(() => buildRows(section, operationRows), [section, operationRows]);

  function openAction(action: AdminActionType, row: GenericRow) {
    setSelectedRow(row);
    setActiveAction(action);
  }

  function closeAction() {
    setSelectedRow(null);
    setActiveAction(null);
    setSavingAction(false);
  }

  async function handleAdminActionSubmit(formData: FormData) {
    if (!selectedRow || !activeAction) {
      return;
    }

    setSavingAction(true);

    try {
      if (section === 'free-trials' && activeAction === 'assign_teacher') {
        await assignTrialTeacher(String(selectedRow.id), String(formData.get('teacherId') || ''));
        notify('Trial teacher assigned.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'free-trials' && activeAction === 'reschedule') {
        await rescheduleTrial(String(selectedRow.id), {
          trialDate: String(formData.get('trialDate') || ''),
          trialTime: String(formData.get('trialTime') || ''),
          meetingLink: String(formData.get('meetingLink') || ''),
        });
        notify('Trial rescheduled.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'classes' && activeAction === 'reschedule') {
        await rescheduleClassOccurrence(String(selectedRow.id), {
          classDate: String(formData.get('classDate') || ''),
          startTime: String(formData.get('startTime') || ''),
          durationMinutes: Number(formData.get('durationMinutes') || 30),
          meetingLink: String(formData.get('meetingLink') || ''),
          reason: String(formData.get('reason') || ''),
        });
        notify('Class occurrence rescheduled.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'classes' && activeAction === 'cancel') {
        await cancelClassOccurrence(String(selectedRow.id), String(formData.get('reason') || ''));
        notify('Class cancelled.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'classes' && activeAction === 'set_homework') {
        await saveAdminHomework(selectedRow, {
          title: String(formData.get('title') || ''),
          instructions: String(formData.get('instructions') || ''),
          dueAt: String(formData.get('dueAt') || ''),
        });
        notify('Homework assignment saved.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'attendance' && activeAction === 'request_correction') {
        await reviewAttendance(String(selectedRow.id), 'correction_requested', String(formData.get('note') || ''));
        notify('Attendance correction requested.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'attendance' && activeAction === 'contact_parent') {
        await createAdminMessage({
          subject: String(formData.get('subject') || ''),
          body: String(formData.get('body') || ''),
          relatedStudentId: String(selectedRow.studentId || '') || null,
          relatedClassId: String(selectedRow.classId || '') || null,
          category: 'attendance_follow_up',
        });
        notify('Follow-up message created.', 'success');
      }

      if (section === 'payments' && activeAction === 'record_payment') {
        await saveAdminPayment({
          ...selectedRow,
          studentId: String(formData.get('studentId') || ''),
          programId: String(formData.get('programId') || ''),
          packageId: String(formData.get('packageId') || ''),
          currency: String(formData.get('currency') || 'USD'),
          amount: String(formData.get('amount') || ''),
          status: String(formData.get('status') || 'pending'),
          paymentMethod: String(formData.get('paymentMethod') || ''),
          paidDate: String(formData.get('paidDate') || ''),
          nextDue: String(formData.get('nextDue') || ''),
          sessionsIncluded: Number(formData.get('sessionsIncluded') || 0),
          remainingSessions: Number(formData.get('remainingSessions') || 0),
          receiptFilePath: String(formData.get('receiptFilePath') || ''),
          receiptUrl: String(formData.get('receiptUrl') || ''),
          invoiceUrl: String(formData.get('invoiceUrl') || ''),
          notes: String(formData.get('notes') || ''),
        });
        notify('Payment saved.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'settings' && activeAction === 'save_setting') {
        const valueText = String(formData.get('settingValue') || '{}');
        const value = JSON.parse(valueText) as Record<string, unknown>;
        await saveAcademySetting(String(formData.get('settingKey') || ''), value);
        notify('Academy setting saved.', 'success');
        await loadOperationRows(section);
      }

      if (section === 'settings' && activeAction === 'edit_program') {
        await upsertProgram({
          id: isUuid(String(selectedRow.id || '')) ? String(selectedRow.id) : undefined,
          name: String(formData.get('programName') || ''),
          description: String(formData.get('description') || ''),
          status: String(formData.get('status') || 'active'),
        });
        notify('Program saved.', 'success');
        await loadOperationRows(section);
      }

      closeAction();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to save. Please try again.';
      notify(message, 'error');
      if (import.meta.env.DEV) {
        console.error('Admin operation failed:', error);
      }
    } finally {
      setSavingAction(false);
    }
  }

  async function runImmediateAction(action: AdminActionType, row: GenericRow) {
    setSavingAction(true);
    try {
      if (section === 'free-trials' && action === 'mark_paid') {
        await updateTrialOutcome(String(row.id), 'completed');
        notify('Trial marked completed.', 'success');
        await loadOperationRows(section);
      } else if (section === 'free-trials' && action === 'mark_overdue') {
        await updateTrialOutcome(String(row.id), 'no_show');
        notify('Trial marked no-show.', 'success');
        await loadOperationRows(section);
      } else if (section === 'free-trials' && action === 'view_record') {
        // Same enrollment form and database operation as the CRM.
        if (!row.leadId) throw new Error('This trial is not linked to a lead.');
        const lead = await fetchLeadById(String(row.leadId));
        setEnrollTarget({ lead: { ...lead, email: (lead as { email?: string | null }).email || null }, trialId: String(row.id) });
      } else if (section === 'attendance' && action === 'mark_paid') {
        await reviewAttendance(String(row.id), 'confirmed');
        notify('Attendance confirmed.', 'success');
        await loadOperationRows(section);
      } else if (section === 'attendance' && action === 'mark_pending') {
        await markAttendanceFollowUpDone(String(row.id));
        notify('Attendance follow-up marked done.', 'success');
        await loadOperationRows(section);
      } else if (section === 'payments' && ['mark_paid', 'mark_pending', 'mark_overdue', 'mark_refunded', 'mark_cancelled'].includes(action)) {
        const statusByAction: Partial<Record<AdminActionType, string>> = {
          mark_paid: 'paid',
          mark_pending: 'pending',
          mark_overdue: 'overdue',
          mark_refunded: 'refunded',
          mark_cancelled: 'cancelled',
        };
        await updatePaymentStatus(String(row.id), statusByAction[action] || 'pending');
        notify('Payment status updated.', 'success');
        await loadOperationRows(section);
      } else if (section === 'payments' && action === 'view_record') {
        const url = await openPaymentReceipt(row);
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Action failed.', 'error');
      if (import.meta.env.DEV) {
        console.error('Immediate admin action failed:', error);
      }
    } finally {
      setSavingAction(false);
    }
  }

  const primaryAction = (row: GenericRow): DashboardPrimaryAction => {
    const openDrawer = () => setSelectedRow(row);

    if (section === 'free-trials') {
      return { label: 'Review Trial', onClick: openDrawer, variant: 'primary' };
    }

    if (section === 'classes') {
      return { label: 'Class Details', onClick: openDrawer, variant: 'primary' };
    }

    if (section === 'attendance') {
      return { label: 'Review Attendance', onClick: openDrawer, variant: 'primary' };
    }

    if (section === 'payments') {
      return { label: paymentActionLabel(row), onClick: openDrawer, variant: row.status === 'overdue' ? 'danger' : 'primary' };
    }

    if (section === 'reports') {
      return { label: reportActionLabel(row), onClick: openDrawer, variant: 'primary' };
    }

    return { label: 'Edit Permissions', onClick: openDrawer, variant: 'primary' };
  };

  const actions = (row: GenericRow): DashboardMenuAction[] => {
    const openDrawer = () => setSelectedRow(row);

    if (section === 'free-trials') {
      return [
        { label: 'Assign Teacher', onClick: () => openAction('assign_teacher', row) },
        { label: 'Reschedule Trial', onClick: () => openAction('reschedule', row) },
        { label: 'Open Meeting', onClick: () => row.meetingLink ? window.open(String(row.meetingLink), '_blank', 'noopener,noreferrer') : notify('Meeting link is not available.', 'info') },
        { label: 'Mark Completed', onClick: () => runImmediateAction('mark_paid', row), disabled: Boolean(savingAction) },
        { label: 'Mark No Show', onClick: () => runImmediateAction('mark_overdue', row), disabled: Boolean(savingAction), danger: true },
        { label: 'View Feedback', onClick: openDrawer },
        { label: 'Open Session', onClick: () => row.classId ? navigate(`/dashboard/admin/sessions/${row.classId}`) : notify('This older trial has no calendar session.', 'info') },
        { label: 'Record Decision', onClick: () => setDecisionTarget(row), disabled: ['scheduled', 'rescheduled', 'converted'].includes(String(row.status)) },
        { label: 'Enroll', onClick: () => runImmediateAction('view_record', row), disabled: Boolean(savingAction) || String(row.status) === 'converted' },
      ];
    }

    if (section === 'classes') {
      return [
        { label: 'Open Session', onClick: () => navigate(`/dashboard/admin/sessions/${row.id}`) },
        { label: 'Open Meeting', onClick: () => row.meetingLink ? window.open(String(row.meetingLink), '_blank', 'noopener,noreferrer') : notify('Meeting link is not available.', 'info') },
        { label: 'View Attendance', onClick: () => navigate('/dashboard/admin/attendance') },
        { label: 'View Teacher Report', onClick: openDrawer },
        { label: 'Set Homework', onClick: () => openAction('set_homework', row) },
        { label: 'Reschedule Class', onClick: () => openAction('reschedule', row) },
        { label: 'Cancel Class', onClick: () => openAction('cancel', row), danger: true },
      ];
    }

    if (section === 'attendance') {
      return [
        { label: 'Confirm Attendance', onClick: () => runImmediateAction('mark_paid', row), disabled: Boolean(savingAction) },
        { label: 'Request Correction', onClick: () => openAction('request_correction', row) },
        { label: 'Contact Parent', onClick: () => openAction('contact_parent', row) },
        { label: 'Open Related Class', onClick: () => navigate('/dashboard/admin/classes') },
        { label: 'Open Student', onClick: () => row.studentId ? navigate(`/dashboard/admin/students/${row.studentId}`) : navigate('/dashboard/admin/students') },
        { label: 'Open Teacher', onClick: () => navigate('/dashboard/admin/teachers') },
        { label: 'Mark Follow-up Done', onClick: () => runImmediateAction('mark_pending', row), disabled: Boolean(savingAction) },
      ];
    }

    if (section === 'payments') {
      return [
        { label: 'Edit Payment', onClick: () => openAction('record_payment', row) },
        { label: 'View Invoice', onClick: () => row.invoiceUrl ? window.open(String(row.invoiceUrl), '_blank', 'noopener,noreferrer') : notify('No invoice is attached. Use Request/Create Invoice only after invoice support is configured.', 'info') },
        { label: 'Download Receipt', onClick: () => runImmediateAction('view_record', row), disabled: !row.receiptFilePath && !row.receiptUrl },
        { label: 'Contact Parent', onClick: () => openAction('contact_parent', row) },
        { label: 'Mark as Paid', onClick: () => runImmediateAction('mark_paid', row), disabled: row.status === 'paid' || Boolean(savingAction) },
        { label: 'Mark Pending', onClick: () => runImmediateAction('mark_pending', row), disabled: row.status === 'pending' || Boolean(savingAction) },
        { label: 'Mark as Overdue', onClick: () => runImmediateAction('mark_overdue', row), disabled: Boolean(savingAction), danger: true },
        { label: 'Refund', onClick: () => runImmediateAction('mark_refunded', row), disabled: Boolean(savingAction), danger: true },
        { label: 'Cancel', onClick: () => runImmediateAction('mark_cancelled', row), disabled: Boolean(savingAction), danger: true },
      ];
    }

    if (section === 'reports') {
      return [
        { label: 'Export Report', onClick: () => exportRows('reports', [row]) },
        { label: 'Schedule Report', onClick: openDrawer, disabled: true },
      ];
    }

    return [
      { label: 'Configure Notifications', onClick: () => setActiveSettingsTab('Notifications') },
      { label: 'Configure Timezone', onClick: () => setActiveSettingsTab('Schedule Defaults') },
      { label: 'Save Setting JSON', onClick: () => openAction('save_setting', row) },
    ];
  };

  const columns = useMemo<Array<DataTableColumn<GenericRow>>>(() => {
    if (section === 'free-trials') {
      return [
        { header: 'Student / Lead', accessor: 'student' },
        { header: 'Program', accessor: 'program' },
        { header: 'Date/time', accessor: 'dateTime' },
        { header: 'Teacher', accessor: 'teacher' },
        statusColumn(),
        createActionsColumn('Trial', primaryAction, actions),
      ];
    }

    if (section === 'classes') {
      return [
        { header: 'Time', accessor: 'time' },
        { header: 'Class', accessor: (row) => classTitle(row) },
        { header: 'Teacher', accessor: 'teacher' },
        { header: 'Students', accessor: (row) => (row.classProgram && !row.classStudent ? <StatusBadge label="Student not assigned" tone="warning" /> : t(String(row.students || ''))) },
        { header: 'Teacher report?', accessor: (row) => <StatusBadge label={row.reportSubmitted ? String(row.reportSubmitted) : 'Not recorded'} tone={statusTone(String(row.reportSubmitted || 'pending'))} /> },
        statusColumn(),
        createActionsColumn('Class', primaryAction, actions),
      ];
    }

    if (section === 'attendance') {
      return [
        { header: 'Student', accessor: 'student' },
        { header: 'Program', accessor: 'program' },
        { header: 'Teacher', accessor: 'teacher' },
        { header: 'Class', accessor: 'className' },
        statusColumn(),
        { header: 'Parent Follow-up', accessor: (row) => (row.status === 'absent' || row.status === 'late' ? <StatusBadge label="Needs parent follow-up" tone="warning" /> : t('Not required')) },
        createActionsColumn('Attendance', primaryAction, actions),
      ];
    }

    if (section === 'payments') {
      return [
        { header: 'Student', accessor: 'student' },
        { header: 'Program', accessor: 'program' },
        { header: 'Package', accessor: (row) => t(String(row.packageName || '')) },
        { header: 'Amount', accessor: 'amount' },
        { header: 'Currency', accessor: 'currency' },
        statusColumn(),
        { header: 'Next Due', accessor: 'nextDue' },
        { header: 'Remaining Sessions', accessor: 'remainingSessions' },
        createActionsColumn('Payment', primaryAction, actions),
      ];
    }

    if (section === 'reports') {
      return [
        { header: 'Report', accessor: 'report' },
        { header: 'Category', accessor: 'category' },
        { header: 'Owner', accessor: 'owner' },
        { header: 'Period', accessor: 'period' },
        statusColumn(),
        { header: 'Metric', accessor: 'metric' },
        createActionsColumn('Report', primaryAction, actions),
      ];
    }

    return [
      { header: 'Area', accessor: 'area' },
      { header: 'Super Admin', accessor: (row) => <StatusBadge label={row.superAdmin ? 'enabled' : 'disabled'} tone={row.superAdmin ? 'success' : 'neutral'} /> },
      { header: 'Admin', accessor: (row) => <StatusBadge label={row.admin ? 'enabled' : 'disabled'} tone={row.admin ? 'success' : 'neutral'} /> },
      { header: 'Teacher', accessor: (row) => <StatusBadge label={row.teacher ? 'enabled' : 'disabled'} tone={row.teacher ? 'success' : 'neutral'} /> },
      { header: 'Student', accessor: (row) => <StatusBadge label={row.student ? 'enabled' : 'disabled'} tone={row.student ? 'success' : 'neutral'} /> },
      { header: 'Finance', accessor: (row) => <StatusBadge label={row.finance ? 'enabled' : 'disabled'} tone={row.finance ? 'success' : 'neutral'} /> },
      createActionsColumn('Permission', primaryAction, actions),
    ];
  }, [section, navigate, rows]);

  const visibleRows = rows;
  const loadedCount = rows.length;
  const recordSubtitle = (() => {
    if (cappedSectionTables[section]) {
      if (recordTotal !== null && recordTotal > loadedCount) {
        return t('Showing the {{shown}} most recent of {{total}} records.', { shown: loadedCount, total: recordTotal });
      }
      if (recordTotal === null && loadedCount >= CAPPED_LIST_SIZE) {
        return t('Showing the {{shown}} most recent records.', { shown: loadedCount });
      }
    } else if (loadedCount >= IMPLICIT_ROW_LIMIT) {
      return t('Showing the first {{shown}}. More may be waiting.', { shown: loadedCount });
    }
    return t('{{count}} records', { count: loadedCount });
  })();

  return (
    <div className={`dashboard-page dashboard-page--management dashboard-page--${section}`}>
      {enrollTarget && (
        <EnrollLearnerModal
          lead={enrollTarget.lead}
          trialId={enrollTarget.trialId}
          onClose={() => setEnrollTarget(null)}
          onEnrolled={async (result) => {
            notify(result.created ? 'Learner enrolled.' : 'This lead is already enrolled. No second student record was created.', 'success');
            await loadOperationRows(section);
          }}
        />
      )}
      {decisionTarget && (
        <TrialDecisionModal
          trialId={String(decisionTarget.id)}
          learnerName={String(decisionTarget.student || '')}
          recommendation={String(decisionTarget.recommendation || '') || null}
          onClose={() => setDecisionTarget(null)}
          onSaved={async () => {
            setDecisionTarget(null);
            notify('Decision saved.', 'success');
            await loadOperationRows(section);
          }}
        />
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
      <DashboardPageHeader
        eyebrow={page.eyebrow}
        title={page.title}
        subtitle={page.subtitle}
        action={(
          <div className="dashboard-page-actions">
            {section === 'payments' && <ActionButton variant="copper" onClick={() => { setSelectedRow({ id: '', status: 'pending', currency: 'USD' }); setActiveAction('record_payment'); }}><DashboardText>Record Payment</DashboardText></ActionButton>}
            {section === 'settings' && <ActionButton variant="copper" onClick={() => { setSelectedRow({ id: '', area: activeSettingsTab, value: '{\n  "enabled": true\n}' }); setActiveAction(activeSettingsTab === 'Programs' ? 'edit_program' : 'save_setting'); }}>{t(activeSettingsTab === 'Programs' ? 'Add Program' : 'Save Setting')}</ActionButton>}
            {section !== 'reports' && (
              <ActionButton variant="secondary" onClick={() => exportRows(section, visibleRows)}>
                <Icon name="download" size={18} />
                <DashboardText>{page.exportLabel}</DashboardText>
              </ActionButton>
            )}
          </div>
        )}
      />

      {section === 'payments' && <PaymentStatusCards />}

      {section === 'settings' && (
        <div className="admin-tabs admin-tabs--settings" role="tablist" aria-label={t('Settings sections')}>
          {settingsTabs.map((tab) => (
            <button key={tab} type="button" className={activeSettingsTab === tab ? 'is-active' : ''} onClick={() => setActiveSettingsTab(tab)}><DashboardText>{tab}</DashboardText></button>
          ))}
        </div>
      )}

      {loadError && <p className="dashboard-inline-error">{loadError}</p>}

      {section === 'reports' ? (
        <KpiReports />
      ) : section === 'settings' && activeSettingsTab !== 'Roles & Permissions' ? (
        <SectionCard
          title={activeSettingsTab}
          subtitle="Persist non-secret academy defaults. Secrets remain in Supabase Edge Function settings."
          action={<ActionButton variant="copper" onClick={() => { setSelectedRow({ id: '', area: activeSettingsTab, value: '{\n  "enabled": true\n}' }); setActiveAction(activeSettingsTab === 'Programs' ? 'edit_program' : 'save_setting'); }}>{t(activeSettingsTab === 'Programs' ? 'Add Program' : 'Save Setting')}</ActionButton>}
        >
          <div className="admin-settings-panel">
            <p className="dashboard-empty-copy">{t(activeSettingsTab === 'Programs' ? 'Use the action button to save program records.' : 'Use the action button to save non-secret settings.')}</p>
            {activeSettingsTab === 'Integrations' && <p className="dashboard-inline-error"><DashboardText>Email and WhatsApp secrets are intentionally not stored here. Configure them as Edge Function secrets.</DashboardText></p>}
          </div>
        </SectionCard>
      ) : (
        <div>
          <SectionCard
            title={section === 'settings' ? 'Roles & Permissions' : page.title}
            subtitle={section === 'settings' ? 'Role defaults for dashboard access and operational permissions.' : recordSubtitle}
          >
            <BasicTable
              rows={visibleRows}
              columns={columns}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              enableProgramFilter={['free-trials', 'classes', 'attendance', 'payments'].includes(section)}
            />
          </SectionCard>
        </div>
      )}

      {selectedRow && activeAction && (
        <AdminOperationDrawer
          section={section}
          action={activeAction}
          row={selectedRow}
          teachers={teachers}
          programs={programs}
          saving={savingAction}
          activeSettingsTab={activeSettingsTab}
          onClose={closeAction}
          onSubmit={handleAdminActionSubmit}
        />
      )}

      {selectedRow && !activeAction && (
        <DetailDrawer
          content={getDrawerContent(section, selectedRow, notify, navigate)}
          onClose={() => setSelectedRow(null)}
        />
      )}
    </div>
  );
}

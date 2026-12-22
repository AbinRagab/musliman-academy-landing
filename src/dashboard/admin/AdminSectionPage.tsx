import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import DashboardActionMenu, { type DashboardMenuAction, type DashboardPrimaryAction } from '../components/DashboardActionMenu';
import DashboardDrawer from '../components/DashboardDrawer';
import DashboardPageHeader from '../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import FilterBar from '../components/FilterBar';
import ProgressBar from '../components/ProgressBar';
import ProgramSelect from '../components/ProgramSelect';
import SectionCard from '../components/SectionCard';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import EnrollLearnerModal, { type EnrollLead } from '../components/academy/EnrollLearnerModal';
import BookingWizard from '../components/scheduling/BookingWizard';
import TeacherSetupStatus from '../components/scheduling/TeacherSetupStatus';
import TrialDecisionModal from '../components/academy/TrialDecisionModal';
import { fetchLeadById } from '../services/leadsService';
import { useAuth, type AuthRole } from '../auth/AuthProvider';
import {
  assignStudentTeacher,
  deactivateStudent,
  fetchStudentActionLookups,
  fetchStudentAttendanceRecords,
  fetchStudentManagementRows,
  fetchStudentPaymentRecords,
  updateStudentLevel,
  updateStudentProgram,
  updateStudentSchedule,
  updateStudentSetup,
  type StudentActionTeacher,
  type StudentAttendanceRecord,
  type StudentPaymentRecord,
  type StudentProgramOption,
  type StudentSchedulePayload,
} from '../services/studentsService';
import { fetchAdminTeacherRows } from '../services/teachersService';
import { usePrograms } from '../../shared/services/programsService';
import {
  assignTrialTeacher,
  cancelClassOccurrence,
  createAdminMessage,
  fetchAcademySettingsRows,
  fetchAdminAttendanceRows,
  fetchAdminClassRows,
  fetchAdminPaymentRows,
  fetchAdminReportRows,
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
  updateTeacherAvailability,
  updateTeacherStatus,
  updateTrialOutcome,
  upsertProgram,
} from '../services/adminOperationsService';
import { ACCOUNT_REASON_MIN_LENGTH, isMeaningfulAccountReason } from '../services/accountReason';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

type AdminSection =
  | 'leads'
  | 'students'
  | 'teachers'
  | 'free-trials'
  | 'classes'
  | 'attendance'
  | 'payments'
  | 'reports'
  | 'settings';

type GenericRow = Record<string, string | number | boolean | null | undefined>;
type AdminActionType =
  | 'view_record'
  | 'complete_setup'
  | 'set_program'
  | 'assign_teacher'
  | 'set_schedule'
  | 'update_level'
  | 'view_attendance'
  | 'view_payments'
  | 'deactivate_student'
  | 'view_details'
  | 'edit_profile'
  | 'update_availability'
  | 'view_assigned_students'
  | 'view_trials'
  | 'record_payment'
  | 'mark_paid'
  | 'mark_overdue'
  | 'mark_pending'
  | 'mark_refunded'
  | 'mark_cancelled'
  | 'set_homework'
  | 'reschedule'
  | 'cancel'
  | 'request_correction'
  | 'contact_parent'
  | 'save_setting'
  | 'edit_program'
  | 'deactivate_teacher'
  | 'reactivate_teacher';
type DetailAction = {
  label: string;
  tone?: 'primary' | 'danger' | 'secondary';
  onClick?: () => void;
};

type ScheduleDraftRow = StudentSchedulePayload & {
  key: string;
};

const scheduleDayOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const durationOptions = [30, 45, 60, 75, 90];
const platformOptions = ['Zoom', 'Google Meet', 'Academy Classroom'];

function createScheduleDraft(overrides: Partial<ScheduleDraftRow> = {}): ScheduleDraftRow {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    dayOfWeek: '',
    startTime: '',
    durationMinutes: 30,
    platform: 'Zoom',
    meetingLink: '',
    ...overrides,
  };
}

function validateScheduleRows(rows: ScheduleDraftRow[]) {
  const errors: string[] = [];
  const seen = new Set<string>();

  if (!rows.length) {
    errors.push('Please add at least one class day.');
  }

  rows.forEach((row) => {
    if (!row.dayOfWeek) {
      errors.push('Please select a day.');
    }

    if (!row.startTime) {
      errors.push('Please select a start time.');
    }

    const exactKey = `${row.dayOfWeek}|${row.startTime}`;
    if (row.dayOfWeek && row.startTime && seen.has(exactKey)) {
      errors.push('This schedule row is duplicated.');
    }
    seen.add(exactKey);
  });

  return Array.from(new Set(errors));
}

function getSameDayWarnings(rows: ScheduleDraftRow[]) {
  const dayCounts = rows.reduce<Record<string, number>>((summary, row) => {
    if (row.dayOfWeek) {
      summary[row.dayOfWeek] = (summary[row.dayOfWeek] || 0) + 1;
    }
    return summary;
  }, {});

  return rows.reduce<Record<string, string>>((warnings, row) => {
    if (row.dayOfWeek && dayCounts[row.dayOfWeek] > 1) {
      warnings[row.key] = 'This student already has another class on the same day.';
    }
    return warnings;
  }, {});
}
type DrawerContent = {
  title: string;
  subtitle: string;
  sections: Array<{
    title: string;
    items: Array<{ label: string; value: ReactNode }>;
  }>;
  actions: DetailAction[];
};

const reportTabs = ['Admissions', 'Academic', 'Attendance', 'Teachers', 'Finance'] as const;
const settingsTabs = ['Academy Info', 'Programs', 'Roles & Permissions', 'Notifications', 'Payment Settings', 'Schedule Defaults', 'Integrations', 'Security'] as const;
const studentProgramManagerRoles: AuthRole[] = ['super_admin', 'admin', 'academic_manager'];

function rowMatches(row: GenericRow, search: string) {
  const query = search.trim().toLowerCase();

  if (!query) {
    return true;
  }

  return Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(query));
}

function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function statusTone(value: string) {
  const normalized = value.toLowerCase();

  if (['active', 'paid', 'present', 'completed', 'enabled', 'submitted', 'yes'].includes(normalized)) {
    return 'success' as const;
  }

  if (['pending', 'scheduled', 'late', 'warning', 'rescheduled'].includes(normalized)) {
    return 'warning' as const;
  }

  if (['inactive', 'cancelled', 'absent', 'overdue', 'disabled', 'no'].includes(normalized)) {
    return 'danger' as const;
  }

  return 'neutral' as const;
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

function DetailCell({ primary, secondary }: { primary: ReactNode; secondary?: ReactNode }) {
  return (
    <div className="admin-detail-cell">
      <strong>{primary}</strong>
      {secondary && <span>{secondary}</span>}
    </div>
  );
}

function DetailDrawer({
  content,
  onClose,
}: {
  content: DrawerContent;
  onClose: () => void;
}) {
  return (
    <div className="lead-drawer admin-detail-drawer" role="dialog" aria-modal="true" aria-label={content.title}>
      <button type="button" className="lead-drawer__backdrop" aria-label="Close details" onClick={onClose} />
      <aside className="lead-drawer__panel">
        <div className="lead-drawer__header">
          <div>
            <span className="dashboard-eyebrow"><DashboardText>ADMIN DETAILS</DashboardText></span>
            <h2>{content.title}</h2>
            <p>{content.subtitle}</p>
          </div>
          <button type="button" className="dashboard-icon-button" aria-label="Close details" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>

        {content.sections.map((section) => (
          <section className="lead-drawer__section" key={section.title}>
            <h3>{section.title}</h3>
            <div className="lead-summary-grid">
              {section.items.map((item) => (
                <span key={item.label}>
                  {item.label}
                  <strong>{item.value}</strong>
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

  return (
    <>
      <FilterBar search={search} onSearchChange={setSearch}>
        <label>
          <span><DashboardText>Status</DashboardText></span>
          <select value={statusFilter} onChange={(event) => onStatusFilterChange(event.target.value)}>
            <option value="all"><DashboardText>All statuses</DashboardText></option>
            {statuses.map((status) => (
              <option key={status} value={status.toLowerCase()}>{status}</option>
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

const statusColumn = (key = 'status'): DataTableColumn<GenericRow> => ({
  header: 'Status',
  accessor: (row) => <StatusBadge label={String(row[key] || '-')} tone={statusTone(String(row[key] || ''))} />,
});

function createActionsColumn(
  label: string,
  getPrimary: (row: GenericRow) => DashboardPrimaryAction,
  getItems: (row: GenericRow) => DashboardMenuAction[],
): DataTableColumn<GenericRow> {
  return {
    header: 'Actions',
    accessor: (row) => (
      <DashboardActionMenu
        label={`${label} actions`}
        primaryAction={getPrimary(row)}
        actions={getItems(row)}
      />
    ),
  };
}

function normalizeStudents(rows: GenericRow[]) {
  const sourceRows = rows as GenericRow[];

  return sourceRows.map((row, index) => {
    const name = String(row.name || row.student || row.student_name || `Student ${index + 1}`);
    const program = String(row.program || row.programName || '');
    const teacher = String(row.teacher || row.teacherName || '');
    const level = String(row.level || '');
    const nextClass = String(row.nextClass || row.next_class || '');
    const incomplete = !program || !teacher || !level || !nextClass || row.status === 'pending';

    return {
      id: row.id || slug(name),
      name,
      programId: row.programId || row.program_id || null,
      program: program || 'Program not assigned',
      assignedTeacherId: row.assignedTeacherId || row.assigned_teacher_id || null,
      teacher: teacher || 'Teacher unassigned',
      level: level || 'Placement pending',
      attendance: row.attendance || row.attendanceRate || 'Not started',
      status: incomplete ? 'setup pending' : String(row.status || 'active'),
      nextClass: nextClass || 'Schedule pending',
      scheduleNotes: row.scheduleNotes || row.schedule_notes || null,
      startDate: row.startDate || row.start_date || null,
      setupReady: !incomplete,
    };
  });
}

function buildRows(section: AdminSection, studentRows: GenericRow[] | null, teacherRows: GenericRow[] | null, operationRows: GenericRow[] | null): GenericRow[] {
  if (section === 'students') {
    return normalizeStudents(studentRows || []);
  }

  if (section === 'teachers') {
    return teacherRows || [];
  }

  if (['free-trials', 'classes', 'attendance', 'payments', 'reports', 'settings'].includes(section)) {
    return operationRows || [];
  }

  return [];
}

function getDrawerContent(section: AdminSection, row: GenericRow, notify: (message: string, type?: ToastMessage['type']) => void, navigate: (path: string) => void): DrawerContent {
  if (section === 'students') {
    return {
      title: String(row.name),
      subtitle: 'Learner record, setup readiness, assignment, and class operations.',
      sections: [
        { title: 'Student Setup', items: [
          { label: 'Program', value: row.program },
          { label: 'Teacher', value: row.teacher },
          { label: 'Level', value: row.level },
          { label: 'Schedule', value: row.nextClass },
          { label: 'Attendance', value: row.attendance },
        ] },
        { title: 'Readiness', items: [
          { label: 'Setup status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
          { label: 'Payments', value: row.paymentStatus || 'Open payment tab for live payment records' },
          { label: 'Parent contact', value: row.whatsapp || 'No parent contact recorded' },
        ] },
      ],
      actions: [
        { label: 'Open Full Record', onClick: () => navigate(`/dashboard/admin/students/${row.id}`) },
        { label: 'Close', tone: 'secondary' },
      ],
    };
  }

  if (section === 'teachers') {
    return {
      title: String(row.name),
      subtitle: 'Teacher capacity, academic profile, assigned students, trials, and performance.',
      sections: [
        { title: 'Academic Profile', items: [
          { label: 'Specialization', value: row.specialization },
          { label: 'Languages', value: 'Arabic, English' },
          { label: 'Availability', value: row.availability },
          { label: 'Documents', value: row.documents },
          { label: 'Status', value: <StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} /> },
        ] },
        { title: 'Capacity', items: [
          { label: 'Assigned students', value: row.students },
          { label: 'Assigned trials', value: row.trials },
          { label: 'Completed classes', value: row.completedClasses },
          { label: 'Rating', value: row.rating },
          { label: 'Recent feedback', value: row.feedback },
        ] },
      ],
      actions: [
        { label: 'View Assigned Students', onClick: () => navigate('/dashboard/admin/students') },
        { label: 'View Trials', tone: 'secondary', onClick: () => navigate('/dashboard/admin/free-trials') },
        { label: 'Close', tone: 'secondary' },
      ],
    };
  }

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
      title: String(row.className),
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
          { label: 'Teacher report submitted?', value: row.reportSubmitted },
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
          { label: 'Class', value: row.className },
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
          { label: 'Teacher cost', value: 'Calculated from completed classes' },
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

const studentRecordTabs = ['Overview', 'Personal & Parent Info', 'Academic Setup', 'Schedule', 'Attendance', 'Payments', 'Notes'] as const;
type StudentRecordDrawerTab = (typeof studentRecordTabs)[number];

function isUuid(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function FieldValue({ label, value }: { label: string; value: ReactNode }) {
  const { t } = useDashboardLanguage();

  return (
    <span>
      {t(label)}
      <strong>{typeof value === 'string' ? t(value) : value || '-'}</strong>
    </span>
  );
}

function MissingFields({ row }: { row: GenericRow }) {
  const missing = [
    !row.assignedTeacherId && 'Assigned teacher',
    (!row.programId && String(row.program).includes('not assigned')) && 'Program',
    String(row.level).includes('pending') && 'Level',
    String(row.nextClass).includes('pending') && 'Schedule',
    !row.scheduleNotes && 'Timezone / class notes',
  ].filter(Boolean);

  if (!missing.length) {
    return <StatusBadge label="Setup complete" tone="success" />;
  }

  return (
    <div className="admin-action-missing-list">
      {missing.map((item) => <StatusBadge key={String(item)} label={String(item)} tone="warning" />)}
    </div>
  );
}

function SetProgramDrawer({
  row,
  saving,
  onClose,
  onSubmit,
}: {
  row: GenericRow;
  saving: boolean;
  onClose: () => void;
  onSubmit: (formData: FormData) => void;
}) {
  const { t } = useDashboardLanguage();
  const canWrite = isUuid(row.id);
  const formId = 'student-set-program-form';

  return (
    <DashboardDrawer
      title="Set Program"
      subtitle="Assign or update the student's academic program."
      size="md"
      onClose={onClose}
      footer={(
        <>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
          <ActionButton type="submit" form={formId} variant="copper" disabled={saving || !canWrite}>{saving ? 'Saving' : 'Save Program'}</ActionButton>
        </>
      )}
    >
      {!canWrite && <p className="dashboard-inline-error"><DashboardText>This action requires a live Supabase student record.</DashboardText></p>}
      <form id={formId} className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
        <label><span><DashboardText>Student</DashboardText></span><input value={String(row.name)} readOnly /></label>
        <label><span><DashboardText>Current Program</DashboardText></span><input value={String(row.program || t('Program not assigned'))} readOnly /></label>
        <ProgramSelect label="Program" name="programId" value={String(row.programId || '')} required />
        <label><span><DashboardText>Optional note</DashboardText></span><textarea name="notes" rows={4} placeholder={t('Add an academic note about this program update...')} /></label>
      </form>
    </DashboardDrawer>
  );
}

function StudentActionDrawer({
  action,
  row,
  teachers,
  programs,
  attendanceRecords,
  paymentRecords,
  recordTab,
  saving,
  onRecordTabChange,
  onClose,
  onNavigateRecord,
  onSubmit,
}: {
  action: AdminActionType;
  row: GenericRow;
  teachers: StudentActionTeacher[];
  programs: StudentProgramOption[];
  attendanceRecords: StudentAttendanceRecord[];
  paymentRecords: StudentPaymentRecord[];
  recordTab: StudentRecordDrawerTab;
  saving: boolean;
  onRecordTabChange: (tab: StudentRecordDrawerTab) => void;
  onClose: () => void;
  onNavigateRecord: () => void;
  onSubmit: (formData: FormData) => void;
}) {
  const { t } = useDashboardLanguage();
  const canWrite = isUuid(row.id);
  const selectedTeacher = teachers.find((teacher) => teacher.profileId === row.assignedTeacherId);
  const selectedProgram = programs.find((program) => program.id === row.programId);
  const attendanceTotal = attendanceRecords.length;
  const attendanceCounts = attendanceRecords.reduce<Record<string, number>>((summary, record) => {
    summary[record.status] = (summary[record.status] || 0) + 1;
    return summary;
  }, {});
  const presentCount = (attendanceCounts.present || 0) + (attendanceCounts.late || 0);
  const attendanceRate = attendanceTotal ? `${Math.round((presentCount / attendanceTotal) * 100)}%` : '0%';
  const latestPayment = paymentRecords[0];
  const titleByAction: Partial<Record<AdminActionType, string>> = {
    view_record: 'Student Record',
    complete_setup: 'Complete Student Setup',
    set_program: 'Set Program',
    assign_teacher: 'Assign Teacher',
    set_schedule: 'Set Schedule',
    update_level: 'Update Level',
    view_attendance: 'Attendance',
    view_payments: 'Payments',
    deactivate_student: 'Deactivate Student',
    view_details: 'Details',
    edit_profile: 'Edit Profile',
    update_availability: 'Update Availability',
    view_assigned_students: 'Assigned Students',
    view_trials: 'Trials',
    record_payment: 'Record Payment',
    mark_paid: 'Mark as Paid',
    mark_overdue: 'Mark as Overdue',
    set_homework: 'Set Homework',
    reschedule: 'Reschedule',
    cancel: 'Cancel',
  };
  const formId = `student-action-${action}`;
  // Teacher choices follow the server's matching rule: track the chosen teacher and program.
  const [choice, setChoice] = useState({ teacherProfileId: String(row.assignedTeacherId || ''), programId: String(row.programId || '') });
  const [teacherBlocked, setTeacherBlocked] = useState(false);
  const chosenTeacherId = teachers.find((teacher) => teacher.profileId === choice.teacherProfileId)?.teacherId || '';
  const teacherChanged = choice.teacherProfileId !== String(row.assignedTeacherId || '');
  const [scheduleRows, setScheduleRows] = useState<ScheduleDraftRow[]>([createScheduleDraft()]);
  const [scheduleErrors, setScheduleErrors] = useState<string[]>([]);
  const sameDayWarnings = useMemo(() => getSameDayWarnings(scheduleRows), [scheduleRows]);
  const serializedScheduleRows = useMemo(() => JSON.stringify(scheduleRows.map((schedule) => ({
    dayOfWeek: schedule.dayOfWeek,
    startTime: schedule.startTime,
    durationMinutes: schedule.durationMinutes,
    platform: schedule.platform,
    meetingLink: schedule.meetingLink,
  }))), [scheduleRows]);

  function updateScheduleRow(key: string, patch: Partial<ScheduleDraftRow>) {
    setScheduleRows((current) => current.map((schedule) => (
      schedule.key === key ? { ...schedule, ...patch } : schedule
    )));
    setScheduleErrors([]);
  }

  function removeScheduleRow(key: string) {
    setScheduleRows((current) => current.filter((schedule) => schedule.key !== key));
    setScheduleErrors([]);
  }

  function handleActionSubmit(formData: FormData) {
    if (action === 'set_schedule') {
      const errors = validateScheduleRows(scheduleRows);
      const teacherProfileId = String(formData.get('teacherProfileId') || '');
      const programId = String(formData.get('programId') || '');

      if (!teacherProfileId) {
        errors.push('Teacher is required before setting a schedule.');
      }

      if (!programId) {
        errors.push('Program is required before setting a schedule.');
      }

      const uniqueErrors = Array.from(new Set(errors));
      setScheduleErrors(uniqueErrors);

      if (uniqueErrors.length) {
        return;
      }
    }

    onSubmit(formData);
  }

  if (action === 'set_program') {
    return <SetProgramDrawer row={row} saving={saving} onClose={onClose} onSubmit={onSubmit} />;
  }

  if (action === 'view_record') {
    return (
      <DashboardDrawer
        title={String(row.name)}
        subtitle="Student record from live academy data. Empty fields mean no record has been saved yet."
        size="xl"
        onClose={onClose}
        footer={(
          <>
            <ActionButton variant="secondary" onClick={onNavigateRecord}><DashboardText>Open Full Page</DashboardText></ActionButton>
            <ActionButton variant="copper" onClick={onClose}><DashboardText>Done</DashboardText></ActionButton>
          </>
        )}
      >
        <div className="admin-tabs" role="tablist" aria-label="Student record sections">
          {studentRecordTabs.map((tab) => (
            <button key={tab} type="button" className={recordTab === tab ? 'is-active' : ''} onClick={() => onRecordTabChange(tab)}>{tab}</button>
          ))}
        </div>
        {recordTab === 'Overview' && (
          <div className="lead-summary-grid">
            <FieldValue label="Student" value={row.name} />
            <FieldValue label="Status" value={<StatusBadge label={String(row.status)} tone={statusTone(String(row.status))} />} />
            <FieldValue label="Program" value={row.program} />
            <FieldValue label="Teacher" value={row.teacher} />
            <FieldValue label="Level" value={row.level} />
            <FieldValue label="Attendance rate" value={attendanceRate} />
          </div>
        )}
        {recordTab === 'Personal & Parent Info' && (
          <div className="lead-summary-grid">
            <FieldValue label="Student name" value={row.name} />
            <FieldValue label="Parent name" value={row.parentName} />
            <FieldValue label="Parent WhatsApp" value={row.whatsapp} />
            <FieldValue label="Country" value={row.country} />
            <FieldValue label="Age" value={row.age} />
          </div>
        )}
        {recordTab === 'Academic Setup' && (
          <div className="lead-summary-grid">
            <FieldValue label="Program" value={selectedProgram?.name || row.program} />
            <FieldValue label="Teacher" value={selectedTeacher?.full_name || row.teacher} />
            <FieldValue label="Level" value={row.level} />
            <FieldValue label="Start date" value={row.startDate} />
            <FieldValue label="Missing setup" value={<MissingFields row={row} />} />
          </div>
        )}
        {recordTab === 'Schedule' && (
          <div className="lead-summary-grid">
            <FieldValue label="Next class" value={row.nextClass} />
            <FieldValue label="Schedule notes" value={row.scheduleNotes} />
          </div>
        )}
        {recordTab === 'Attendance' && (
          <div className="admin-action-list">
            <div className="lead-summary-grid">
              <FieldValue label="Attendance rate" value={attendanceRate} />
              <FieldValue label="Total classes" value={attendanceTotal} />
              <FieldValue label="Present" value={attendanceCounts.present || 0} />
              <FieldValue label="Absent" value={attendanceCounts.absent || 0} />
              <FieldValue label="Late" value={attendanceCounts.late || 0} />
              <FieldValue label="Excused" value={attendanceCounts.excused || 0} />
            </div>
            {attendanceRecords.map((record) => (
              <article key={record.id} className="admin-action-row">
                <strong>{record.classDate || record.marked_at || 'Class date not recorded'}</strong>
                <span>{record.classTime || '-'} - {record.notes || 'No note'}</span>
                <StatusBadge label={record.status} tone={statusTone(record.status)} />
              </article>
            ))}
            {!attendanceRecords.length && <EmptyState title="No attendance records" description="Attendance records will appear after classes are submitted." />}
          </div>
        )}
        {recordTab === 'Payments' && (
          <div className="admin-action-list">
            <div className="lead-summary-grid">
              <FieldValue label="Current package" value={latestPayment?.notes || 'No package record'} />
              <FieldValue label="Payment status" value={latestPayment?.status || 'No payment record'} />
              <FieldValue label="Next due date" value={latestPayment?.next_due_date} />
              <FieldValue label="Remaining sessions" value="-" />
            </div>
            {paymentRecords.map((payment) => (
              <article key={payment.id} className="admin-action-row">
                <strong>{payment.currency || 'USD'} {payment.amount ?? 0}</strong>
                <span>{payment.payment_date || 'No payment date'} - {payment.payment_method || 'Method not recorded'}</span>
                <StatusBadge label={payment.status || 'pending'} tone={statusTone(payment.status || 'pending')} />
              </article>
            ))}
            {!paymentRecords.length && <EmptyState title="No payments" description="Payment records will appear after finance records a package or payment." />}
          </div>
        )}
        {recordTab === 'Notes' && <p className="dashboard-empty-copy">{row.scheduleNotes || 'No notes recorded.'}</p>}
      </DashboardDrawer>
    );
  }

  if (action === 'view_attendance') {
    return (
      <DashboardDrawer title={t('{{name}} Attendance', { name: String(row.name) })} subtitle="Read-only attendance summary." size="lg" onClose={onClose} footer={<ActionButton onClick={onClose}><DashboardText>Close</DashboardText></ActionButton>}>
        <div className="lead-summary-grid">
          <FieldValue label="Attendance rate" value={attendanceRate} />
          <FieldValue label="Total classes" value={attendanceTotal} />
          <FieldValue label="Present" value={attendanceCounts.present || 0} />
          <FieldValue label="Absent" value={attendanceCounts.absent || 0} />
          <FieldValue label="Late" value={attendanceCounts.late || 0} />
          <FieldValue label="Excused" value={attendanceCounts.excused || 0} />
        </div>
        <div className="admin-action-list">
          {attendanceRecords.map((record) => (
            <article key={record.id} className="admin-action-row">
              <strong>{record.classDate || record.marked_at || 'Date not recorded'}</strong>
              <span>{record.notes || 'No note'}</span>
              <StatusBadge label={record.status} tone={statusTone(record.status)} />
            </article>
          ))}
          {!attendanceRecords.length && <EmptyState title="No attendance records" description="No attendance has been submitted for this student yet." />}
        </div>
      </DashboardDrawer>
    );
  }

  if (action === 'view_payments') {
    return (
      <DashboardDrawer title={t('{{name}} Payments', { name: String(row.name) })} subtitle="Package and payment history from finance records." size="lg" onClose={onClose} footer={<ActionButton onClick={onClose}><DashboardText>Close</DashboardText></ActionButton>}>
        <div className="lead-summary-grid">
          <FieldValue label="Current package" value={latestPayment?.notes || 'No package record'} />
          <FieldValue label="Payment status" value={latestPayment?.status || 'No payment record'} />
          <FieldValue label="Next due date" value={latestPayment?.next_due_date} />
          <FieldValue label="Remaining sessions" value="-" />
        </div>
        <div className="dashboard-form-actions">
          <ActionButton variant="secondary" disabled><DashboardText>Record Payment requires finance workflow</DashboardText></ActionButton>
          <ActionButton variant="secondary" disabled><DashboardText>View Receipt requires receipt file</DashboardText></ActionButton>
          <ActionButton variant="secondary" disabled={latestPayment?.status === 'overdue'}><DashboardText>Mark Overdue requires payment record</DashboardText></ActionButton>
        </div>
        <div className="admin-action-list">
          {paymentRecords.map((payment) => (
            <article key={payment.id} className="admin-action-row">
              <strong>{payment.currency || 'USD'} {payment.amount ?? 0}</strong>
              <span>{payment.payment_date || 'No payment date'} <DashboardText>- next due</DashboardText> {payment.next_due_date || '-'}</span>
              <StatusBadge label={payment.status || 'pending'} tone={statusTone(payment.status || 'pending')} />
            </article>
          ))}
          {!paymentRecords.length && <EmptyState title="No payments" description="No payment history is recorded for this student yet." />}
        </div>
      </DashboardDrawer>
    );
  }

  if (action === 'deactivate_student') {
    return (
      <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={`Deactivate ${row.name}`}>
        <button className="dashboard-modal__backdrop" type="button" aria-label="Close deactivation confirmation" onClick={onClose} />
        <section className="dashboard-modal__panel dashboard-modal__panel--small">
          <div className="dashboard-modal__header">
            <div>
              <h2><DashboardText>Deactivate Student</DashboardText></h2>
              <p><DashboardText>This changes status only. Student records, attendance, and payments are not deleted.</DashboardText></p>
            </div>
            <button type="button" className="dashboard-icon-button" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
          </div>
          <form id={formId} className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
            <div className="lead-summary-grid"><FieldValue label="Student" value={row.name} /></div>
            <label><span><DashboardText>Reason</DashboardText></span><textarea name="reason" rows={4} required minLength={ACCOUNT_REASON_MIN_LENGTH} /><small><DashboardText>Required. Saved in the account security log with your name.</DashboardText></small></label>
            {!canWrite && <p className="dashboard-inline-error"><DashboardText>This action requires a live Supabase student record.</DashboardText></p>}
            <div className="dashboard-form-actions">
              <ActionButton type="submit" variant="danger" disabled={saving || !canWrite}>{saving ? 'Deactivating' : 'Deactivate Student'}</ActionButton>
              <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
            </div>
          </form>
        </section>
      </div>
    );
  }

  return (
    <DashboardDrawer
      title={titleByAction[action] || 'Admin Action'}
      subtitle={String(row.name)}
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <ActionButton type="submit" form={formId} variant="copper" disabled={saving || !canWrite || (['complete_setup', 'assign_teacher', 'set_schedule'].includes(action) && teacherBlocked)}>{saving ? 'Saving' : 'Save'}</ActionButton>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        </>
      )}
    >
      {!canWrite && <p className="dashboard-inline-error"><DashboardText>This action requires a live Supabase student record.</DashboardText></p>}
      {action === 'complete_setup' && <MissingFields row={row} />}
      <form id={formId} className="dashboard-form" onSubmit={(event) => { event.preventDefault(); handleActionSubmit(new FormData(event.currentTarget)); }}
        onChange={(event) => {
          const target = event.target as unknown as HTMLSelectElement;
          if (target.name === 'teacherProfileId' || target.name === 'programId') setChoice((current) => ({ ...current, [target.name]: target.value }));
        }}>
        {(action === 'complete_setup' || action === 'assign_teacher' || action === 'set_schedule') && (
          <>
            <label><span><DashboardText>Student</DashboardText></span><input value={String(row.name)} readOnly /></label>
            {(action === 'complete_setup' || action === 'set_schedule') && (
              <ProgramSelect label="Program" name="programId" value={String(row.programId || '')} />
            )}
            <label><span><DashboardText>Teacher</DashboardText></span><select name="teacherProfileId" defaultValue={String(row.assignedTeacherId || '')} required={action === 'assign_teacher' || action === 'set_schedule'}><option value=""><DashboardText>Unassigned</DashboardText></option>{teachers.map((teacher) => <option key={teacher.teacherId} value={teacher.profileId}>{teacher.full_name}{teacher.email ? `  ${teacher.email}` : ''}</option>)}</select></label>
            {action === 'assign_teacher' && <label><span><DashboardText>Current program</DashboardText></span><input value={String(row.program)} readOnly /></label>}
            {chosenTeacherId && (teacherChanged || action === 'set_schedule') && (
              <TeacherSetupStatus teacherId={chosenTeacherId} programId={choice.programId || null} learner={{ studentId: String(row.id) }} onBlockedChange={setTeacherBlocked} />
            )}
          </>
        )}
        {(action === 'complete_setup' || action === 'update_level') && (
          <label><span>{t(action === 'update_level' ? 'New level' : 'Level')}</span><input name="level" defaultValue={action === 'update_level' ? '' : String(row.level === 'Placement pending' ? '' : row.level)} required /></label>
        )}
        {action === 'complete_setup' && (
          <>
            <label><span><DashboardText>Class days</DashboardText></span><input name="classDays" defaultValue="" /></label>
            <label><span><DashboardText>Class time</DashboardText></span><input name="classTime" type="time" /></label>
            <label><span><DashboardText>Timezone</DashboardText></span><input name="timezone" defaultValue="Africa/Cairo" /></label>
            <label><span><DashboardText>Session duration</DashboardText></span><input name="durationMinutes" type="number" min="15" step="15" defaultValue="30" /></label>
            <label><span><DashboardText>Platform</DashboardText></span><select name="platform" defaultValue="Zoom"><option value="Zoom"><DashboardText>Zoom</DashboardText></option><option value="Google Meet"><DashboardText>Google Meet</DashboardText></option><option value="Academy Classroom"><DashboardText>Academy Classroom</DashboardText></option></select></label>
            <label><span><DashboardText>Meeting link</DashboardText></span><input name="meetingLink" type="url" /></label>
            <label><span><DashboardText>Start date</DashboardText></span><input name="startDate" type="date" defaultValue={String(row.startDate || '')} /></label>
          </>
        )}
        {action === 'set_schedule' && (
          <section className="weekly-schedule-builder" aria-label="Weekly class schedule">
            <div className="weekly-schedule-builder__header">
              <div>
                <h3><DashboardText>Weekly Class Schedule</DashboardText></h3>
                <p><DashboardText>Add one or more class days. Each day can have its own time.</DashboardText></p>
              </div>
              <ActionButton type="button" variant="secondary" onClick={() => setScheduleRows((current) => [...current, createScheduleDraft()])}>
                <DashboardText>+ Add class day</DashboardText>
              </ActionButton>
            </div>
            <input type="hidden" name="scheduleRows" value={serializedScheduleRows} />
            <label className="weekly-schedule-builder__timezone"><span><DashboardText>Timezone</DashboardText></span><input name="timezone" defaultValue="Africa/Cairo" /></label>
            <div className="weekly-schedule-builder__rows">
              {scheduleRows.map((schedule) => (
                <article key={schedule.key} className="weekly-schedule-row">
                  <label><span><DashboardText>Day</DashboardText></span><select value={schedule.dayOfWeek} onChange={(event) => updateScheduleRow(schedule.key, { dayOfWeek: event.target.value })}><option value=""><DashboardText>Select day</DashboardText></option>{scheduleDayOptions.map((day) => <option key={day} value={day}>{day}</option>)}</select></label>
                  <label><span><DashboardText>Start time</DashboardText></span><input type="time" value={schedule.startTime} onChange={(event) => updateScheduleRow(schedule.key, { startTime: event.target.value })} /></label>
                  <label><span><DashboardText>Duration</DashboardText></span><select value={schedule.durationMinutes} onChange={(event) => updateScheduleRow(schedule.key, { durationMinutes: Number(event.target.value) })}>{durationOptions.map((duration) => <option key={duration} value={duration}>{duration} <DashboardText>minutes</DashboardText></option>)}</select></label>
                  <label><span><DashboardText>Platform</DashboardText></span><select value={schedule.platform || 'Zoom'} onChange={(event) => updateScheduleRow(schedule.key, { platform: event.target.value })}>{platformOptions.map((platform) => <option key={platform} value={platform}>{platform}</option>)}</select></label>
                  <label><span><DashboardText>Meeting link</DashboardText></span><input type="url" value={schedule.meetingLink || ''} onChange={(event) => updateScheduleRow(schedule.key, { meetingLink: event.target.value })} placeholder={t('Optional')} /></label>
                  <button type="button" className="weekly-schedule-row__remove" onClick={() => removeScheduleRow(schedule.key)} disabled={scheduleRows.length === 1}><DashboardText>Remove</DashboardText></button>
                  {sameDayWarnings[schedule.key] && <p className="weekly-schedule-row__warning">{t(sameDayWarnings[schedule.key])}</p>}
                </article>
              ))}
            </div>
            {scheduleErrors.length > 0 && (
              <div className="dashboard-inline-error">
                {scheduleErrors.map((error) => <span key={error}>{t(error)}</span>)}
              </div>
            )}
          </section>
        )}
        {action === 'complete_setup' && <label><span><DashboardText>Package/payment status</DashboardText></span><input name="paymentStatus" /></label>}
        {action === 'update_level' && (
          <>
            <label><span><DashboardText>Current level</DashboardText></span><input value={String(row.level)} readOnly /></label>
            <label><span><DashboardText>Effective date</DashboardText></span><input name="effectiveDate" type="date" /></label>
          </>
        )}
        <label><span>{action === 'update_level' ? 'Reason / academic note' : 'Notes'}</span><textarea name="notes" rows={4} /></label>
      </form>
    </DashboardDrawer>
  );
}

const availabilityDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function TimeInputField({
  label,
  name,
  defaultValue,
  disabled,
}: {
  label: string;
  name: string;
  defaultValue: string;
  disabled: boolean;
}) {
  const { t } = useDashboardLanguage();

  return (
    <label className="availability-time-field">
      <span>{t(label)}</span>
      <input type="time" name={name} defaultValue={defaultValue} disabled={disabled} />
    </label>
  );
}

function AvailabilityDayCard({
  day,
  defaultAvailable,
}: {
  day: string;
  defaultAvailable: boolean;
}) {
  const [available, setAvailable] = useState(defaultAvailable);
  const { t } = useDashboardLanguage();
  const fieldPrefix = day.toLowerCase();

  return (
    <section className={`availability-day-card ${available ? 'is-active' : 'is-muted'}`.trim()}>
      <div className="availability-day-card__header">
        <div>
          <h3>{t(day)}</h3>
          <p>{t(available ? 'Available' : 'Not available')}</p>
        </div>
        <label className="availability-switch">
          <input
            type="checkbox"
            name={`${fieldPrefix}Available`}
            checked={available}
            onChange={(event) => setAvailable(event.target.checked)}
          />
          <span aria-hidden="true" />
          <strong>{t(available ? 'Available' : 'Off')}</strong>
        </label>
      </div>

      <div className="availability-day-card__times">
        <TimeInputField label="Start time" name={`${fieldPrefix}Start`} defaultValue="09:00" disabled={!available} />
        <TimeInputField label="End time" name={`${fieldPrefix}End`} defaultValue="17:00" disabled={!available} />
      </div>

      <label className="availability-notes-field">
        <span><DashboardText>Notes</DashboardText></span>
        <input name={`${fieldPrefix}Notes`} placeholder={t('Optional notes')} disabled={!available} />
      </label>
    </section>
  );
}

function TeacherProfileDrawer({
  row,
  onClose,
  onViewStudents,
  onViewSchedule,
}: {
  row: GenericRow;
  onClose: () => void;
  onViewStudents: () => void;
  onViewSchedule: () => void;
}) {
  return (
    <DashboardDrawer
      title={String(row.name || 'Teacher')}
      subtitle="Teacher profile, capacity, availability, and operational status."
      size="md"
      onClose={onClose}
      footer={(
        <>
          <ActionButton variant="secondary" onClick={onViewStudents}><DashboardText>Assign Students</DashboardText></ActionButton>
          <ActionButton variant="secondary" onClick={onViewSchedule}><DashboardText>View Schedule</DashboardText></ActionButton>
          <ActionButton variant="copper" onClick={onClose}><DashboardText>Done</DashboardText></ActionButton>
        </>
      )}
    >
      <div className="admin-teacher-drawer">
        <section className="admin-teacher-drawer__hero">
          <div className="admin-teacher-drawer__avatar">{String(row.name || 'T').slice(0, 1).toUpperCase()}</div>
          <div>
            <span className="dashboard-eyebrow"><DashboardText>TEACHER PROFILE</DashboardText></span>
            <h3>{row.name}</h3>
            <p>{row.email || 'Email not set'}</p>
          </div>
          <StatusBadge label={String(row.status || 'active')} tone={statusTone(String(row.status || 'active'))} />
        </section>

        <section className="admin-teacher-drawer__section">
          <h3><DashboardText>Academic Profile</DashboardText></h3>
          <div className="lead-summary-grid">
            <FieldValue label="Specialization" value={row.specialization} />
            <FieldValue label="Availability" value={row.availability} />
            <FieldValue label="Phone" value={row.phone} />
            <FieldValue label="Profile ID" value={row.profileId} />
          </div>
        </section>

        <section className="admin-teacher-drawer__section">
          <h3><DashboardText>Capacity</DashboardText></h3>
          <div className="lead-summary-grid">
            <FieldValue label="Assigned students" value={row.students} />
            <FieldValue label="Upcoming classes" value={row.upcomingClasses} />
            <FieldValue label="Assigned trials" value={row.trials} />
            <FieldValue label="Status" value={<StatusBadge label={String(row.status || 'active')} tone={statusTone(String(row.status || 'active'))} />} />
          </div>
        </section>
      </div>
    </DashboardDrawer>
  );
}

function TeacherAvailabilityDrawer({
  row,
  saving,
  onClose,
  onSubmit,
}: {
  row: GenericRow;
  saving: boolean;
  onClose: () => void;
  onSubmit: (formData: FormData) => void;
}) {
  const formId = 'teacher-availability-form';

  return (
    <DashboardDrawer
      title="Update Availability"
      subtitle="Set weekly teaching availability and preferred teaching hours."
      size="md"
      panelClassName="dashboard-drawer__panel--availability"
      onClose={onClose}
      footer={(
        <>
          <ActionButton type="submit" form={formId} variant="copper" disabled={saving}>{saving ? 'Saving' : 'Save Availability'}</ActionButton>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        </>
      )}
    >
      <form id={formId} className="admin-availability-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
        <section className="availability-editor-section">
          <div>
            <span className="dashboard-eyebrow"><DashboardText>TEACHER</DashboardText></span>
            <h3>{row.name || 'Teacher'}</h3>
            <p>{row.email || row.specialization || 'Availability profile'}</p>
          </div>
          <label>
            <span><DashboardText>Timezone</DashboardText></span>
            <select name="timezone" defaultValue="Africa/Cairo">
              <option value="Africa/Cairo"><DashboardText>Africa/Cairo</DashboardText></option>
              <option value="Asia/Riyadh"><DashboardText>Asia/Riyadh</DashboardText></option>
              <option value="Europe/London"><DashboardText>Europe/London</DashboardText></option>
              <option value="America/New_York"><DashboardText>America/New_York</DashboardText></option>
            </select>
          </label>
        </section>

        <section className="availability-editor-section availability-editor-section--week">
          <div className="admin-availability-form__heading">
            <h3><DashboardText>Weekly Availability</DashboardText></h3>
            <p><DashboardText>Choose the days and times this teacher is available for classes.</DashboardText></p>
          </div>

          {availabilityDays.map((day, index) => (
            <AvailabilityDayCard key={day} day={day} defaultAvailable={index < 5} />
          ))}
        </section>
      </form>
    </DashboardDrawer>
  );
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
    deactivate_teacher: 'Deactivate Teacher',
    reactivate_teacher: 'Reactivate Teacher',
  };

  return (
    <DashboardDrawer
      title={titleByAction[action] || 'Admin Action'}
      subtitle={String(row.student || row.className || row.area || row.name || 'Operational record')}
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <ActionButton type="submit" form={formId} variant={action === 'cancel' || action === 'deactivate_teacher' ? 'danger' : 'copper'} disabled={saving || (action === 'assign_teacher' && teacherBlocked)}>{saving ? 'Saving' : action === 'deactivate_teacher' ? 'Deactivate Teacher' : action === 'reactivate_teacher' ? 'Reactivate Teacher' : 'Save'}</ActionButton>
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
        {(action === 'deactivate_teacher' || action === 'reactivate_teacher') && (
          <>
            <p><DashboardText>{action === 'deactivate_teacher'
              ? 'The teacher is signed out and loses access. Recurring schedules are archived and future classes are cancelled. Records are kept.'
              : 'The teacher can sign in again. Archived schedules and cancelled classes are not restored.'}</DashboardText></p>
            <label>
              <span><DashboardText>Reason for this change</DashboardText></span>
              <textarea name="reason" rows={3} required minLength={ACCOUNT_REASON_MIN_LENGTH} />
              <small><DashboardText>Required. Saved in the account security log with your name.</DashboardText></small>
            </label>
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
            <label><span><DashboardText>Teacher cost</DashboardText></span><input name="teacherCost" type="number" min="0" step="0.01" defaultValue={String(row.teacherCost || 0)} /></label>
            <label><span><DashboardText>Net revenue</DashboardText></span><input name="netRevenue" type="number" min="0" step="0.01" defaultValue={String(row.netRevenue || 0)} /></label>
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
  students: { eyebrow: 'STUDENT MANAGEMENT', title: 'Students', subtitle: 'Manage learner records, assignments, levels, attendance health, and class readiness.', exportLabel: 'Export Students' },
  teachers: { eyebrow: 'ACADEMIC TEAM', title: 'Teachers', subtitle: 'Review teacher capacity, specialization, assigned students, trials, and performance.', exportLabel: 'Export Teachers' },
  'free-trials': { eyebrow: 'TRIAL CLASSES', title: 'Free Trial Classes', subtitle: 'Coordinate trial sessions, teacher assignment, parent contact, and conversion result.', exportLabel: 'Export Trials' },
  classes: { eyebrow: 'CLASS OPERATIONS', title: 'Classes', subtitle: 'Manage scheduled classes, meeting links, lesson notes, homework, attendance, and reschedules.', exportLabel: 'Export Classes' },
  attendance: { eyebrow: 'ATTENDANCE', title: 'Attendance', subtitle: 'Monitor attendance patterns by student, teacher, class, and program.', exportLabel: 'Export Attendance' },
  payments: { eyebrow: 'FINANCE', title: 'Payments', subtitle: 'Review package status, payment collection, teacher cost, invoices, and next due dates.', exportLabel: 'Export Payments' },
  reports: { eyebrow: 'REPORTS & INSIGHTS', title: 'Reports & Insights', subtitle: 'Track academy health across admissions, attendance, academics, teachers, and finance.', exportLabel: 'Export Reports' },
  settings: { eyebrow: 'SYSTEM SETTINGS', title: 'Settings', subtitle: 'Configure academy defaults, communication preferences, and dashboard access rules.', exportLabel: 'Export Permissions' },
};

function buildStats(section: AdminSection, rows: GenericRow[]) {
  const total = rows.length;
  const active = rows.filter((row) => ['active', 'present', 'paid', 'completed'].includes(String(row.status).toLowerCase())).length;
  const pending = rows.filter((row) => ['pending', 'setup pending', 'scheduled', 'late'].includes(String(row.status).toLowerCase())).length;
  const risk = rows.filter((row) => ['absent', 'overdue', 'cancelled'].includes(String(row.status).toLowerCase())).length;

  if (section === 'payments') {
    return [
      { label: 'Paid', value: rows.filter((row) => row.status === 'paid').length, trend: 'Receipts available', icon: 'award' },
      { label: 'Pending', value: rows.filter((row) => row.status === 'pending').length, trend: 'Record payment', icon: 'clock' },
      { label: 'Overdue', value: rows.filter((row) => row.status === 'overdue').length, trend: 'Needs follow-up', icon: 'shieldCheck' },
      { label: 'Remaining Sessions', value: rows.reduce((sum, row) => sum + Number(row.remainingSessions || 0), 0), trend: 'Across packages', icon: 'calendar' },
    ];
  }

  if (section === 'reports') {
    return [
      { label: 'Report Records', value: total, trend: 'Calculated from Supabase records', icon: 'chart' },
      { label: 'Completed', value: active, trend: 'Ready to view', icon: 'checkCircle' },
      { label: 'Scheduled', value: pending, trend: 'Recurring reports', icon: 'clock' },
      { label: 'Exports', value: rows.length ? 'CSV' : 0, trend: 'Current filtered rows', icon: 'download' },
    ];
  }

  if (section === 'settings') {
    return [
      { label: 'Permission Rows', value: rows.length, trend: 'Loaded from settings data', icon: 'shieldCheck' },
      { label: 'Enabled Areas', value: active, trend: 'Active permission areas', icon: 'checkCircle' },
      { label: 'Pending Setup', value: pending, trend: 'Settings requiring action', icon: 'clock' },
      { label: 'Attention', value: risk, trend: 'Settings requiring review', icon: 'message' },
    ];
  }

  return [
    { label: 'Records', value: total, trend: 'Operational rows', icon: 'chart' },
    { label: 'Active / Complete', value: active, trend: 'Healthy workflow', icon: 'checkCircle' },
    { label: 'Pending', value: pending, trend: 'Needs action', icon: 'clock' },
    { label: 'Attention', value: risk, trend: 'Follow-up required', icon: 'shieldCheck' },
  ];
}

export default function AdminSectionPage({ section }: { section: AdminSection }) {
  const navigate = useNavigate();
  const { role } = useAuth();
  const page = pageCopy[section];
  const [studentRows, setStudentRows] = useState<GenericRow[] | null>(null);
  const [teacherRows, setTeacherRows] = useState<GenericRow[] | null>(null);
  const [operationRows, setOperationRows] = useState<GenericRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<GenericRow | null>(null);
  // Availability-checked booking for an enrolled student (single session or weekly schedule).
  const [bookingTarget, setBookingTarget] = useState<{ mode: 'regular' | 'recurring'; studentId: string } | null>(null);
  const [activeAction, setActiveAction] = useState<AdminActionType | null>(null);
  const [teachers, setTeachers] = useState<StudentActionTeacher[]>([]);
  const [programs, setPrograms] = useState<StudentProgramOption[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<StudentAttendanceRecord[]>([]);
  const [paymentRecords, setPaymentRecords] = useState<StudentPaymentRecord[]>([]);
  const [studentRecordTab, setStudentRecordTab] = useState<StudentRecordDrawerTab>('Overview');
  const [savingAction, setSavingAction] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [activeReportTab, setActiveReportTab] = useState<(typeof reportTabs)[number]>('Admissions');
  const [activeSettingsTab, setActiveSettingsTab] = useState<(typeof settingsTabs)[number]>('Academy Info');
  const canSetStudentProgram = Boolean(role && studentProgramManagerRoles.includes(role));
  const [enrollTarget, setEnrollTarget] = useState<{ lead: EnrollLead; trialId: string } | null>(null);
  const [decisionTarget, setDecisionTarget] = useState<GenericRow | null>(null);

  function notify(message: string, type: ToastMessage['type'] = 'info') {
    setToast({ type, message });
  }

  async function loadStudentRows() {
    return fetchStudentManagementRows()
      .then((rows) => {
        if (rows.length) {
          setStudentRows(rows as GenericRow[]);
        }
      })
      .catch(() => setStudentRows(null));
  }

  async function loadTeacherRows() {
    return fetchAdminTeacherRows()
      .then((rows) => {
        setTeacherRows(rows as GenericRow[]);
      })
      .catch((error) => {
        if (import.meta.env.DEV) {
          console.error('Admin teacher rows fetch failed:', error);
        }
        setTeacherRows([]);
      });
  }

  async function loadOperationRows(currentSection = section) {
    if (!['free-trials', 'classes', 'attendance', 'payments', 'reports', 'settings'].includes(currentSection)) {
      return;
    }

    setLoadError(null);

    try {
      const loaders: Partial<Record<AdminSection, () => Promise<GenericRow[]>>> = {
        'free-trials': async () => fetchAdminTrialRows(),
        classes: async () => fetchAdminClassRows(),
        attendance: async () => fetchAdminAttendanceRows(),
        payments: async () => fetchAdminPaymentRows(),
        reports: async () => fetchAdminReportRows(),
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
    if (!['students', 'free-trials', 'classes', 'payments', 'settings'].includes(section)) {
      return;
    }

    if (section === 'students') {
      loadStudentRows();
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
    if (section !== 'teachers') {
      return;
    }

    loadTeacherRows();
  }, [section]);

  useEffect(() => {
    setSelectedRow(null);
    setActiveAction(null);
    setStatusFilter('all');
    loadOperationRows(section);
  }, [section]);

  const rows = useMemo(() => buildRows(section, studentRows, teacherRows, operationRows), [section, studentRows, teacherRows, operationRows]);
  const stats = useMemo(() => buildStats(section, rows), [rows, section]);

  useEffect(() => {
    if (!selectedRow || !activeAction || !isUuid(selectedRow.id)) {
      setAttendanceRecords([]);
      setPaymentRecords([]);
      return;
    }

    if (activeAction === 'view_record' || activeAction === 'view_attendance') {
      fetchStudentAttendanceRecords(String(selectedRow.id))
        .then(setAttendanceRecords)
        .catch(() => setAttendanceRecords([]));
    }

    if (activeAction === 'view_record' || activeAction === 'view_payments') {
      fetchStudentPaymentRecords(String(selectedRow.id))
        .then(setPaymentRecords)
        .catch(() => setPaymentRecords([]));
    }
  }, [activeAction, selectedRow]);

  function openAction(action: AdminActionType, row: GenericRow) {
    setSelectedRow(row);
    setActiveAction(action);
    if (action === 'view_record') {
      setStudentRecordTab('Overview');
    }
  }

  function closeAction() {
    setSelectedRow(null);
    setActiveAction(null);
    setAttendanceRecords([]);
    setPaymentRecords([]);
    setSavingAction(false);
  }

  async function handleStudentActionSubmit(formData: FormData) {
    if (!selectedRow || !activeAction || !isUuid(selectedRow.id)) {
      notify('This action requires a live Supabase student record.', 'error');
      return;
    }

    const submittedStudentId = String(selectedRow.id);
    const selectedTeacherProfileId = activeAction === 'assign_teacher'
      ? String(formData.get('teacherProfileId') || '')
      : null;
    const selectedTeacher = activeAction === 'assign_teacher'
      ? teachers.find((teacher) => teacher.profileId === selectedTeacherProfileId) || null
      : null;
    const assignTeacherUpdatePayload = activeAction === 'assign_teacher'
      ? {
        assigned_teacher_id: selectedTeacherProfileId,
        updated_at: new Date().toISOString(),
      }
      : null;

    if (activeAction === 'assign_teacher') {
      if (!selectedTeacherProfileId) {
        notify('Select a teacher before saving.', 'error');
        return;
      }

      if (!isUuid(selectedTeacherProfileId)) {
        notify('Select a valid teacher before saving.', 'error');
        return;
      }

      if (!selectedTeacher) {
        notify('Selected teacher is not an active teacher record.', 'error');
        return;
      }

      if (import.meta.env.DEV) {
        console.log('Assign teacher save', {
          studentId: submittedStudentId,
          selectedTeacherProfileId,
          updatePayload: assignTeacherUpdatePayload,
          student: selectedRow,
          selectedTeacher,
          currentProgram: selectedRow.program,
        });
      }
    }

    setSavingAction(true);

    try {
      if (activeAction === 'set_program') {
        const programId = String(formData.get('programId') || '');
        if (!programId) {
          notify('Select a program before saving.', 'error');
          return;
        }
        await updateStudentProgram(String(selectedRow.id), programId, String(formData.get('notes') || ''));
        notify('Program updated successfully.', 'success');
      }

      if (activeAction === 'assign_teacher') {
        await assignStudentTeacher(submittedStudentId, selectedTeacherProfileId || '', String(formData.get('notes') || ''));
        notify('Teacher assigned successfully.', 'success');
      }

      if (activeAction === 'complete_setup') {
        await updateStudentSetup(String(selectedRow.id), {
          programId: String(formData.get('programId') || '') || null,
          teacherProfileId: String(formData.get('teacherProfileId') || '') || null,
          level: String(formData.get('level') || ''),
          classDays: String(formData.get('classDays') || ''),
          classTime: String(formData.get('classTime') || ''),
          timezone: String(formData.get('timezone') || ''),
          paymentStatus: String(formData.get('paymentStatus') || ''),
          startDate: String(formData.get('startDate') || ''),
          notes: String(formData.get('notes') || ''),
        });
        notify('Student setup completed.', 'success');
      }

      if (activeAction === 'set_schedule') {
        const scheduleRowsValue = String(formData.get('scheduleRows') || '[]');
        let schedules: StudentSchedulePayload[] = [];

        try {
          schedules = JSON.parse(scheduleRowsValue) as StudentSchedulePayload[];
        } catch {
          notify('Please add at least one class day.', 'error');
          return;
        }

        if (!schedules.length) {
          notify('Please add at least one class day.', 'error');
          return;
        }

        if (!String(formData.get('teacherProfileId') || '')) {
          notify('Teacher is required before setting a schedule.', 'error');
          return;
        }

        if (!String(formData.get('programId') || selectedRow.programId || '')) {
          notify('Program is required before setting a schedule.', 'error');
          return;
        }

        await updateStudentSchedule(String(selectedRow.id), {
          teacherProfileId: String(formData.get('teacherProfileId') || '') || null,
          programId: String(formData.get('programId') || selectedRow.programId || '') || null,
          schedules,
          timezone: String(formData.get('timezone') || ''),
          startDate: String(formData.get('startDate') || ''),
          notes: String(formData.get('notes') || ''),
        });
        notify('Student schedule updated.', 'success');
      }

      if (activeAction === 'update_level') {
        await updateStudentLevel(String(selectedRow.id), String(formData.get('level') || ''), String(formData.get('notes') || ''));
        notify('Student level updated.', 'success');
      }

      if (activeAction === 'deactivate_student') {
        if (!isMeaningfulAccountReason(String(formData.get('reason') || ''))) {
          notify('Enter a reason of at least 10 characters that explains the change.', 'error');
          return;
        }
        await deactivateStudent(String(selectedRow.id), String(formData.get('reason') || ''));
        notify('Student deactivated.', 'success');
      }

      await loadStudentRows();
      closeAction();
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Student action failed:', error);
        if (activeAction === 'assign_teacher') {
          const supabaseError = error as {
            message?: string;
            details?: string;
            hint?: string;
            code?: string;
          };
          console.error('Assign teacher failed', {
            error,
            message: supabaseError.message,
            details: supabaseError.details,
            hint: supabaseError.hint,
            code: supabaseError.code,
            studentId: submittedStudentId,
            selectedTeacherProfileId,
            updatePayload: assignTeacherUpdatePayload,
          });
        }
      }
      if (activeAction === 'assign_teacher') {
        const message = error instanceof Error ? error.message : '';
        if (message === 'Assignment saved but verification failed.') {
          notify(message, 'error');
        } else if (import.meta.env.DEV && message) {
          notify(`Failed to assign teacher: ${message}`, 'error');
        } else {
          notify('Failed to assign teacher. Please contact admin.', 'error');
        }
        return;
      }
      const errorByAction: Partial<Record<AdminActionType, string>> = {
        set_program: 'Failed to update program. Please try again.',
        complete_setup: 'Failed to update student setup. Please try again.',
        set_schedule: error instanceof Error ? error.message : 'Unable to save schedule.',
        update_level: 'Failed to update student level. Please try again.',
        deactivate_student: 'Failed to deactivate student. Please try again.',
      };
      notify(errorByAction[activeAction] || 'Unable to complete action. Please try again.', 'error');
    } finally {
      setSavingAction(false);
    }
  }

  function buildAvailabilityPayload(formData: FormData) {
    return Object.fromEntries(availabilityDays.map((day) => {
      const key = day.toLowerCase();
      return [key, {
        available: formData.get(`${key}Available`) === 'on',
        start: String(formData.get(`${key}Start`) || ''),
        end: String(formData.get(`${key}End`) || ''),
        notes: String(formData.get(`${key}Notes`) || ''),
      }];
    }));
  }

  async function handleAdminActionSubmit(formData: FormData) {
    if (!selectedRow || !activeAction) {
      return;
    }

    setSavingAction(true);

    try {
      if (section === 'teachers' && activeAction === 'update_availability') {
        await updateTeacherAvailability(String(selectedRow.id), buildAvailabilityPayload(formData), String(formData.get('timezone') || 'Africa/Cairo'));
        notify('Teacher availability updated.', 'success');
        await loadTeacherRows();
      }

      if (section === 'teachers' && (activeAction === 'deactivate_teacher' || activeAction === 'reactivate_teacher')) {
        const reason = String(formData.get('reason') || '');
        if (!isMeaningfulAccountReason(reason)) {
          notify('Enter a reason of at least 10 characters that explains the change.', 'error');
          return;
        }
        await updateTeacherStatus(String(selectedRow.id), activeAction === 'reactivate_teacher' ? 'active' : 'inactive', reason);
        notify(activeAction === 'reactivate_teacher' ? 'Teacher reactivated.' : 'Teacher deactivated and future work handled.', 'success');
        await loadTeacherRows();
      }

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
          teacherCost: Number(formData.get('teacherCost') || 0),
          netRevenue: Number(formData.get('netRevenue') || 0),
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

    if (section === 'students') {
      return { label: 'Open Record', onClick: () => openAction('view_record', row), variant: 'primary' };
    }

    if (section === 'teachers') {
      return { label: 'View Profile', onClick: () => openAction('view_details', row), variant: 'primary' };
    }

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

    if (section === 'students') {
      const canWriteStudent = isUuid(row.id);
      return [
        { label: 'Complete Setup', onClick: () => openAction('complete_setup', row), disabled: Boolean(row.setupReady) || !canWriteStudent },
        { label: 'Set Program', onClick: () => openAction('set_program', row), disabled: !canWriteStudent, hidden: !canSetStudentProgram },
        { label: 'Assign Teacher', onClick: () => openAction('assign_teacher', row), disabled: !canWriteStudent },
        { label: 'Book Session', onClick: () => setBookingTarget({ mode: 'regular', studentId: String(row.id) }), disabled: !canWriteStudent },
        { label: 'Set Schedule', onClick: () => setBookingTarget({ mode: 'recurring', studentId: String(row.id) }), disabled: !canWriteStudent },
        { label: 'View Timetable', onClick: () => navigate(`/dashboard/admin/timetable?student=${row.id}`) },
        { label: 'Update Level', onClick: () => openAction('update_level', row), disabled: !canWriteStudent },
        { label: 'View Attendance', onClick: () => openAction('view_attendance', row) },
        { label: 'View Payments', onClick: () => openAction('view_payments', row) },
        { label: 'Deactivate Student', onClick: () => openAction('deactivate_student', row), disabled: !canWriteStudent, danger: true },
      ];
    }

    if (section === 'teachers') {
      return [
        { label: 'View Profile', onClick: () => openAction('view_details', row) },
        { label: 'Profile, Metrics and Pay', onClick: () => navigate(`/dashboard/admin/teachers/${row.id}`) },
        { label: 'Teaching Setup (Programs, Languages, Hours)', onClick: () => navigate(`/dashboard/admin/teachers/${row.id}#availability`) },
        { label: 'Assign Students', onClick: () => navigate('/dashboard/admin/students') },
        { label: 'View Timetable', onClick: () => navigate(`/dashboard/admin/timetable?teacher=${row.id}`) },
        { label: 'View Trials', onClick: () => navigate('/dashboard/admin/free-trials') },
        { label: 'Deactivate Teacher', onClick: () => openAction('deactivate_teacher', row), disabled: String(row.status) !== 'active' || Boolean(savingAction), danger: true },
        { label: 'Reactivate Teacher', onClick: () => openAction('reactivate_teacher', row), disabled: String(row.status) === 'active' || Boolean(savingAction) },
      ];
    }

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
    if (section === 'students') {
      return [
        { header: 'Student', accessor: (row) => <DetailCell primary={row.name} secondary={row.setupReady ? 'Enrollment ready' : 'Setup incomplete'} /> },
        { header: 'Program', accessor: 'program' },
        { header: 'Teacher', accessor: 'teacher' },
        { header: 'Level', accessor: 'level' },
        statusColumn(),
        { header: 'Next Class', accessor: 'nextClass' },
        createActionsColumn('Student', primaryAction, actions),
      ];
    }

    if (section === 'teachers') {
      return [
        { header: 'Teacher', accessor: (row) => <DetailCell primary={row.name} secondary={row.email} /> },
        { header: 'Specialization', accessor: 'specialization' },
        { header: 'Students', accessor: 'students' },
        { header: 'Trials', accessor: 'trials' },
        { header: 'Availability', accessor: 'availability' },
        statusColumn(),
        createActionsColumn('Teacher', primaryAction, actions),
      ];
    }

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
        { header: 'Class', accessor: 'className' },
        { header: 'Teacher', accessor: 'teacher' },
        { header: 'Students', accessor: 'students' },
        { header: 'Teacher report?', accessor: (row) => <StatusBadge label={String(row.reportSubmitted)} tone={statusTone(String(row.reportSubmitted))} /> },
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
        { header: 'Parent Follow-up', accessor: (row) => (row.status === 'absent' || row.status === 'late' ? <StatusBadge label="Needs parent follow-up" tone="warning" /> : 'Not required') },
        createActionsColumn('Attendance', primaryAction, actions),
      ];
    }

    if (section === 'payments') {
      return [
        { header: 'Student', accessor: 'student' },
        { header: 'Program', accessor: 'program' },
        { header: 'Package', accessor: 'packageName' },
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
  }, [canSetStudentProgram, section, navigate, rows]);

  const visibleRows = section === 'reports'
    ? rows.filter((row) => row.category === activeReportTab)
    : rows;
  const visibleActive = visibleRows.filter((row) => ['active', 'present', 'paid', 'completed'].includes(String(row.status).toLowerCase())).length;
  const visiblePending = visibleRows.filter((row) => ['pending', 'setup pending', 'scheduled', 'late'].includes(String(row.status).toLowerCase())).length;
  const visibleRisk = visibleRows.filter((row) => ['absent', 'overdue', 'cancelled'].includes(String(row.status).toLowerCase())).length;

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
            {section === 'teachers' && (role === 'super_admin' || role === 'admin') && <ActionButton variant="copper" onClick={() => navigate('/dashboard/admin/teachers/new')}><Icon name="plus" size={17} /><DashboardText>Add Teacher</DashboardText></ActionButton>}
            {section === 'settings' && <ActionButton variant="copper" onClick={() => { setSelectedRow({ id: '', area: activeSettingsTab, value: '{\n  "enabled": true\n}' }); setActiveAction(activeSettingsTab === 'Programs' ? 'edit_program' : 'save_setting'); }}>{activeSettingsTab === 'Programs' ? 'Add Program' : 'Save Setting'}</ActionButton>}
            <ActionButton variant="secondary" onClick={() => exportRows(section, visibleRows)}>
              <Icon name="download" size={18} />
              <DashboardText>{page.exportLabel}</DashboardText>
            </ActionButton>
          </div>
        )}
      />

      <div className="dashboard-stats-grid">
        {stats.map((stat) => <StatCard key={stat.label} {...stat} />)}
      </div>

      {section === 'reports' && (
        <div className="admin-tabs" role="tablist" aria-label="Report sections">
          {reportTabs.map((tab) => (
            <button key={tab} type="button" className={activeReportTab === tab ? 'is-active' : ''} onClick={() => setActiveReportTab(tab)}><DashboardText>{tab}</DashboardText></button>
          ))}
        </div>
      )}

      {section === 'settings' && (
        <div className="admin-tabs admin-tabs--settings" role="tablist" aria-label="Settings sections">
          {settingsTabs.map((tab) => (
            <button key={tab} type="button" className={activeSettingsTab === tab ? 'is-active' : ''} onClick={() => setActiveSettingsTab(tab)}><DashboardText>{tab}</DashboardText></button>
          ))}
        </div>
      )}

      {loadError && <p className="dashboard-inline-error">{loadError}</p>}

      {section === 'settings' && activeSettingsTab !== 'Roles & Permissions' ? (
        <SectionCard
          title={activeSettingsTab}
          subtitle="Persist non-secret academy defaults. Secrets remain in Supabase Edge Function settings."
          action={<ActionButton variant="copper" onClick={() => { setSelectedRow({ id: '', area: activeSettingsTab, value: '{\n  "enabled": true\n}' }); setActiveAction(activeSettingsTab === 'Programs' ? 'edit_program' : 'save_setting'); }}>{activeSettingsTab === 'Programs' ? 'Add Program' : 'Save Setting'}</ActionButton>}
        >
          <div className="admin-settings-panel">
            <p className="dashboard-empty-copy"><DashboardText>Use the action button to save</DashboardText> {activeSettingsTab === 'Programs' ? 'program records' : 'non-secret JSON configuration'} <DashboardText>to Supabase.</DashboardText></p>
            {activeSettingsTab === 'Integrations' && <p className="dashboard-inline-error"><DashboardText>Email and WhatsApp secrets are intentionally not stored here. Configure them as Edge Function secrets.</DashboardText></p>}
          </div>
        </SectionCard>
      ) : (
        <div className={section === 'reports' ? 'dashboard-grid dashboard-grid--two' : ''}>
          <SectionCard
            title={section === 'settings' ? 'Roles & Permissions' : page.title}
            subtitle={section === 'settings' ? 'Role defaults for dashboard access and operational permissions.' : `${page.title} operational records`}
          >
            <BasicTable
              rows={visibleRows}
              columns={columns}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              enableProgramFilter={['students', 'free-trials', 'classes', 'attendance', 'payments'].includes(section)}
            />
          </SectionCard>

          {section === 'reports' && (
            <SectionCard title="Health Snapshot" subtitle={`${activeReportTab} report signals`}>
              {visibleRows.length ? (
                <div className="dashboard-insight-list">
                  <ProgressBar value={Math.round((visibleActive / visibleRows.length) * 100)} label="Completed report records" />
                  <ProgressBar value={Math.round((visiblePending / visibleRows.length) * 100)} label="Pending report records" />
                  <ProgressBar value={Math.round((visibleRisk / visibleRows.length) * 100)} label="Records requiring attention" />
                </div>
              ) : (
                <EmptyState title="No report data yet" description="Supabase report records will appear here when available." />
              )}
            </SectionCard>
          )}
        </div>
      )}

      {bookingTarget && section === 'students' && (
        <BookingWizard
          mode={bookingTarget.mode}
          studentId={bookingTarget.studentId}
          onClose={() => { setBookingTarget(null); void loadStudentRows(); }}
          onDone={() => {
            setBookingTarget(null);
            notify(bookingTarget.mode === 'recurring' ? 'Student schedule updated.' : 'Booking confirmed.', 'success');
            void loadStudentRows();
          }}
        />
      )}

      {selectedRow && activeAction && section === 'students' && (
        <StudentActionDrawer
          action={activeAction}
          row={selectedRow}
          teachers={teachers}
          programs={programs}
          attendanceRecords={attendanceRecords}
          paymentRecords={paymentRecords}
          recordTab={studentRecordTab}
          saving={savingAction}
          onRecordTabChange={setStudentRecordTab}
          onClose={closeAction}
          onNavigateRecord={() => navigate(`/dashboard/admin/students/${selectedRow.id}`)}
          onSubmit={handleStudentActionSubmit}
        />
      )}

      {selectedRow && activeAction === 'view_details' && section === 'teachers' && (
        <TeacherProfileDrawer
          row={selectedRow}
          onClose={closeAction}
          onViewStudents={() => {
            closeAction();
            navigate('/dashboard/admin/students');
          }}
          onViewSchedule={() => {
            closeAction();
            navigate('/dashboard/admin/classes');
          }}
        />
      )}

      {selectedRow && activeAction === 'update_availability' && section === 'teachers' && (
        <TeacherAvailabilityDrawer
          row={selectedRow}
          saving={savingAction}
          onClose={closeAction}
          onSubmit={handleAdminActionSubmit}
        />
      )}

      {selectedRow && activeAction && section !== 'students' && !(section === 'teachers' && ['view_details', 'update_availability'].includes(activeAction)) && (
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

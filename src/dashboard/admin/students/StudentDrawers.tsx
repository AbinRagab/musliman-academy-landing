// Student action drawers (record, setup, program, teacher, schedule, level, attendance, payments, deactivate).
// Moved unchanged from AdminSectionPage.tsx in Phase 5A (B-6.11b); the forms and saves are the same.
import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import ActionButton from '../../components/ActionButton';
import DashboardDrawer from '../../components/DashboardDrawer';
import EmptyState from '../../components/EmptyState';
import ProgramSelect from '../../components/ProgramSelect';
import StatusBadge from '../../components/StatusBadge';
import TeacherSetupStatus from '../../components/scheduling/TeacherSetupStatus';
import TeacherOnboardingGate from './TeacherOnboardingGate';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { ACCOUNT_REASON_MIN_LENGTH } from '../../services/accountReason';
import type {
  StudentActionTeacher,
  StudentAttendanceRecord,
  StudentPaymentRecord,
  StudentProgramOption,
  StudentSchedulePayload,
} from '../../services/studentsService';
import { isUuid, statusTone, type AdminActionType, type GenericRow } from '../shared/adminRows';
import { FieldValue } from '../shared/adminUi';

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

const studentRecordTabs = ['Overview', 'Personal & Parent Info', 'Academic Setup', 'Schedule', 'Attendance', 'Payments', 'Notes'] as const;
export type StudentRecordDrawerTab = (typeof studentRecordTabs)[number];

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

export function StudentActionDrawer({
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
  // students.assigned_teacher_id holds teachers.id; the teacher select uses dashboard profile ids.
  const selectedTeacher = teachers.find((teacher) => teacher.teacherId === row.assignedTeacherId || teacher.profileId === row.assignedTeacherId);
  const currentTeacherProfileId = selectedTeacher?.profileId || '';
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
  const [choice, setChoice] = useState({ teacherProfileId: currentTeacherProfileId, programId: String(row.programId || '') });
  const [teacherBlocked, setTeacherBlocked] = useState(false);
  const [onboardingBlocked, setOnboardingBlocked] = useState(false);
  const chosenTeacherId = teachers.find((teacher) => teacher.profileId === choice.teacherProfileId)?.teacherId || '';
  const teacherChanged = choice.teacherProfileId !== currentTeacherProfileId;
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
        <div className="admin-tabs" role="tablist" aria-label={t('Student record sections')}>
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
                <strong>{record.classDate || record.marked_at || t('Class date not recorded')}</strong>
                <span>{record.classTime || '-'} - {record.notes || t('No note')}</span>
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
                <span>{payment.payment_date || t('No payment date')} - {payment.payment_method || t('Method not recorded')}</span>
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
              <strong>{record.classDate || record.marked_at || t('Date not recorded')}</strong>
              <span>{record.notes || t('No note')}</span>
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
              <span>{payment.payment_date || t('No payment date')} <DashboardText>- next due</DashboardText> {payment.next_due_date || '-'}</span>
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
        <button className="dashboard-modal__backdrop" type="button" aria-label={t('Close deactivation confirmation')} onClick={onClose} />
        <section className="dashboard-modal__panel dashboard-modal__panel--small">
          <div className="dashboard-modal__header">
            <div>
              <h2><DashboardText>Deactivate Student</DashboardText></h2>
              <p><DashboardText>This changes status only. Student records, attendance, and payments are not deleted.</DashboardText></p>
            </div>
            <button type="button" className="dashboard-icon-button" aria-label={t('Close')} onClick={onClose}><Icon name="x" /></button>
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
          <ActionButton type="submit" form={formId} variant="copper" disabled={saving || !canWrite || ((action === 'set_schedule' && teacherBlocked) || (action === 'complete_setup' && teacherChanged && onboardingBlocked))}>{saving ? 'Saving' : 'Save'}</ActionButton>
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
            <label><span><DashboardText>Teacher</DashboardText></span><select name="teacherProfileId" defaultValue={currentTeacherProfileId} required={action === 'assign_teacher' || action === 'set_schedule'}><option value=""><DashboardText>Unassigned</DashboardText></option>{teachers.map((teacher) => <option key={teacher.teacherId} value={teacher.profileId}>{teacher.full_name}{teacher.email ? `  ${teacher.email}` : ''}</option>)}</select></label>
            {action === 'assign_teacher' && <label><span><DashboardText>Current program</DashboardText></span><input value={String(row.program)} readOnly /></label>}
            {/* Set Schedule books weekly classes: the booking rules and Preparation Mode apply, as before (safeguard 2).
                Complete Setup with a new teacher is an assignment: the database eligibility rule applies (Phase 5D). */}
            {chosenTeacherId && action === 'set_schedule' && (
              <TeacherSetupStatus teacherId={chosenTeacherId} programId={choice.programId || null} learner={{ studentId: String(row.id) }} onBlockedChange={setTeacherBlocked} />
            )}
            {chosenTeacherId && teacherChanged && action === 'complete_setup' && canWrite && (
              <TeacherOnboardingGate studentId={String(row.id)} teacherId={chosenTeacherId} onBlockedChange={setOnboardingBlocked} />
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
          <section className="weekly-schedule-builder" aria-label={t('Weekly class schedule')}>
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

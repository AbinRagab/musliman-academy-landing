// Phase 5A: the Students workspace. Server paging with the exact filtered total, filters that run in the
// database, export of every matching row, and a readiness state per student whose missing items open the
// action that fixes them. Student actions and their saves are unchanged from the former AdminSectionPage.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { type DashboardMenuAction, type DashboardPrimaryAction } from '../../components/DashboardActionMenu';
import DashboardPageHeader from '../../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../../components/DataTable';
import SectionCard from '../../components/SectionCard';
import StatusBadge from '../../components/StatusBadge';
import Toast, { type ToastMessage } from '../../components/Toast';
import BookingWizard from '../../components/scheduling/BookingWizard';
import { Button, DataState, Pagination } from '../../components/ui';
import { useAuth, type AuthRole } from '../../auth/AuthProvider';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { isMeaningfulAccountReason } from '../../services/accountReason';
import {
  EMPTY_STUDENT_FILTERS,
  fetchAllStudents,
  fetchStudentCounts,
  fetchStudentDirectoryRow,
  fetchStudentsPage,
  type StudentCounts,
  type StudentDirectoryRow,
  type StudentFilters,
  type StudentReadinessFilter,
  type StudentSort,
} from '../../services/studentDirectoryService';
import {
  assignStudentTeacher,
  deactivateStudent,
  fetchStudentActionLookups,
  fetchStudentAttendanceRecords,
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
} from '../../services/studentsService';
import { listTeachingLanguages, type TeachingLanguage } from '../../services/timetableService';
import ReadinessCell from '../people/ReadinessCell';
import type { StudentFix } from '../people/readiness';
import { usePagedQuery } from '../people/usePagedQuery';
import { createActionsColumn } from '../shared/adminColumns';
import { downloadCsv, isUuid, statusTone, type AdminActionType, type GenericRow } from '../shared/adminRows';
import { DetailCell } from '../shared/adminUi';
import { StudentActionDrawer, type StudentRecordDrawerTab } from './StudentDrawers';
import StudentLanguageDrawer from './StudentLanguageDrawer';
import AddStudentDrawer from './AddStudentDrawer';

const PAGE_SIZES = [25, 50, 100];
const studentProgramManagerRoles: AuthRole[] = ['super_admin', 'admin', 'academic_manager'];

const STUDENT_READINESS_OPTIONS: Array<{ value: StudentReadinessFilter; label: string }> = [
  { value: 'all', label: 'Any readiness' },
  { value: 'ready', label: 'Ready' },
  { value: 'needs_setup', label: 'Needs setup' },
  { value: 'no_program', label: 'No program' },
  { value: 'no_language', label: 'No teaching language' },
  { value: 'no_teacher', label: 'No teacher' },
  { value: 'no_timezone', label: 'No time zone' },
  { value: 'no_schedule', label: 'No weekly schedule' },
  { value: 'no_learner_type', label: 'No learner type' },
  { value: 'no_guardian', label: 'Child without a guardian' },
];
const STUDENT_FIXES: StudentFix[] = ['set_program', 'set_language', 'set_learner_type', 'assign_teacher', 'set_timezone', 'set_schedule', 'link_guardian'];

const SORTS: Array<{ value: StudentSort; label: string }> = [
  { value: 'created_desc', label: 'Newest first' },
  { value: 'created_asc', label: 'Oldest first' },
  { value: 'name_asc', label: 'Name A-Z' },
];

/** Filters seeded from the address (?teacher=, ?readiness=, ?status=, ?program=, ?language=) so other pages can link here. */
function filtersFromParams(params: URLSearchParams): StudentFilters {
  const readiness = params.get('readiness') as StudentReadinessFilter | null;
  return {
    ...EMPTY_STUDENT_FILTERS,
    status: params.get('status') || 'all',
    program: params.get('program') || 'all',
    teacher: params.get('teacher') || 'all',
    language: params.get('language') || 'all',
    readiness: readiness && STUDENT_READINESS_OPTIONS.some((option) => option.value === readiness) ? readiness : 'all',
  };
}

/** The row shape the existing student action drawers read (unchanged keys). */
function toActionRow(row: StudentDirectoryRow): GenericRow {
  return {
    id: row.id,
    name: row.name,
    programId: row.programId,
    program: row.programName || 'Program not assigned',
    assignedTeacherId: row.assignedTeacherId,
    teacher: row.teacherName || 'Teacher unassigned',
    level: row.level || 'Placement pending',
    status: row.status,
    nextClass: row.nextClass || 'Schedule pending',
    scheduleNotes: row.scheduleNotes,
    startDate: row.startDate,
    setupReady: row.readiness.state === 'ready',
  };
}

export default function StudentsWorkspace() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { role } = useAuth();
  const { t, language } = useDashboardLanguage();
  const { programLabel, labelledPrograms } = useCatalogLabels();
  const [filters, setFilters] = useState<StudentFilters>(() => filtersFromParams(params));
  const [searchDraft, setSearchDraft] = useState('');
  const [sort, setSort] = useState<StudentSort>('created_desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [counts, setCounts] = useState<StudentCounts | null>(null);
  const [countsKey, setCountsKey] = useState(0);
  const [teachers, setTeachers] = useState<StudentActionTeacher[]>([]);
  const [programs, setPrograms] = useState<StudentProgramOption[]>([]);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [selected, setSelected] = useState<StudentDirectoryRow | null>(null);
  const [action, setAction] = useState<AdminActionType | null>(null);
  const [languageTarget, setLanguageTarget] = useState<StudentDirectoryRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [bookingTarget, setBookingTarget] = useState<{ mode: 'regular' | 'recurring'; studentId: string } | null>(null);
  const [recordTab, setRecordTab] = useState<StudentRecordDrawerTab>('Overview');
  const [attendanceRecords, setAttendanceRecords] = useState<StudentAttendanceRecord[]>([]);
  const [paymentRecords, setPaymentRecords] = useState<StudentPaymentRecord[]>([]);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const canSetStudentProgram = Boolean(role && studentProgramManagerRoles.includes(role));
  const canAddStudent = Boolean(role && ['super_admin', 'admin', 'academic_manager'].includes(role));
  const notify = (message: string, type: ToastMessage['type'] = 'info') => setToast({ type, message });

  // Search runs in the database: wait for a short pause in typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((current) => (current.search === searchDraft ? current : { ...current, search: searchDraft })), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);
  useEffect(() => setPage(1), [filters, sort, pageSize]);

  const listKey = JSON.stringify([filters, sort, page, pageSize]);
  const { state, page: current, reload } = usePagedQuery(() => fetchStudentsPage(filters, sort, pageSize, (page - 1) * pageSize), listKey);

  useEffect(() => {
    fetchStudentCounts().then(setCounts).catch(() => setCounts(null));
  }, [countsKey]);

  useEffect(() => {
    fetchStudentActionLookups()
      .then((lookups) => { setTeachers(lookups.teachers); setPrograms(lookups.programs); })
      .catch(() => { setTeachers([]); setPrograms([]); });
    listTeachingLanguages().then(setLanguages).catch(() => setLanguages([]));
  }, []);

  useEffect(() => {
    if (!selected || !action) { setAttendanceRecords([]); setPaymentRecords([]); return; }
    if (action === 'view_record' || action === 'view_attendance') fetchStudentAttendanceRecords(selected.id).then(setAttendanceRecords).catch(() => setAttendanceRecords([]));
    if (action === 'view_record' || action === 'view_payments') fetchStudentPaymentRecords(selected.id).then(setPaymentRecords).catch(() => setPaymentRecords([]));
  }, [action, selected]);

  const languageName = (code: string | null) => {
    if (!code) return '';
    const entry = languages.find((item) => item.code === code);
    return entry ? (language === 'ar' ? entry.name_ar : entry.name_en) : code;
  };

  function refresh() {
    reload();
    setCountsKey((value) => value + 1);
  }

  function openAction(next: AdminActionType, row: StudentDirectoryRow) {
    setSelected(row);
    setAction(next);
    if (next === 'view_record') setRecordTab('Overview');
  }

  function closeAction() {
    setSelected(null);
    setAction(null);
    setSaving(false);
  }

  function fix(row: StudentDirectoryRow, item: StudentFix) {
    if (item === 'set_program') openAction(canSetStudentProgram ? 'set_program' : 'complete_setup', row);
    else if (item === 'assign_teacher') openAction('assign_teacher', row);
    else if (item === 'set_schedule') setBookingTarget({ mode: 'recurring', studentId: row.id });
    else if (item === 'link_guardian') navigate(`/dashboard/admin/students/${row.id}#family`);
    else setLanguageTarget(row);
  }

  // ?open=<student id>&fix=<item>: the student profile links here to open the screen that fixes one readiness item.
  const openId = params.get('open');
  const openFix = params.get('fix') as StudentFix | null;
  useEffect(() => {
    if (!openId || !isUuid(openId) || !openFix || !STUDENT_FIXES.includes(openFix)) return;
    let cancelled = false;
    fetchStudentDirectoryRow(openId)
      .then((row) => { if (!cancelled && row) fix(row, openFix); })
      .catch(() => { if (!cancelled) notify('The student could not be loaded.', 'error'); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, openFix]);

  async function submitAction(formData: FormData) {
    if (!selected || !action || !isUuid(selected.id)) {
      notify('This action requires a live Supabase student record.', 'error');
      return;
    }
    const studentId = selected.id;
    setSaving(true);
    try {
      if (action === 'set_program') {
        const programId = String(formData.get('programId') || '');
        if (!programId) { notify('Select a program before saving.', 'error'); return; }
        await updateStudentProgram(studentId, programId, String(formData.get('notes') || ''));
        notify('Program updated successfully.', 'success');
      }
      if (action === 'assign_teacher') {
        const teacherProfileId = String(formData.get('teacherProfileId') || '');
        if (!teacherProfileId) { notify('Select a teacher before saving.', 'error'); return; }
        if (!isUuid(teacherProfileId)) { notify('Select a valid teacher before saving.', 'error'); return; }
        if (!teachers.some((teacher) => teacher.profileId === teacherProfileId)) { notify('Selected teacher is not an active teacher record.', 'error'); return; }
        await assignStudentTeacher(studentId, teacherProfileId, String(formData.get('notes') || ''));
        notify('Teacher assigned successfully.', 'success');
      }
      if (action === 'complete_setup') {
        await updateStudentSetup(studentId, {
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
      if (action === 'set_schedule') {
        let schedules: StudentSchedulePayload[] = [];
        try { schedules = JSON.parse(String(formData.get('scheduleRows') || '[]')) as StudentSchedulePayload[]; } catch { notify('Please add at least one class day.', 'error'); return; }
        if (!schedules.length) { notify('Please add at least one class day.', 'error'); return; }
        if (!String(formData.get('teacherProfileId') || '')) { notify('Teacher is required before setting a schedule.', 'error'); return; }
        const programId = String(formData.get('programId') || selected.programId || '');
        if (!programId) { notify('Program is required before setting a schedule.', 'error'); return; }
        await updateStudentSchedule(studentId, {
          teacherProfileId: String(formData.get('teacherProfileId') || '') || null,
          programId,
          schedules,
          timezone: String(formData.get('timezone') || ''),
          startDate: String(formData.get('startDate') || ''),
          notes: String(formData.get('notes') || ''),
        });
        notify('Student schedule updated.', 'success');
      }
      if (action === 'update_level') {
        await updateStudentLevel(studentId, String(formData.get('level') || ''), String(formData.get('notes') || ''));
        notify('Student level updated.', 'success');
      }
      if (action === 'deactivate_student') {
        if (!isMeaningfulAccountReason(String(formData.get('reason') || ''))) { notify('Enter a reason of at least 10 characters that explains the change.', 'error'); return; }
        await deactivateStudent(studentId, String(formData.get('reason') || ''));
        notify('Student deactivated.', 'success');
      }
      refresh();
      closeAction();
    } catch (error) {
      if (import.meta.env.DEV) console.error('Student action failed:', error);
      const message = error instanceof Error ? error.message : '';
      const errorByAction: Partial<Record<AdminActionType, string>> = {
        set_program: 'Failed to update program. Please try again.',
        assign_teacher: message === 'Assignment saved but verification failed.' ? message : 'Failed to assign teacher. Please contact admin.',
        complete_setup: 'Failed to update student setup. Please try again.',
        set_schedule: message || 'Unable to save schedule.',
        update_level: 'Failed to update student level. Please try again.',
        deactivate_student: 'Failed to deactivate student. Please try again.',
      };
      notify(errorByAction[action] || 'Unable to complete action. Please try again.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function exportList() {
    setExporting(true);
    try {
      const rows = await fetchAllStudents(filters, sort);
      downloadCsv('students', ['Student', 'Status', 'Readiness', 'Missing', 'Program', 'Teaching language', 'Teacher', 'Level', 'Time zone', 'Learner type', 'Next class', 'Start date', 'Created'],
        rows.map((row) => [row.name, row.status, row.readiness.state, row.readiness.missing.map((item) => item.label).join('; '), row.programName || '', row.teachingLanguage || '', row.teacherName || '', row.level || '', row.timezone || '', row.learnerType || '', row.nextClass || '', row.startDate || '', row.createdAt]));
      notify(t('{{count}} students exported.', { count: rows.length }), 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Students could not be exported. Please try again.', 'error');
    } finally {
      setExporting(false);
    }
  }

  const rowById = useMemo(() => new Map((current?.rows || []).map((row) => [row.id, row])), [current]);
  const primary = (row: GenericRow): DashboardPrimaryAction => ({ label: 'Open Record', onClick: () => { const found = rowById.get(String(row.id)); if (found) openAction('view_record', found); }, variant: 'primary' });
  const menu = (row: GenericRow): DashboardMenuAction[] => {
    const found = rowById.get(String(row.id));
    if (!found) return [];
    const canWrite = isUuid(found.id);
    return [
      { label: 'Open Full Page', onClick: () => navigate(`/dashboard/admin/students/${found.id}`) },
      { label: 'Complete Setup', onClick: () => openAction('complete_setup', found), disabled: found.readiness.state === 'ready' || !canWrite },
      { label: 'Set Program', onClick: () => openAction('set_program', found), disabled: !canWrite, hidden: !canSetStudentProgram },
      { label: 'Set teaching language and time zone', onClick: () => setLanguageTarget(found), disabled: !canWrite },
      { label: 'Assign Teacher', onClick: () => openAction('assign_teacher', found), disabled: !canWrite },
      { label: 'Book Session', onClick: () => setBookingTarget({ mode: 'regular', studentId: found.id }), disabled: !canWrite },
      { label: 'Set Schedule', onClick: () => setBookingTarget({ mode: 'recurring', studentId: found.id }), disabled: !canWrite },
      { label: 'View Timetable', onClick: () => navigate(`/dashboard/admin/timetable?student=${found.id}`) },
      { label: 'Update Level', onClick: () => openAction('update_level', found), disabled: !canWrite },
      { label: 'View Attendance', onClick: () => openAction('view_attendance', found) },
      { label: 'View Payments', onClick: () => openAction('view_payments', found) },
      { label: 'Deactivate Student', onClick: () => openAction('deactivate_student', found), disabled: !canWrite || found.status !== 'active', danger: true },
    ];
  };

  const columns: Array<DataTableColumn<GenericRow>> = [
    { header: 'Student', accessor: (row) => <DetailCell primary={String(row.name)} secondary={row.learnerType ? t(row.learnerType === 'child' ? 'Child learner' : 'Adult learner') : null} /> },
    { header: 'Program', accessor: (row) => (row.programId ? programLabel(String(row.programId), String(row.programName || '')) : <span className="people-missing">{t('Program not assigned')}</span>) },
    { header: 'Teaching language', accessor: (row) => (row.teachingLanguage ? languageName(String(row.teachingLanguage)) : <span className="people-missing">{t('Not set')}</span>) },
    { header: 'Teacher', accessor: (row) => (row.teacherName ? String(row.teacherName) : <span className="people-missing">{t('Teacher unassigned')}</span>) },
    { header: 'Next Class', accessor: (row) => (row.nextClass ? String(row.nextClass) : <span className="people-missing">{t('Schedule pending')}</span>) },
    { header: 'Readiness', accessor: (row) => { const found = rowById.get(String(row.id)); return found ? <ReadinessCell readiness={found.readiness} onFix={(item) => fix(found, item)} /> : null; } },
    { header: 'Status', accessor: (row) => <StatusBadge label={String(row.status || '-')} tone={statusTone(String(row.status || ''))} /> },
    createActionsColumn('Student', primary, menu),
  ];
  const tableRows: GenericRow[] = (current?.rows || []).map((row) => ({
    id: row.id, name: row.name, learnerType: row.learnerType, programId: row.programId, programName: row.programName,
    teachingLanguage: row.teachingLanguage, teacherName: row.teacherName, nextClass: row.nextClass, status: row.status,
  }));

  const total = current?.total ?? 0;
  const anyFilter = JSON.stringify(filters) !== JSON.stringify(EMPTY_STUDENT_FILTERS);
  const status = !current && state.status === 'loading' ? 'loading' : !current && state.status === 'error' ? 'error' : total === 0 ? 'empty' : 'ready';
  const setFilter = <K extends keyof StudentFilters>(key: K, value: StudentFilters[K]) => setFilters((existing) => ({ ...existing, [key]: value }));

  return (
    <div className="dashboard-page dashboard-page--management dashboard-page--students">
      <Toast toast={toast} onClose={() => setToast(null)} />
      <DashboardPageHeader
        eyebrow="STUDENT MANAGEMENT"
        title="Students"
        subtitle="Every enrolled learner with program, teaching language, teacher, schedule and what is still missing."
        action={(
          <div className="dashboard-page-actions">
            {canAddStudent && <Button variant="copper" iconStart="plus" onClick={() => setAdding(true)}>{t('Add student')}</Button>}
            <Button variant="secondary" iconStart="download" disabled={!total || exporting} onClick={() => void exportList()}>{t(exporting ? 'Exporting…' : 'Export Students')}</Button>
            <Button variant="secondary" iconStart="refresh" onClick={refresh}>{t('Refresh')}</Button>
          </div>
        )}
      />

      <SectionCard className="people-workspace">
        <div className="people-summary" aria-live="polite">
          <button type="button" className={!anyFilter ? 'is-active' : ''} onClick={() => { setSearchDraft(''); setFilters(EMPTY_STUDENT_FILTERS); }}>
            <strong>{counts ? counts.all : '…'}</strong> {t('All students')}
          </button>
          <button type="button" className={filters.status === 'active' && filters.readiness === 'all' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_STUDENT_FILTERS, search: filters.search, status: 'active' })}>
            <strong>{counts ? counts.active : '…'}</strong> {t('Active')}
          </button>
          <button type="button" className={filters.status === 'active' && filters.readiness === 'needs_setup' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_STUDENT_FILTERS, search: filters.search, status: 'active', readiness: 'needs_setup' })}>
            <strong>{counts ? counts.needsSetup : '…'}</strong> {t('Active, needs setup')}
          </button>
          <button type="button" className={filters.status === 'inactive' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_STUDENT_FILTERS, search: filters.search, status: 'inactive' })}>
            <strong>{counts ? counts.inactive : '…'}</strong> {t('Inactive')}
          </button>
        </div>

        <div className="dashboard-filters dashboard-filters--inline people-filters">
          <label>
            <span>{t('Search')}</span>
            <input type="search" value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder={t('Name, email, phone or country')} />
          </label>
          <label>
            <span>{t('Status')}</span>
            <select value={filters.status} onChange={(event) => setFilter('status', event.target.value)}>
              <option value="all">{t('All statuses')}</option>
              <option value="active">{t('Active')}</option>
              <option value="inactive">{t('Inactive')}</option>
            </select>
          </label>
          <label>
            <span>{t('Program')}</span>
            <select value={filters.program} onChange={(event) => setFilter('program', event.target.value)}>
              <option value="all">{t('All programs')}</option>
              <option value="none">{t('No program')}</option>
              {labelledPrograms.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Teaching language')}</span>
            <select value={filters.language} onChange={(event) => setFilter('language', event.target.value)}>
              <option value="all">{t('All languages')}</option>
              <option value="none">{t('No teaching language')}</option>
              {languages.map((entry) => <option key={entry.code} value={entry.code}>{language === 'ar' ? entry.name_ar : entry.name_en}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Teacher')}</span>
            <select value={filters.teacher} onChange={(event) => setFilter('teacher', event.target.value)}>
              <option value="all">{t('All teachers')}</option>
              <option value="unassigned">{t('Teacher unassigned')}</option>
              {teachers.map((teacher) => <option key={teacher.teacherId} value={teacher.teacherId}>{teacher.full_name}</option>)}
              {filters.teacher !== 'all' && filters.teacher !== 'unassigned' && !teachers.some((teacher) => teacher.teacherId === filters.teacher) && <option value={filters.teacher}>{t('Selected teacher')}</option>}
            </select>
          </label>
          <label>
            <span>{t('Readiness')}</span>
            <select value={filters.readiness} onChange={(event) => setFilter('readiness', event.target.value as StudentReadinessFilter)}>
              {STUDENT_READINESS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
            </select>
          </label>
        </div>

        <DataState
          status={status}
          subject="students"
          error={t('Live students could not be loaded. No student records are displayed.')}
          onRetry={reload}
          emptyTitle={anyFilter ? 'No students match these filters' : 'No students yet'}
          emptyDescription={anyFilter ? '' : 'Learners appear here after enrolment from Admissions.'}
          emptyAction={anyFilter ? <Button variant="secondary" size="sm" onClick={() => { setSearchDraft(''); setFilters(EMPTY_STUDENT_FILTERS); }}>{t('Clear filters')}</Button> : undefined}
          skeletonRows={6}
        >
          <div className="admissions-toolbar__row">
            <p className="admissions-toolbar__summary" aria-live="polite">
              <strong>{t('{{count}} students', { count: total })}</strong>
              {state.status === 'loading' && current && <span className="dashboard-loading" role="status">{t('Updating…')}</span>}
              {state.status === 'error' && current && <span className="dashboard-inline-error" role="alert">{t('The list could not be updated. Showing the last loaded page.')}</span>}
            </p>
            <div className="admissions-list-controls">
              <label>
                {t('Sort')}
                <select value={sort} onChange={(event) => setSort(event.target.value as StudentSort)}>
                  {SORTS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
                </select>
              </label>
              <label>
                {t('Rows')}
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                  {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
            </div>
          </div>
          <DataTable columns={columns} rows={tableRows} getRowKey={(row) => String(row.id)} />
          <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} label="Students pages" />
        </DataState>
      </SectionCard>

      {bookingTarget && (
        <BookingWizard
          mode={bookingTarget.mode}
          studentId={bookingTarget.studentId}
          onClose={() => { setBookingTarget(null); refresh(); }}
          onDone={() => {
            notify(bookingTarget.mode === 'recurring' ? 'Student schedule updated.' : 'Booking confirmed.', 'success');
            setBookingTarget(null);
            refresh();
          }}
        />
      )}

      {adding && (
        <AddStudentDrawer
          languages={languages}
          onClose={() => setAdding(false)}
          onCreated={(studentId) => { setAdding(false); refresh(); navigate(`/dashboard/admin/students/${studentId}`); }}
        />
      )}

      {languageTarget && (
        <StudentLanguageDrawer
          student={languageTarget}
          languages={languages}
          onClose={() => setLanguageTarget(null)}
          onSaved={() => { setLanguageTarget(null); notify('Teaching language and time zone saved.', 'success'); refresh(); }}
        />
      )}

      {selected && action && (
        <StudentActionDrawer
          action={action}
          row={toActionRow(selected)}
          teachers={teachers}
          programs={programs}
          attendanceRecords={attendanceRecords}
          paymentRecords={paymentRecords}
          recordTab={recordTab}
          saving={saving}
          onRecordTabChange={setRecordTab}
          onClose={closeAction}
          onNavigateRecord={() => navigate(`/dashboard/admin/students/${selected.id}`)}
          onSubmit={submitAction}
        />
      )}
    </div>
  );
}

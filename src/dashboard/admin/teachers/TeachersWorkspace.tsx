// Phase 5A: the Teachers workspace. Real programs and teaching languages (teacher_program_languages),
// readiness with links to the screen that fixes each item, server paging with exact totals, filters that run
// in the database, and export of every matching row. Deactivate and reactivate use the same RPC as before.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { type DashboardMenuAction, type DashboardPrimaryAction } from '../../components/DashboardActionMenu';
import DashboardPageHeader from '../../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../../components/DataTable';
import SectionCard from '../../components/SectionCard';
import StatusBadge from '../../components/StatusBadge';
import Toast, { type ToastMessage } from '../../components/Toast';
import { Button, DataState, LtrText, Pagination } from '../../components/ui';
import { useAuth } from '../../auth/AuthProvider';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { updateTeacherStatus } from '../../services/adminOperationsService';
import {
  EMPTY_TEACHER_FILTERS,
  fetchAllTeachers,
  fetchTeacherCounts,
  fetchTeachersPage,
  type TeacherCounts,
  type TeacherDirectoryRow,
  type TeacherFilters,
  type TeacherReadinessFilter,
  type TeacherSort,
} from '../../services/teacherDirectoryService';
import { listTeachingLanguages, type TeachingLanguage } from '../../services/timetableService';
import ReadinessCell from '../people/ReadinessCell';
import type { TeacherFix } from '../people/readiness';
import { usePagedQuery } from '../people/usePagedQuery';
import { createActionsColumn } from '../shared/adminColumns';
import { downloadCsv, statusTone, type GenericRow } from '../shared/adminRows';
import { DetailCell } from '../shared/adminUi';
import { TeacherProfileDrawer, TeachesList, TeacherStatusDrawer } from './TeacherDrawers';

const PAGE_SIZES = [25, 50, 100];

const TEACHER_READINESS_OPTIONS: Array<{ value: TeacherReadinessFilter; label: string }> = [
  { value: 'all', label: 'Any readiness' },
  { value: 'ready', label: 'Ready' },
  { value: 'needs_setup', label: 'Needs setup' },
  { value: 'no_programs', label: 'No programs or languages' },
  { value: 'no_availability', label: 'No weekly availability' },
  { value: 'no_timezone', label: 'No time zone' },
  { value: 'no_account', label: 'No active dashboard account' },
];

function filtersFromParams(params: URLSearchParams): TeacherFilters {
  const readiness = params.get('readiness') as TeacherReadinessFilter | null;
  return {
    ...EMPTY_TEACHER_FILTERS,
    status: params.get('status') || 'all',
    program: params.get('program') || 'all',
    language: params.get('language') || 'all',
    readiness: readiness && TEACHER_READINESS_OPTIONS.some((option) => option.value === readiness) ? readiness : 'all',
  };
}

export default function TeachersWorkspace() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { role } = useAuth();
  const { t, language } = useDashboardLanguage();
  const { programLabel, labelledPrograms } = useCatalogLabels();
  const [filters, setFilters] = useState<TeacherFilters>(() => filtersFromParams(params));
  const [searchDraft, setSearchDraft] = useState('');
  const [sort, setSort] = useState<TeacherSort>('name_asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [counts, setCounts] = useState<TeacherCounts | null>(null);
  const [countsKey, setCountsKey] = useState(0);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [profile, setProfile] = useState<TeacherDirectoryRow | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ teacher: TeacherDirectoryRow; mode: 'deactivate' | 'reactivate' } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const canAddTeacher = role === 'super_admin' || role === 'admin';
  const notify = (message: string, type: ToastMessage['type'] = 'info') => setToast({ type, message });

  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((current) => (current.search === searchDraft ? current : { ...current, search: searchDraft })), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);
  useEffect(() => setPage(1), [filters, sort, pageSize]);

  const listKey = JSON.stringify([filters, sort, page, pageSize]);
  const { state, page: current, reload } = usePagedQuery(() => fetchTeachersPage(filters, sort, pageSize, (page - 1) * pageSize), listKey);

  useEffect(() => {
    fetchTeacherCounts().then(setCounts).catch(() => setCounts(null));
  }, [countsKey]);
  useEffect(() => {
    listTeachingLanguages().then(setLanguages).catch(() => setLanguages([]));
  }, []);

  const languageName = (code: string) => {
    const entry = languages.find((item) => item.code === code);
    return entry ? (language === 'ar' ? entry.name_ar : entry.name_en) : code;
  };

  function refresh() {
    reload();
    setCountsKey((value) => value + 1);
  }

  function fix(teacher: TeacherDirectoryRow, item: TeacherFix) {
    if (item === 'teaching_setup') navigate(`/dashboard/admin/teachers/${teacher.id}#availability`);
    else navigate(`/dashboard/admin/teachers/${teacher.id}`);
  }

  async function changeStatus(reason: string) {
    if (!statusTarget) return;
    const { teacher, mode } = statusTarget;
    await updateTeacherStatus(teacher.id, mode === 'reactivate' ? 'active' : 'inactive', reason);
    setStatusTarget(null);
    notify(mode === 'reactivate' ? 'Teacher reactivated.' : 'Teacher deactivated and future work handled.', 'success');
    refresh();
  }

  async function exportList() {
    setExporting(true);
    try {
      const rows = await fetchAllTeachers(filters, sort);
      downloadCsv('teachers', ['Teacher', 'Email', 'Status', 'Readiness', 'Missing', 'Programs and teaching languages', 'Time zone', 'Weekly availability windows', 'Agreed weekly hours', 'Active students', 'Scheduled trials'],
        rows.map((row) => [
          row.name, row.email || '', row.status, row.readiness.state, row.readiness.missing.map((item) => item.label).join('; '),
          row.teaches.map((entry) => `${entry.programName} (${entry.languages.join('/')})`).join('; '),
          row.timezone || '', row.availabilityCount, row.agreedHoursPerWeek ?? '', row.activeStudents, row.scheduledTrials,
        ]));
      notify(t('{{count}} teachers exported.', { count: rows.length }), 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Teachers could not be exported. Please try again.', 'error');
    } finally {
      setExporting(false);
    }
  }

  const rowById = useMemo(() => new Map((current?.rows || []).map((row) => [row.id, row])), [current]);
  const primary = (row: GenericRow): DashboardPrimaryAction => ({ label: 'View Profile', onClick: () => setProfile(rowById.get(String(row.id)) || null), variant: 'primary' });
  const menu = (row: GenericRow): DashboardMenuAction[] => {
    const found = rowById.get(String(row.id));
    if (!found) return [];
    return [
      { label: 'View Profile', onClick: () => setProfile(found) },
      { label: 'Profile, Metrics and Pay', onClick: () => navigate(`/dashboard/admin/teachers/${found.id}`) },
      { label: 'Teaching Setup (Programs, Languages, Hours)', onClick: () => navigate(`/dashboard/admin/teachers/${found.id}#availability`) },
      { label: 'View students', onClick: () => navigate(`/dashboard/admin/students?teacher=${found.id}`) },
      { label: 'View Timetable', onClick: () => navigate(`/dashboard/admin/timetable?teacher=${found.id}`) },
      { label: 'View Trials', onClick: () => navigate('/dashboard/admin/free-trials') },
      { label: 'Deactivate Teacher', onClick: () => setStatusTarget({ teacher: found, mode: 'deactivate' }), disabled: found.status !== 'active', danger: true },
      { label: 'Reactivate Teacher', onClick: () => setStatusTarget({ teacher: found, mode: 'reactivate' }), disabled: found.status === 'active' },
    ];
  };

  const columns: Array<DataTableColumn<GenericRow>> = [
    { header: 'Teacher', accessor: (row) => <DetailCell primary={String(row.name)} secondary={row.email ? <LtrText>{String(row.email)}</LtrText> : null} /> },
    { header: 'Programs and teaching languages', accessor: (row) => { const found = rowById.get(String(row.id)); return found ? <TeachesList teacher={found} languageName={languageName} /> : null; } },
    { header: 'Active students', accessor: (row) => String(row.activeStudents) },
    { header: 'Scheduled trials', accessor: (row) => String(row.scheduledTrials) },
    { header: 'Readiness', accessor: (row) => { const found = rowById.get(String(row.id)); return found ? <ReadinessCell readiness={found.readiness} onFix={(item) => fix(found, item)} /> : null; } },
    { header: 'Status', accessor: (row) => <StatusBadge label={String(row.status || '-')} tone={statusTone(String(row.status || ''))} /> },
    createActionsColumn('Teacher', primary, menu),
  ];
  const tableRows: GenericRow[] = (current?.rows || []).map((row) => ({
    id: row.id, name: row.name, email: row.email, activeStudents: row.activeStudents, scheduledTrials: row.scheduledTrials, status: row.status,
  }));

  const total = current?.total ?? 0;
  const anyFilter = JSON.stringify(filters) !== JSON.stringify(EMPTY_TEACHER_FILTERS);
  const status = !current && state.status === 'loading' ? 'loading' : !current && state.status === 'error' ? 'error' : total === 0 ? 'empty' : 'ready';
  const setFilter = <K extends keyof TeacherFilters>(key: K, value: TeacherFilters[K]) => setFilters((existing) => ({ ...existing, [key]: value }));

  return (
    <div className="dashboard-page dashboard-page--management dashboard-page--teachers">
      <Toast toast={toast} onClose={() => setToast(null)} />
      <DashboardPageHeader
        eyebrow="ACADEMIC TEAM"
        title="Teachers"
        subtitle="Programs and teaching languages, readiness to teach, and current student load for every teacher."
        action={(
          <div className="dashboard-page-actions">
            {canAddTeacher && <Button variant="copper" iconStart="plus" onClick={() => navigate('/dashboard/admin/teachers/new')}>{t('Add Teacher')}</Button>}
            <Button variant="secondary" iconStart="download" disabled={!total || exporting} onClick={() => void exportList()}>{t(exporting ? 'Exporting…' : 'Export Teachers')}</Button>
            <Button variant="secondary" iconStart="refresh" onClick={refresh}>{t('Refresh')}</Button>
          </div>
        )}
      />

      <SectionCard className="people-workspace">
        <div className="people-summary" aria-live="polite">
          <button type="button" className={!anyFilter ? 'is-active' : ''} onClick={() => { setSearchDraft(''); setFilters(EMPTY_TEACHER_FILTERS); }}>
            <strong>{counts ? counts.all : '…'}</strong> {t('All teachers')}
          </button>
          <button type="button" className={filters.status === 'active' && filters.readiness === 'all' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_TEACHER_FILTERS, search: filters.search, status: 'active' })}>
            <strong>{counts ? counts.active : '…'}</strong> {t('Active')}
          </button>
          <button type="button" className={filters.status === 'active' && filters.readiness === 'needs_setup' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_TEACHER_FILTERS, search: filters.search, status: 'active', readiness: 'needs_setup' })}>
            <strong>{counts ? counts.needsSetup : '…'}</strong> {t('Active, needs setup')}
          </button>
          <button type="button" className={filters.status === 'inactive' ? 'is-active' : ''} onClick={() => setFilters({ ...EMPTY_TEACHER_FILTERS, search: filters.search, status: 'inactive' })}>
            <strong>{counts ? counts.inactive : '…'}</strong> {t('Inactive')}
          </button>
        </div>

        <div className="dashboard-filters dashboard-filters--inline people-filters">
          <label>
            <span>{t('Search')}</span>
            <input type="search" value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder={t('Name, email or phone')} />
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
            <span>{t('Teaches program')}</span>
            <select value={filters.program} onChange={(event) => setFilter('program', event.target.value)}>
              <option value="all">{t('All programs')}</option>
              {labelledPrograms.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Teaching language')}</span>
            <select value={filters.language} onChange={(event) => setFilter('language', event.target.value)}>
              <option value="all">{t('All languages')}</option>
              {languages.map((entry) => <option key={entry.code} value={entry.code}>{language === 'ar' ? entry.name_ar : entry.name_en}</option>)}
            </select>
          </label>
          <label>
            <span>{t('Readiness')}</span>
            <select value={filters.readiness} onChange={(event) => setFilter('readiness', event.target.value as TeacherReadinessFilter)}>
              {TEACHER_READINESS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
            </select>
          </label>
        </div>
        {filters.program !== 'all' && filters.language !== 'all' && (
          <p className="dashboard-list-note">{t('Teachers who teach {{program}} in {{language}}.', { program: programLabel(filters.program, labelledPrograms.find((program) => program.id === filters.program)?.name || ''), language: languageName(filters.language) })}</p>
        )}

        <DataState
          status={status}
          subject="teachers"
          error={t('Live teachers could not be loaded. No teacher records are displayed.')}
          onRetry={reload}
          emptyTitle={anyFilter ? 'No teachers match these filters' : 'No teachers yet'}
          emptyDescription={anyFilter ? '' : 'Add a teacher to start building the academic team.'}
          emptyAction={anyFilter ? <Button variant="secondary" size="sm" onClick={() => { setSearchDraft(''); setFilters(EMPTY_TEACHER_FILTERS); }}>{t('Clear filters')}</Button> : undefined}
          skeletonRows={6}
        >
          <div className="admissions-toolbar__row">
            <p className="admissions-toolbar__summary" aria-live="polite">
              <strong>{t('{{count}} teachers', { count: total })}</strong>
              {state.status === 'loading' && current && <span className="dashboard-loading" role="status">{t('Updating…')}</span>}
              {state.status === 'error' && current && <span className="dashboard-inline-error" role="alert">{t('The list could not be updated. Showing the last loaded page.')}</span>}
            </p>
            <div className="admissions-list-controls">
              <label>
                {t('Sort')}
                <select value={sort} onChange={(event) => setSort(event.target.value as TeacherSort)}>
                  <option value="name_asc">{t('Name A-Z')}</option>
                  <option value="created_desc">{t('Newest first')}</option>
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
          <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} label="Teachers pages" />
        </DataState>
      </SectionCard>

      {profile && (
        <TeacherProfileDrawer
          teacher={profile}
          languageName={languageName}
          onClose={() => setProfile(null)}
          onFix={(item) => fix(profile, item)}
          onViewStudents={() => navigate(`/dashboard/admin/students?teacher=${profile.id}`)}
          onOpenProfile={() => navigate(`/dashboard/admin/teachers/${profile.id}`)}
        />
      )}
      {statusTarget && (
        <TeacherStatusDrawer teacher={statusTarget.teacher} mode={statusTarget.mode} onClose={() => setStatusTarget(null)} onConfirm={changeStatus} />
      )}
    </div>
  );
}

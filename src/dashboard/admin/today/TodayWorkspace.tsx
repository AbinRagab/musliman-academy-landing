import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Icon from '../../../components/Icon';
import ActionButton from '../../components/ActionButton';
import PageHeader from '../../components/ui/PageHeader';
import DashboardActionMenu from '../../components/DashboardActionMenu';
import DashboardDrawer from '../../components/DashboardDrawer';
import DataTable, { type DataTableColumn } from '../../components/DataTable';
import SectionCard from '../../components/SectionCard';
import KpiCard from '../../components/KpiCard';
import StatusBadge from '../../components/StatusBadge';
import Toast, { type ToastMessage } from '../../components/Toast';
import SessionTimeText from '../../components/academy/SessionTimeText';
import { useAuth, type AuthRole } from '../../auth/AuthProvider';
import { canAccessAdminArea, canAccessAdminPath } from '../../auth/accessControl';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { formatDate } from '../../i18n/format';
import { TODAY_KPIS } from '../../kpi/definitions';
import { useDashboardKpis } from '../../kpi/useDashboardKpis';
import { fetchFollowUpsDue, type FollowUpDueRow } from '../../services/leadsService';
import { academyEnrollmentIncomplete, academyOpsOverview, retryAcademyNotification, toAcademyError } from '../../services/academyOpsService';
import { fetchAdminRecentActivity, fetchAdminTodayClasses, type AdminDashboardClass } from '../../services/adminDashboardService';
import { formatMoney, minutesToHours } from '../../services/sessionTime';
import EmailBacklogReview from '../EmailBacklogReview';
import { countryLabel } from '../../i18n/countries';
import { buildTodayModel, canOpen, GROUP_LABELS, type Issue, type IssueDetail, type ListTotals, type Task } from './tasks';
import TodayReadiness from './TodayReadiness';

/**
 * Phase 3: one daily workspace under Overview, replacing the separate Dashboard and Operations pages.
 * Both URLs (/dashboard/admin and /dashboard/admin/operations) open it; each keeps its route guard.
 * What a role sees is decided by the database (academy_ops_overview, dashboard_kpis) and by the
 * existing area permissions; this page only arranges it.
 */

type Row = Record<string, any>;
type ListState<T> = { status: 'loading' } | { status: 'error'; message?: string } | { status: 'ready'; data: T };
type ActivityItem = Awaited<ReturnType<typeof fetchAdminRecentActivity>>[number];

const GROUP_PREVIEW = 6;

// Quick actions open the page where the work is done; shown only to roles that can open that page.
const quickActions: { label: string; path: string; icon: string; primary?: boolean; roles?: AuthRole[] }[] = [
  { label: 'Add Lead', path: '/dashboard/admin/leads', icon: 'plus', primary: true },
  { label: 'Schedule Trial', path: '/dashboard/admin/free-trials', icon: 'gift' },
  { label: 'Add Student', path: '/dashboard/admin/students', icon: 'student' },
  // Same roles as the teachers/new route guard.
  { label: 'Add Teacher', path: '/dashboard/admin/teachers/new', icon: 'teacher', roles: ['super_admin', 'admin'] },
  { label: 'Create Invoice', path: '/dashboard/admin/payments', icon: 'award' },
];

function Retry({ onClick }: { onClick: () => void }) {
  const { t } = useDashboardLanguage();
  return <button type="button" className="dashboard-stat__retry" onClick={onClick}>{t('Retry')}</button>;
}

function Detail({ detail }: { detail: IssueDetail }) {
  const { language, t } = useDashboardLanguage();
  switch (detail.kind) {
    case 'time':
      return <>{detail.prefix && <>{t(detail.prefix)} </>}<SessionTimeText startsAt={detail.startsAt} timezone={detail.timezone} compact /></>;
    case 'date':
      return <>{detail.prefix && <>{t(detail.prefix)} </>}{formatDate(detail.value)}</>;
    case 'money':
      return <>{formatMoney(detail.amount, detail.currency)}</>;
    case 'hours':
      return <>{minutesToHours(detail.minutes)}</>;
    case 'country':
      return <>{countryLabel(detail.value, language)}</>;
    case 'list':
      return <>{t(detail.prefix)}: {detail.items.map((item) => t(item)).join(t(', '))}</>;
    default: {
      const params = detail.params && detail.translateParams
        ? Object.fromEntries(Object.entries(detail.params).map(([key, value]) => [key, typeof value === 'string' ? t(value) : value]))
        : detail.params;
      return <>{detail.translate ? t(detail.text, params) : detail.text}</>;
    }
  }
}

const URGENCY_BADGE: Record<Task['urgency'], { label: string; tone: 'danger' | 'warning' | 'info' } | null> = {
  overdue: { label: 'Overdue', tone: 'danger' },
  urgent: { label: 'Urgent', tone: 'warning' },
  due: { label: 'This week', tone: 'info' },
  open: null,
};

function IssueLine({ issue, task, role, onRetry }: { issue: Issue; task: Task; role: AuthRole | null; onRetry: (eventId: string) => void }) {
  const { t } = useDashboardLanguage();
  // The title already opens the main record; show only actions that go somewhere else (or do something).
  const actions = issue.actions.filter((action) => (action.kind === 'retry-email' ? true : action.href !== task.href && canOpen(role, action.href)));
  return (
    <li className="today-issue">
      <span className="today-issue__label">{t(issue.label, issue.params)}</span>
      {issue.details.map((detail, index) => <span key={index} className="today-issue__detail"><Detail detail={detail} /></span>)}
      {actions.map((action) => (action.kind === 'retry-email'
        ? <ActionButton key={`retry-${action.eventId}`} variant="secondary" onClick={() => onRetry(action.eventId)}>{t(action.label)}</ActionButton>
        : <Link key={action.href} className="today-issue__action" to={action.href}>{t(action.label)}</Link>))}
    </li>
  );
}

function TaskItem({ task, role, onRetry, showGroup }: { task: Task; role: AuthRole | null; onRetry: (eventId: string) => void; showGroup?: boolean }) {
  const { t } = useDashboardLanguage();
  const badge = URGENCY_BADGE[task.urgency];
  const title = t(task.title || 'Unnamed');
  return (
    <li className="today-task" data-urgency={task.urgency} data-task={task.id}>
      <div className="today-task__head">
        {canOpen(role, task.href) ? <Link className="today-task__title" to={task.href!}>{title}</Link> : <strong className="today-task__title">{title}</strong>}
        {task.context.map((detail, index) => <span key={index} className="today-task__context"><Detail detail={detail} /></span>)}
        {badge && <StatusBadge label={badge.label} tone={badge.tone} />}
        {showGroup && <span className="today-task__group">{t(GROUP_LABELS[task.group])}</span>}
      </div>
      <ul className="today-task__issues">
        {task.issues.map((issue) => <IssueLine key={issue.type} issue={issue} task={task} role={role} onRetry={onRetry} />)}
      </ul>
    </li>
  );
}

function TaskList({ tasks, role, onRetry, limit, showGroup }: { tasks: Task[]; role: AuthRole | null; onRetry: (eventId: string) => void; limit?: number; showGroup?: boolean }) {
  const { t } = useDashboardLanguage();
  const [expanded, setExpanded] = useState(false);
  const shown = limit && !expanded ? tasks.slice(0, limit) : tasks;
  return (
    <>
      <ul className="today-task-list">{shown.map((task) => <TaskItem key={task.id} task={task} role={role} onRetry={onRetry} showGroup={showGroup} />)}</ul>
      {limit && tasks.length > limit && (
        <button type="button" className="today-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? t('Show fewer') : t('Show all {{count}}', { count: tasks.length })}
        </button>
      )}
    </>
  );
}

export default function TodayWorkspace() {
  const navigate = useNavigate();
  const { t, language } = useDashboardLanguage();
  const { role } = useAuth();
  const [readinessKey, setReadinessKey] = useState(0);
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
  const [overview, setOverview] = useState<ListState<Row>>({ status: 'loading' });
  const [todayClasses, setTodayClasses] = useState<ListState<AdminDashboardClass[]>>({ status: 'loading' });
  const [activity, setActivity] = useState<ListState<ActivityItem[]>>({ status: 'loading' });
  const [selectedClass, setSelectedClass] = useState<AdminDashboardClass | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle');
  const [followUps, setFollowUps] = useState<ListState<{ rows: FollowUpDueRow[]; total: number }>>({ status: 'loading' });
  const notify = useCallback((message: string, type: ToastMessage['type'] = 'info') => setToast({ type, message }), []);

  // Today's sessions and Recent Activity stay with the roles that could open the old Dashboard.
  const seesSchedule = canAccessAdminArea(role, 'dashboard');
  // Phase 4: follow-ups due, for the roles that work the Admissions queues.
  const seesFollowUps = canAccessAdminArea(role, 'leads');

  const loadOverview = useCallback(() => {
    setOverview({ status: 'loading' });
    setMore('idle');
    academyOpsOverview().then((data) => setOverview({ status: 'ready', data })).catch((error) => setOverview({ status: 'error', message: toAcademyError(error).message }));
  }, []);
  const loadToday = useCallback(() => {
    setTodayClasses({ status: 'loading' });
    fetchAdminTodayClasses().then((data) => setTodayClasses({ status: 'ready', data })).catch(() => setTodayClasses({ status: 'error' }));
  }, []);
  const loadFollowUps = useCallback(() => {
    setFollowUps({ status: 'loading' });
    fetchFollowUpsDue(25).then((data) => setFollowUps({ status: 'ready', data })).catch(() => setFollowUps({ status: 'error' }));
  }, []);
  const loadActivity = useCallback(() => {
    setActivity({ status: 'loading' });
    fetchAdminRecentActivity().then((data) => setActivity({ status: 'ready', data })).catch(() => setActivity({ status: 'error' }));
  }, []);

  // Reload when the language changes: the services format dates and times in the current language.
  useEffect(() => {
    loadOverview();
    if (seesSchedule) { loadToday(); loadActivity(); }
    if (seesFollowUps) loadFollowUps();
  }, [language, seesSchedule, seesFollowUps, loadOverview, loadToday, loadActivity, loadFollowUps]);

  function refresh() {
    setReadinessKey((value) => value + 1);
    loadOverview();
    reloadKpis();
    if (seesSchedule) { loadToday(); loadActivity(); }
    if (seesFollowUps) loadFollowUps();
  }

  // Next page of incomplete enrollments, appended to the overview rows (the model merges them per student).
  async function loadMoreEnrollment() {
    if (overview.status !== 'ready') return;
    const current = (overview.data.enrollment_incomplete as Row[] | undefined) ?? [];
    setMore('loading');
    try {
      const page = await academyEnrollmentIncomplete(100, current.length);
      const seen = new Set(current.map((row) => row.student_id));
      const rows = [...current, ...page.rows.filter((row) => !seen.has(row.student_id))];
      setOverview({ status: 'ready', data: { ...overview.data, enrollment_incomplete: rows, enrollment_incomplete_total: page.total } });
      setMore('idle');
    } catch {
      setMore('error');
    }
  }

  async function retryEmail(eventId: string) {
    try {
      await retryAcademyNotification(eventId);
      notify(t('Email queued again.'), 'success');
      loadOverview();
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    }
  }

  const totals: ListTotals = useMemo(() => {
    if (kpiState.status !== 'ready') return {};
    const data = kpiState.data;
    return { ...data.admissions?.list_totals, ...data.operations?.list_totals, ...data.finance?.list_totals };
  }, [kpiState]);
  const model = useMemo(() => {
    if (overview.status !== 'ready') return null;
    const ready = followUps.status === 'ready' ? followUps.data : null;
    return buildTodayModel(ready ? { ...overview.data, follow_ups_due: ready.rows } : overview.data, ready ? { ...totals, follow_ups_due: ready.total } : totals);
  }, [overview, totals, followUps]);

  const classColumns: Array<DataTableColumn<AdminDashboardClass>> = [
    { header: 'Time', accessor: 'time' },
    { header: 'Session', accessor: (row) => <Link to={`/dashboard/admin/sessions/${row.id}`}>{t(row.className)}</Link> },
    { header: 'Teacher', accessor: (row) => t(row.teacher) },
    { header: 'Students', accessor: (row) => t(row.students) },
    { header: 'Attendance', accessor: (row) => <StatusBadge label={row.attendanceSubmitted} /> },
    { header: 'Teacher Report', accessor: (row) => <StatusBadge label={row.teacherReport} /> },
    {
      header: 'Status',
      accessor: (row) => (
        <span className="today-status">
          <StatusBadge label={row.status} />
          {model?.sessionsWithTasks.has(row.id) && <StatusBadge label="Needs attention" tone="warning" />}
        </span>
      ),
    },
    {
      header: 'Actions',
      accessor: (row) => (
        <DashboardActionMenu
          primaryAction={{ label: 'Open session', onClick: () => navigate(`/dashboard/admin/sessions/${row.id}`) }}
          actions={[
            { label: 'Class Details', onClick: () => setSelectedClass(row) },
            { label: 'View Attendance', onClick: () => navigate('/dashboard/admin/attendance') },
          ]}
        />
      ),
    },
  ];

  const todayLabel = formatDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="dashboard-page today-page">
      <Toast toast={toast} onClose={() => setToast(null)} />
      <PageHeader
        title="Today"
        subtitle={todayLabel}
        actions={(
          <div className="dashboard-page-actions">
            {quickActions.filter((action) => (action.roles ? Boolean(role && action.roles.includes(role)) : canAccessAdminPath(role, action.path))).map((action) => (
              <ActionButton key={action.label} variant={action.primary ? 'copper' : 'secondary'} onClick={() => navigate(action.path)}>
                <Icon name={action.icon} size={17} />{t(action.label)}
              </ActionButton>
            ))}
            <ActionButton variant="secondary" onClick={refresh}><Icon name="refresh" size={17} />{t('Refresh')}</ActionButton>
          </div>
        )}
      />

      <div className="dashboard-stats-grid today-kpis">
        {TODAY_KPIS.map((id) => <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} />)}
      </div>

      <TodayReadiness refreshKey={readinessKey} />

      {overview.status === 'loading' && <p className="dashboard-loading" role="status">{t('Loading tasks')}</p>}
      {overview.status === 'error' && (
        <p className="dashboard-inline-error" role="alert">{t("Couldn't load tasks.")} {overview.message} <Retry onClick={loadOverview} /></p>
      )}
      {seesFollowUps && followUps.status === 'error' && (
        <p className="dashboard-inline-error" role="alert">{t("Couldn't load follow-ups. Other tasks are complete.")} <Retry onClick={loadFollowUps} /></p>
      )}

      {model && (
        <>
          {model.total === 0 && (
            <p className="operations-clear today-all-clear"><Icon name="check" size={16} /><span>{t('Nothing needs your attention right now.')}</span></p>
          )}

          {model.priority.length > 0 && (
            <SectionCard title="Urgent and overdue" className="today-group today-group--priority" action={<StatusBadge label={t('{{count}} tasks', { count: model.priority.length })} tone="danger" />}>
              <TaskList tasks={model.priority} role={role} onRetry={retryEmail} showGroup />
            </SectionCard>
          )}

          {model.groups.map((group) => (
            <SectionCard key={group.id} title={GROUP_LABELS[group.id]} className="today-group" action={<StatusBadge label={t('{{count}} tasks', { count: group.tasks.length })} tone="warning" />}>
              <TaskList tasks={group.tasks} role={role} onRetry={retryEmail} limit={GROUP_PREVIEW} />
            </SectionCard>
          ))}

          {model.total > 0 && model.clearGroups.length > 0 && (
            <p className="operations-clear today-clear-groups">
              <Icon name="check" size={16} />
              <span><strong>{t('Nothing waiting')}</strong> · {model.clearGroups.map((id) => t(GROUP_LABELS[id])).join(' · ')}</span>
            </p>
          )}

          {model.notes.length > 0 && (
            <ul className="today-notes">
              {model.notes.map((note) => (
                <li key={note.label}>
                  {note.total !== null
                    ? t('{{list}}: showing {{shown}} of {{total}}.', { list: t(note.label), shown: note.shown, total: note.total })
                    : t('{{list}}: showing the first {{shown}}. More may be waiting.', { list: t(note.label), shown: note.shown })}
                  {note.key === 'enrollment_incomplete' && note.total !== null && note.total > note.shown && (
                    <> <button type="button" className="today-more" onClick={loadMoreEnrollment} disabled={more === 'loading'}>
                      {more === 'loading' ? t('Loading…') : t('Load more')}
                    </button></>
                  )}
                  {note.key === 'enrollment_incomplete' && more === 'error' && <> <span role="alert">{t("Couldn't load more.")}</span></>}
                  {canOpen(role, note.href) && <> <Link to={note.href}>{t('Open the full list')}</Link></>}
                </li>
              ))}
            </ul>
          )}

          {model.upcomingTrials.length > 0 && (
            <SectionCard title="Upcoming trials" className="today-schedule">
              <ul className="today-schedule__list">
                {model.upcomingTrials.map((row) => (
                  <li key={row.class_id}>
                    <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact />
                    <Link to={`/dashboard/admin/sessions/${row.class_id}`}>{row.learner || t('Session')}</Link>
                    {row.teacher && <span>{row.teacher}</span>}
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}
        </>
      )}

      {seesSchedule && (
        <SectionCard title="Today's sessions">
          {todayClasses.status === 'loading' && <p className="dashboard-empty-copy">{t('Loading…')}</p>}
          {todayClasses.status === 'error' && <p className="dashboard-inline-error" role="alert">{t("Couldn't load today's classes.")} <Retry onClick={loadToday} /></p>}
          {todayClasses.status === 'ready' && (todayClasses.data.length === 0
            ? <p className="dashboard-empty-copy">{t('No classes scheduled for today.')}</p>
            : <DataTable columns={classColumns} rows={todayClasses.data} getRowKey={(row) => row.id} />)}
        </SectionCard>
      )}

      {seesSchedule && (
        <SectionCard title="Recent Activity" className="today-activity">
          {activity.status === 'loading' && <p className="dashboard-empty-copy">{t('Loading…')}</p>}
          {activity.status === 'error' && <p className="dashboard-inline-error" role="alert">{t("Couldn't load recent activity.")} <Retry onClick={loadActivity} /></p>}
          {activity.status === 'ready' && activity.data.length === 0 && <p className="dashboard-empty-copy">{t('No recent activity logged yet.')}</p>}
          {activity.status === 'ready' && activity.data.length > 0 && (
            <ul className="today-activity__list">
              {activity.data.map((item, index) => (
                <li key={`${item.title}-${index}`}>
                  <strong>{t(item.title)}</strong>
                  <span>{t(item.channel)} · {t(item.status)}{item.at ? <> · {formatDate(item.at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</> : null}</span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      {(role === 'super_admin' || role === 'admin') && <EmailBacklogReview notify={notify} />}

      {selectedClass && (
        <DashboardDrawer
          eyebrow="CLASS OPERATIONS"
          title={selectedClass.className}
          onClose={() => setSelectedClass(null)}
          sections={[
            {
              title: 'Class Details',
              children: (
                <div className="lead-summary-grid">
                  <span>{t('Time')}<strong>{selectedClass.time}</strong></span>
                  <span>{t('Teacher')}<strong>{t(selectedClass.teacher)}</strong></span>
                  <span>{t('Students')}<strong>{t(selectedClass.students)}</strong></span>
                  <span>{t('Meeting')}<strong>{t(selectedClass.meeting)}</strong></span>
                  <span>{t('Status')}<strong><StatusBadge label={selectedClass.status} /></strong></span>
                </div>
              ),
            },
            {
              title: 'Teaching Workflow',
              children: (
                <div className="lead-summary-grid">
                  <span>{t('Attendance')}<strong><StatusBadge label={selectedClass.attendanceSubmitted} /></strong></span>
                  <span>{t('Teacher report')}<strong><StatusBadge label={selectedClass.teacherReport} /></strong></span>
                  <span>{t('Homework')}<strong><StatusBadge label={selectedClass.homeworkSet} /></strong></span>
                </div>
              ),
            },
          ]}
          actions={[
            { label: 'Open session', icon: 'calendar', variant: 'copper', onClick: () => navigate(`/dashboard/admin/sessions/${selectedClass.id}`) },
            { label: 'View Attendance', icon: 'clipboard', onClick: () => navigate('/dashboard/admin/attendance') },
            { label: 'View Teacher Report', icon: 'report', onClick: () => navigate('/dashboard/admin/classes') },
            { label: 'Reschedule Class', icon: 'calendar', onClick: () => navigate('/dashboard/admin/classes') },
          ]}
        />
      )}
    </div>
  );
}


import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import PageHeader from '../components/ui/PageHeader';
import { useAuth, type AuthRole } from '../auth/AuthProvider';
import { canAccessAdminPath } from '../auth/accessControl';
import DashboardActionMenu from '../components/DashboardActionMenu';
import DashboardDrawer from '../components/DashboardDrawer';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import SectionCard from '../components/SectionCard';
import KpiCard from '../components/KpiCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { DASHBOARD_KPIS } from '../kpi/definitions';
import { useDashboardKpis } from '../kpi/useDashboardKpis';
import { fetchAdminRecentActivity, fetchAdminTodayClasses, type AdminDashboardClass as RecentClass } from '../services/adminDashboardService';

type ListState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: T[] };
type ActivityItem = Awaited<ReturnType<typeof fetchAdminRecentActivity>>[number];

function openMeetingLink(meeting: string, notify: (message: string) => void, t: (message: string) => string) {
  if (meeting.toLowerCase().includes('zoom') || meeting.toLowerCase().includes('meet')) {
    notify(t('The meeting link is ready in the class details workflow.'));
    return;
  }

  notify(t('Meeting link is not assigned yet.'));
}

// Quick actions open the page where the work is done; shown only to roles that can open that page.
const quickActions: { label: string; path: string; icon: string; primary?: boolean; roles?: AuthRole[] }[] = [
  { label: 'Add Lead', path: '/dashboard/admin/leads', icon: 'plus', primary: true },
  { label: 'Schedule Trial', path: '/dashboard/admin/free-trials', icon: 'gift' },
  { label: 'Add Student', path: '/dashboard/admin/students', icon: 'student' },
  // Same roles as the teachers/new route guard.
  { label: 'Add Teacher', path: '/dashboard/admin/teachers/new', icon: 'teacher', roles: ['super_admin', 'admin'] },
  { label: 'Create Invoice', path: '/dashboard/admin/payments', icon: 'award' },
  { label: 'View Reports', path: '/dashboard/admin/reports', icon: 'report' },
];

export default function AdminDashboard() {
  const navigate = useNavigate();
  const { t, language } = useDashboardLanguage();
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
  const { role: authRole } = useAuth();
  const [todayClasses, setTodayClasses] = useState<ListState<RecentClass>>({ status: 'loading' });
  const [recentActivity, setRecentActivity] = useState<ListState<ActivityItem>>({ status: 'loading' });
  const [selectedClass, setSelectedClass] = useState<RecentClass | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  function loadTodayClasses() {
    setTodayClasses({ status: 'loading' });
    fetchAdminTodayClasses()
      .then((rows) => setTodayClasses({ status: 'ready', rows }))
      .catch((error) => {
        if (import.meta.env.DEV) console.error('Today classes load failed:', error);
        setTodayClasses({ status: 'error' });
      });
  }

  function loadRecentActivity() {
    setRecentActivity({ status: 'loading' });
    fetchAdminRecentActivity()
      .then((rows) => setRecentActivity({ status: 'ready', rows }))
      .catch((error) => {
        if (import.meta.env.DEV) console.error('Recent activity load failed:', error);
        setRecentActivity({ status: 'error' });
      });
  }

  // Reload when the language changes: the service formats dates and times in the current language.
  useEffect(() => {
    loadTodayClasses();
    loadRecentActivity();
  }, [language]);

  function notify(message: string, type: ToastMessage['type'] = 'info') {
    setToast({ type, message });
  }

  const classColumns: Array<DataTableColumn<RecentClass>> = [
    { header: 'Time', accessor: 'time' },
    { header: 'Class', accessor: 'className' },
    { header: 'Teacher', accessor: 'teacher' },
    { header: 'Students', accessor: 'students' },
    { header: 'Attendance', accessor: (row) => <StatusBadge label={row.attendanceSubmitted} /> },
    { header: 'Teacher Report', accessor: (row) => <StatusBadge label={row.teacherReport} /> },
    { header: 'Homework', accessor: (row) => <StatusBadge label={row.homeworkSet} /> },
    { header: 'Status', accessor: (row) => <StatusBadge label={row.status} /> },
    {
      header: 'Actions',
      accessor: (row) => (
        <DashboardActionMenu
          primaryAction={{ label: 'Class Details', onClick: () => setSelectedClass(row) }}
          actions={[
            { label: 'Open Meeting', onClick: () => openMeetingLink(row.meeting, notify, t) },
            { label: 'View Attendance', onClick: () => navigate('/dashboard/admin/attendance') },
            { label: 'View Teacher Report', onClick: () => setSelectedClass(row) },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="dashboard-page">
      <Toast toast={toast} onClose={() => setToast(null)} />
      {/* The Today Classes list below replaces the old "Review Today Classes" header button. */}
      <PageHeader
        title="Academy Operations Dashboard"
        actions={(
          <div className="dashboard-page-actions">
            {quickActions.filter((action) => (action.roles ? Boolean(authRole && action.roles.includes(authRole)) : canAccessAdminPath(authRole, action.path))).map((action) => (
              <ActionButton key={action.label} variant={action.primary ? 'copper' : 'secondary'} onClick={() => navigate(action.path)}>
                <Icon name={action.icon} size={17} />{t(action.label)}
              </ActionButton>
            ))}
          </div>
        )}
      />

      <div className="dashboard-stats-grid dashboard-stats-grid--six">
        {DASHBOARD_KPIS.map((id) => <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} />)}
      </div>

      <SectionCard title="Today Classes" subtitle="Scheduled classes with attendance, reports, homework, and status">
        {todayClasses.status === 'loading' && <p className="dashboard-empty-copy">{t('Loading…')}</p>}
        {todayClasses.status === 'error' && (
          <p className="dashboard-inline-error" role="alert">
            {t("Couldn't load today's classes.")} <button type="button" className="dashboard-stat__retry" onClick={loadTodayClasses}>{t('Retry')}</button>
          </p>
        )}
        {todayClasses.status === 'ready' && (todayClasses.rows.length === 0
          ? <p className="dashboard-empty-copy">{t('No classes scheduled for today.')}</p>
          : <DataTable columns={classColumns} rows={todayClasses.rows} getRowKey={(row) => row.id} />)}
      </SectionCard>

      <SectionCard title="Recent Activity" subtitle="Latest workflow updates">
        <div className="teacher-task-list">
          {recentActivity.status === 'loading' && <p className="dashboard-empty-copy">{t('Loading…')}</p>}
          {recentActivity.status === 'error' && (
            <p className="dashboard-inline-error" role="alert">
              {t("Couldn't load recent activity.")} <button type="button" className="dashboard-stat__retry" onClick={loadRecentActivity}>{t('Retry')}</button>
            </p>
          )}
          {recentActivity.status === 'ready' && recentActivity.rows.length === 0 && <p className="dashboard-empty-copy">{t('No recent activity logged yet.')}</p>}
          {recentActivity.status === 'ready' && recentActivity.rows.map((item, index) => (
            <article key={`${item.title}-${index}`}>
              <Icon name={item.icon} size={18} />
              <div>
                <strong>{t(item.title)}</strong>
                <span>{t(item.channel)} · {t(item.status)}</span>
              </div>
            </article>
          ))}
        </div>
      </SectionCard>

      {selectedClass && (
        <DashboardDrawer
          eyebrow="CLASS OPERATIONS"
          title={selectedClass.className}
          subtitle="Class details, meeting link, attendance, report, and homework operations."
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
                  <span>{t('Reschedule history')}<strong>{t('No recent changes')}</strong></span>
                </div>
              ),
            },
          ]}
          actions={[
            { label: 'Open Meeting', icon: 'video', variant: 'copper', onClick: () => openMeetingLink(selectedClass.meeting, notify, t) },
            { label: 'View Attendance', icon: 'clipboard', onClick: () => navigate('/dashboard/admin/attendance') },
            { label: 'View Teacher Report', icon: 'report', onClick: () => navigate('/dashboard/admin/classes') },
            { label: 'Set Homework', icon: 'document', onClick: () => notify(t('Homework setup is handled from the class operations page.')) },
            { label: 'Reschedule Class', icon: 'calendar', onClick: () => navigate('/dashboard/admin/classes') },
          ]}
        />
      )}
    </div>
  );
}

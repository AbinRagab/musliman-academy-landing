import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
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

export default function AdminDashboard() {
  const navigate = useNavigate();
  const { t } = useDashboardLanguage();
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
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

  useEffect(() => {
    loadTodayClasses();
    loadRecentActivity();
  }, []);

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
      <div className="dashboard-page-header">
        <div>
          <span className="dashboard-eyebrow">{t('Admin Overview')}</span>
          <h1>{t('Academy Operations Dashboard')}</h1>
          <p>{t('Monitor admissions, trials, students, classes, attendance, payments, and reports from one control surface.')}</p>
        </div>
        <ActionButton onClick={() => navigate('/dashboard/admin/classes')}>
          <Icon name="calendar" size={18} />
          {t('Review Today Classes')}
        </ActionButton>
      </div>

      <div className="dashboard-page-actions">
        <ActionButton variant="copper" onClick={() => navigate('/dashboard/admin/leads')}><Icon name="plus" size={17} />{t('Add Lead')}</ActionButton>
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/admin/free-trials')}><Icon name="gift" size={17} />{t('Schedule Trial')}</ActionButton>
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/admin/students')}><Icon name="student" size={17} />{t('Add Student')}</ActionButton>
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/admin/teachers/new')}><Icon name="teacher" size={17} />{t('Add Teacher')}</ActionButton>
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/admin/payments')}><Icon name="award" size={17} />{t('Create Invoice')}</ActionButton>
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/admin/reports')}><Icon name="report" size={17} />{t('View Reports')}</ActionButton>
      </div>

      <div className="dashboard-stats-grid dashboard-stats-grid--accounts">
        {DASHBOARD_KPIS.map((id) => <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} />)}
      </div>

      <div className="dashboard-grid dashboard-grid--two">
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
                  <span>{t(item.meta)}</span>
                </div>
              </article>
            ))}
          </div>
        </SectionCard>

        <SectionCard title="Workflow Shortcuts" subtitle="Continue the academy flow">
          <div className="teacher-checklist">
            <button type="button" onClick={() => navigate('/dashboard/admin/leads')}><Icon name="phone" size={16} />{t('Review admissions pipeline')}</button>
            <button type="button" onClick={() => navigate('/dashboard/admin/free-trials')}><Icon name="gift" size={16} />{t('Coordinate free trials')}</button>
            <button type="button" onClick={() => navigate('/dashboard/admin/students')}><Icon name="student" size={16} />{t('Complete student setup')}</button>
            <button type="button" onClick={() => navigate('/dashboard/admin/payments')}><Icon name="award" size={16} />{t('Follow up payments')}</button>
          </div>
        </SectionCard>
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

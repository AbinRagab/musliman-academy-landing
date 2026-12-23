import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardPageHeader from '../components/DashboardPageHeader';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import KpiCard from '../components/KpiCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import { useAuth } from '../auth/AuthProvider';
import { canAccessAdminArea } from '../auth/accessControl';
import Icon from '../../components/Icon';
import EmailBacklogReview from './EmailBacklogReview';
import SessionTimeText from '../components/academy/SessionTimeText';
import { academyOpsOverview, retryAcademyNotification, toAcademyError, type StatementTotals } from '../services/academyOpsService';
import { formatMoney, minutesToHours } from '../services/sessionTime';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ProgramName } from '../i18n/CatalogText';
import { DASHBOARD_KPIS, OPERATIONS_KPIS, cappedListNote } from '../kpi/definitions';
import { useDashboardKpis } from '../kpi/useDashboardKpis';
import { formatDate } from '../i18n/format';

type Row = Record<string, any>;

// Lists from academy_ops_overview() are capped (25-100 rows). `total` is the exact count of the same
// filter from dashboard_kpis(); without it, a list that reached its cap says so instead of hiding rows.
function List({ title, subtitle, rows, empty, render, cap = 50, total }: {
  title: string; subtitle?: string; rows: Row[] | undefined; empty: string; render: (row: Row) => ReactNode; cap?: number; total?: number;
}) {
  const { t } = useDashboardLanguage();
  if (!rows) return null;
  // Nothing to do: one quiet line instead of a full card.
  if (rows.length === 0) {
    return (
      <p className="operations-clear">
        <Icon name="check" size={16} />
        <span><strong>{t(title)}</strong> · {t(empty)}</span>
      </p>
    );
  }
  const note = cappedListNote(rows.length, total);
  const atCapWithoutTotal = typeof total !== 'number' && rows.length >= cap;
  const badge = typeof total === 'number' && total > rows.length ? String(total) : `${rows.length}${atCapWithoutTotal ? '+' : ''}`;
  return (
    <SectionCard title={title} subtitle={subtitle} action={<StatusBadge label={badge} tone={rows.length ? 'warning' : 'success'} />}>
      <ul className="academy-task-list">{rows.map((row, index) => <li key={index}>{render(row)}</li>)}</ul>
      {note && <p className="dashboard-list-note">{t('Showing the first {{shown}} of {{total}}.', note)}</p>}
      {atCapWithoutTotal && <p className="dashboard-list-note">{t('Showing the first {{shown}}. More may be waiting.', { shown: rows.length })}</p>}
    </SectionCard>
  );
}

const sessionLink = (classId: string, label: ReactNode) => <Link to={`/dashboard/admin/sessions/${classId}`}>{label}</Link>;

export default function OperationsPage() {
  const { t } = useDashboardLanguage();
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const { role } = useAuth();
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
  const kpis = kpiState.status === 'ready' ? kpiState.data : null;
  const notify = useCallback((message: string, type: ToastMessage['type'] = 'info') => setToast({ type, message }), []);

  const load = useCallback(() => {
    academyOpsOverview().then((overview) => { setData(overview); setError(''); }).catch((loadError) => setError(toAcademyError(loadError).message));
  }, []);
  useEffect(load, [load]);

  async function retry(eventId: string) {
    try {
      await retryAcademyNotification(eventId);
      setToast({ type: 'success', message: t('Email queued again.') });
      load();
    } catch (retryError) {
      setToast({ type: 'error', message: toAcademyError(retryError).message });
    }
  }

  if (error) return <EmptyState title="Operations unavailable" description={error} />;
  if (!data) return <div className="dashboard-loading" role="status">{t('Loading operations')}</div>;

  // KPIs with the same definition on the Overview dashboard are shown once, there, to people who can open it.
  const kpiIds = canAccessAdminArea(role, 'dashboard') ? OPERATIONS_KPIS.filter((id) => !DASHBOARD_KPIS.includes(id)) : OPERATIONS_KPIS;
  const hasAdmissions = 'new_leads' in data;
  const hasAcademic = 'outcomes_missing' in data;
  const hasFinance = 'payments_due' in data;

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="ACADEMY OPERATIONS" title="Today's Operations" subtitle="What needs doing next, from new leads to teacher statements." action={<ActionButton variant="secondary" onClick={() => { load(); reloadKpis(); }}>{t('Refresh')}</ActionButton>} />

      <div className="dashboard-grid dashboard-grid-4">
        {kpiIds.map((id) => <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} />)}
      </div>

      {hasAdmissions && (
        <div className="dashboard-grid dashboard-grid-2">
          <List title="New leads" subtitle="Assign an owner and book a trial." rows={data.new_leads} cap={25} total={kpis?.admissions?.list_totals?.new_leads} empty="No new leads."
            render={(row) => <><Link to={`/dashboard/admin/leads?lead=${row.lead_id}`}>{row.full_name}</Link> · {row.program ? <ProgramName name={row.program} /> : '-'} · {row.country || '-'} · {row.owner ? row.owner : <StatusBadge label="unassigned" tone="warning" />}</>} />
          <List title="Upcoming trials" rows={data.upcoming_trials} total={kpis?.admissions?.list_totals?.upcoming_trials} empty="No trials in the next 7 days."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact /> · {row.teacher} · <StatusBadge label={String(row.invitation_status).replace(/_/g, ' ')} tone={row.invitation_status === 'sent' ? 'success' : row.invitation_status === 'failed' || row.invitation_status === 'no_email' ? 'danger' : 'warning'} />{row.manual_status && row.manual_status !== 'not_shared' && <> · <StatusBadge label={`WhatsApp: ${String(row.manual_status).replace(/_/g, ' ')}`} tone={row.manual_status === 'shared_current' ? 'success' : 'warning'} /></>}{row.link_status !== 'ready' && <> · <StatusBadge label="link missing" tone="danger" /></>}</>} />
          <List title="Invitations and emails that failed" rows={data.failed_invitations} empty="No failed emails."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · {row.last_error} <ActionButton variant="secondary" onClick={() => retry(row.event_id)}>{t('Retry')}</ActionButton></>} />
          <List title="Trials without an email" subtitle="Copy the guest link from the session and send it manually." rows={data.trials_missing_email} empty="Every upcoming trial has an email."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact /> · <StatusBadge label={`WhatsApp: ${String(row.manual_status || 'not_shared').replace(/_/g, ' ')}`} tone={row.manual_status === 'shared_current' ? 'success' : 'warning'} /></>} />
          <List title="Time changes to share on WhatsApp" subtitle="The family was sent an earlier time (or the session was cancelled) by WhatsApp." rows={data.whatsapp_updates_needed} empty="Every WhatsApp invitation shows the current time."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · {t('now')} <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact />{row.last_shared_starts_at && <> · {t('was')} <SessionTimeText startsAt={row.last_shared_starts_at} timezone={row.timezone} compact /></>} · <StatusBadge label={String(row.manual_status).replace(/_/g, ' ')} tone="warning" /></>} />
          <List title="Trials awaiting teacher feedback" rows={data.awaiting_feedback} empty="All trial reports are in."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · {row.teacher} · {row.outcome_recorded ? '' : <StatusBadge label="outcome missing" tone="warning" />}</>} />
          <List title="Families awaiting a decision" rows={data.awaiting_decision} empty="No pending decisions."
            render={(row) => <><Link to={`/dashboard/admin/leads?lead=${row.lead_id}`}>{row.learner}</Link> · {t('Teacher recommendation')}: {t(String(row.recommendation || 'not submitted yet').replace(/_/g, ' '))}{row.follow_up_at ? ` · ${t('Follow up')} ${formatDate(row.follow_up_at)}` : ''}{row.owner ? ` · ${row.owner}` : ''}</>} />
          <List title="No-shows to rebook" rows={data.no_shows_to_rebook} empty="No no-shows waiting."
            render={(row) => <><Link to={`/dashboard/admin/leads?lead=${row.lead_id}`}>{row.learner}</Link> · {row.trial_date}</>} />
        </div>
      )}

      {data.enrollment_incomplete && (
        <List title="Enrollment setup still incomplete" rows={data.enrollment_incomplete} cap={100} empty="Every new student is fully set up."
          render={(row) => <><Link to={`/dashboard/admin/students/${row.student_id}`}>{row.student_name}</Link> · {t('Missing')}: {(row.missing as string[]).map((item) => t(item.replace(/_/g, ' '))).join(', ')}</>} />
      )}

      {hasAcademic && (
        <div className="dashboard-grid dashboard-grid-2">
          <List title="Past sessions without an outcome" rows={data.outcomes_missing} total={kpis?.operations?.list_totals?.outcomes_missing} empty="Every past session has an outcome."
            render={(row) => <>{sessionLink(row.class_id, row.learner || t('Session'))} · {row.teacher} · <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact /></>} />
          <List title="Class reports overdue" rows={data.reports_overdue} total={kpis?.operations?.list_totals?.reports_overdue} empty="No overdue reports."
            render={(row) => <>{sessionLink(row.class_id, row.learner)} · {row.teacher}</>} />
          <List title="Upcoming sessions without a working link" rows={data.links_missing} total={kpis?.operations?.list_totals?.links_missing} empty="Every upcoming session has a link."
            render={(row) => <>{sessionLink(row.class_id, row.learner || t('Session'))} · <SessionTimeText startsAt={row.starts_at} timezone={row.timezone} compact /></>} />
        </div>
      )}

      {hasFinance && (
        <div className="dashboard-grid dashboard-grid-2">
          <List title="Payments due" rows={data.payments_due} total={kpis?.finance?.list_totals?.payments_due} empty="No payments due this week."
            render={(row) => <><Link to={`/dashboard/admin/students/${row.student_id}/payments`}>{row.student_name}</Link> · {formatMoney(row.amount, row.currency)} · <StatusBadge label={row.status} /> · {row.next_due_date || t('no due date')}</>} />
          <List title="Low package balances" rows={data.low_balances} empty="No low balances."
            render={(row) => <><Link to={`/dashboard/admin/students/${row.student_id}/payments`}>{row.student_name}</Link> · {t('{{count}} sessions left', { count: row.remaining })}</>} />
          <List title="Sessions needing a package decision" rows={data.sessions_without_package} empty="Every session matched a package."
            render={(row) => <>{sessionLink(row.class_id, row.student_name)} · <StatusBadge label={String(row.package_status).replace(/_/g, ' ')} tone="danger" /></>} />
          <List title="Teachers missing a pay rate" rows={data.missing_rates} empty="Every teacher with sessions has a rate."
            render={(row) => <><Link to={`/dashboard/admin/teachers/${row.teacher_id}`}>{row.teacher}</Link> · {t('{{count}} sessions since {{date}}', { count: row.rows, date: row.earliest })}</>} />
          <List title="Teacher hours awaiting review" rows={data.hours_awaiting_review} empty="Nothing awaiting review."
            render={(row) => <><Link to={`/dashboard/admin/payroll?month=${row.period_month}&teacher=${row.teacher_id}`}>{row.teacher}</Link> · {row.period_month.slice(0, 7)} · {minutesToHours(Number(row.payable_minutes))}</>} />
          <List title="Statements awaiting approval or payment" rows={data.statements_awaiting} total={kpis?.finance?.list_totals?.statements_awaiting} empty="No statements waiting."
            render={(row) => <><Link to={`/dashboard/admin/payroll?month=${row.period_month}&teacher=${row.teacher_id}`}>{row.teacher}</Link> · {row.period_month.slice(0, 7)} · <StatusBadge label={row.status.replace(/_/g, ' ')} /> · {(row.totals as StatementTotals[]).map((total) => formatMoney(total.total_due, total.currency)).join(' + ')}</>} />
          {data.policy_required_rows > 0 && (
            <SectionCard title="Pay policy needed">
              <p className="academy-warning">{t('{{count}} sessions cannot be priced until the academy chooses a pay policy (for example trial pay or student absences).', { count: data.policy_required_rows })} <Link to="/dashboard/admin/payroll?tab=policies">{t('Open policies')}</Link></p>
            </SectionCard>
          )}
        </div>
      )}
      {(role === 'super_admin' || role === 'admin') && <EmailBacklogReview notify={notify} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

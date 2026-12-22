import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardModal from '../components/DashboardModal';
import DashboardPageHeader from '../components/DashboardPageHeader';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import { useAuth } from '../auth/AuthProvider';
import {
  addPayAdjustment,
  approveTeacherStatement,
  getOperationsPolicy,
  getReconciliationReport,
  getTeacherStatement,
  listPayrollTeachers,
  listTeacherPayRates,
  listTeacherStatements,
  markStatementPaid,
  saveOperationsPolicy,
  setTeacherPayRate,
  submitStatementForReview,
  toAcademyError,
  type OperationsPolicy,
  type PayRate,
  type PayrollTeacher,
  type StatementListRow,
  type TeacherStatement,
} from '../services/academyOpsService';
import { formatMoney, minutesToHours, monthStart, shiftMonth } from '../services/sessionTime';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ProgramName } from '../i18n/CatalogText';
import { formatDateTime } from '../i18n/format';

type Tab = 'statements' | 'rates' | 'policies' | 'reconciliation';

export function StatementView({ statement, canManage, onAction }: {
  statement: TeacherStatement;
  canManage: boolean;
  onAction?: (action: 'review' | 'approve' | 'paid' | 'adjust') => void;
}) {
  const { t } = useDashboardLanguage();
  const status = statement.statement.status;
  return (
    <div className="academy-statement">
      <div className="academy-statement__header">
        <div>
          <h3>{statement.teacher.full_name} · {statement.period_month.slice(0, 7)}</h3>
          <StatusBadge label={status.replace(/_/g, ' ')} tone={status === 'paid' ? 'success' : status === 'approved' ? 'info' : 'warning'} />
          {statement.statement.approved_at && <small className="academy-muted"> · {t('Approved {{time}} by {{name}}', { time: formatDateTime(statement.statement.approved_at), name: statement.statement.approved_by || '-' })}</small>}
          {statement.statement.paid_on && <small className="academy-muted"> · {t('Paid on {{date}} ({{reference}})', { date: statement.statement.paid_on, reference: statement.statement.payment_reference || '-' })}</small>}
        </div>
        {canManage && onAction && (
          <div className="academy-inline-actions">
            {status === 'draft' && <ActionButton variant="secondary" onClick={() => onAction('review')}>{t('Send for Review')}</ActionButton>}
            {(status === 'draft' || status === 'in_review') && <ActionButton variant="secondary" onClick={() => onAction('adjust')}>{t('Add Adjustment')}</ActionButton>}
            {(status === 'draft' || status === 'in_review') && <ActionButton variant="copper" onClick={() => onAction('approve')} disabled={statement.flagged_rows > 0}>{t('Approve')}</ActionButton>}
            {status === 'approved' && <ActionButton variant="copper" onClick={() => onAction('paid')}>{t('Record Payment')}</ActionButton>}
          </div>
        )}
      </div>

      {statement.flagged_rows > 0 && <p className="academy-warning">{t('{{count}} rows need finance attention (missing rate or pay policy). They are not counted as zero.', { count: statement.flagged_rows })}</p>}
      {statement.unresolved_sessions > 0 && <p className="academy-warning">{t('{{count}} past sessions this month have no outcome yet.', { count: statement.unresolved_sessions })}</p>}

      <div className="academy-totals">
        {statement.totals.length === 0 && <p className="academy-note">{t('No payable sessions yet.')}</p>}
        {statement.totals.map((total) => (
          <div className="academy-total-card" key={total.currency}>
            <span>{total.currency}</span>
            <dl>
              <dt>{t('Regular teaching')}</dt><dd>{minutesToHours(total.regular_minutes)}</dd>
              <dt>{t('Trials')}</dt><dd>{minutesToHours(total.trial_minutes)}</dd>
              <dt>{t('Adjustments')}</dt><dd>{total.adjustment_minutes ? `${total.adjustment_minutes} ${t('min')} · ` : ''}{formatMoney(total.adjustment_amount, total.currency)}</dd>
              <dt>{t('Payable hours')}</dt><dd><strong>{(total.payable_minutes / 60).toFixed(2)} {t('h')}</strong> ({total.payable_minutes} {t('min')})</dd>
              <dt>{t('Total due')}</dt><dd><strong>{formatMoney(total.total_due, total.currency)}</strong></dd>
            </dl>
          </div>
        ))}
      </div>

      <div className="academy-table-wrap">
        <table className="academy-table">
          <thead>
            <tr>
              <th>{t('Date')}</th><th>{t('Session')}</th><th>{t('Learner')}</th><th>{t('Type')}</th><th>{t('Outcome')}</th>
              <th>{t('Completed min')}</th><th>{t('Payable min')}</th><th>{t('Rate / h')}</th><th>{t('Amount')}</th>
            </tr>
          </thead>
          <tbody>
            {statement.rows.map((row) => (
              <tr key={row.class_id} className={row.flag ? 'academy-row--flagged' : ''}>
                <td>{row.session_date}</td>
                <td>{canManage ? <Link to={`/dashboard/admin/sessions/${row.class_id}`}>{row.program ? <ProgramName name={row.program} /> : t('Session')}</Link> : row.program ? <ProgramName name={row.program} /> : t('Session')}</td>
                <td>{row.learner || '-'}</td>
                <td>{t(row.session_type)}</td>
                <td>{t(row.outcome.replace(/_/g, ' '))}</td>
                <td>{row.completed_minutes ?? '-'}</td>
                <td>{row.payable_minutes ?? <StatusBadge label="policy needed" tone="danger" />}</td>
                <td>{row.hourly_rate !== null ? formatMoney(row.hourly_rate, row.currency) : row.flag === 'missing_rate' ? <StatusBadge label="missing rate" tone="danger" /> : '-'}</td>
                <td>{formatMoney(row.amount, row.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {statement.adjustments.length > 0 && (
        <SectionCard title="Adjustments" subtitle="Corrections after approval and manual adjustments, with who added them and why.">
          <ul className="academy-history">
            {statement.adjustments.map((item) => (
              <li key={item.id}><strong>{t(item.kind)}</strong> · {formatMoney(item.amount, item.currency)}{item.minutes ? ` · ${item.minutes} ${t('min')}` : ''} · {item.reason} · {item.created_by || t('System')} · {formatDateTime(item.created_at)}</li>
            ))}
          </ul>
        </SectionCard>
      )}
      <p className="academy-note">{t('Session earnings = payable minutes × hourly rate ÷ 60, rounded to 0.01 per session. Totals are per currency. The rate used is the one effective on the session date.')}</p>
    </div>
  );
}

const packageRules: Array<[string, string]> = [
  ['completed', 'Completed class'],
  ['student_absent', 'Student absent'],
  ['excused', 'Excused absence'],
  ['teacher_absent', 'Teacher absent'],
  ['academy_cancellation', 'Cancelled by academy'],
  ['student_advance_cancellation', 'Student cancelled in advance'],
  ['student_late_cancellation', 'Student late cancellation'],
];
const payRules: Array<[string, string]> = [
  ['regular_completed', 'Completed regular class'],
  ['trial_held', 'Trial held'],
  ['trial_no_show', 'Trial no-show'],
  ['student_absent', 'Student absent (regular)'],
  ['student_late_cancellation', 'Student late cancellation'],
];

function PoliciesPanel({ canEdit, notify }: { canEdit: boolean; notify: (message: string, type?: ToastMessage['type']) => void }) {
  const { t } = useDashboardLanguage();
  const [policy, setPolicy] = useState<OperationsPolicy | null>(null);
  const [offsets, setOffsets] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getOperationsPolicy().then(({ policy: value }) => {
      setPolicy(value);
      setOffsets((value?.reminders.offsets_minutes || []).join(', '));
    }).catch((error) => notify(toAcademyError(error).message, 'error'));
  }, [notify]);

  if (!policy) return <p className="academy-note">{t('Loading policies')}</p>;

  async function save() {
    if (!policy) return;
    setSaving(true);
    try {
      const next: OperationsPolicy = { ...policy, reminders: { ...policy.reminders, offsets_minutes: offsets.split(',').map((value) => Number(value.trim())).filter((value) => value > 0) } };
      await saveOperationsPolicy(next);
      setPolicy(next);
      notify(t('Policies saved. Open statements were recalculated; approved ones were not.'), 'success');
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    } finally {
      setSaving(false);
    }
  }

  const select = (group: 'student_package' | 'teacher_pay', key: string, options: Array<[string, string]>) => (
    <select disabled={!canEdit} value={policy[group][key] || ''} onChange={(event) => setPolicy((current) => current && ({ ...current, [group]: { ...current[group], [key]: event.target.value || null } }))}>
      <option value="">{t('Not decided (flag for review)')}</option>
      {options.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
    </select>
  );

  return (
    <div className="dashboard-grid dashboard-grid-2">
      <SectionCard title="Student package rules" subtitle="Whether a session uses one paid session from the learner's package.">
        <div className="dashboard-form">
          {packageRules.map(([key, label]) => <label key={key}><span>{t(label)}</span>{select('student_package', key, [['deduct', 'Uses one session'], ['no_deduct', 'Does not use a session']])}</label>)}
        </div>
      </SectionCard>
      <SectionCard title="Teacher pay rules" subtitle="Which minutes are paid. Separate from the student's package.">
        <div className="dashboard-form">
          {payRules.map(([key, label]) => <label key={key}><span>{t(label)}</span>{select('teacher_pay', key, [['completed_minutes', 'Paid: minutes taught'], ['scheduled_minutes', 'Paid: scheduled minutes'], ['regular_rate', 'Paid at the regular rate'], ['unpaid', 'Not paid']])}</label>)}
        </div>
      </SectionCard>
      <SectionCard title="Reminders and Join">
        <div className="dashboard-form">
          <label><span>{t('Reminder times (minutes before the start, comma separated)')}</span><input disabled={!canEdit} value={offsets} onChange={(event) => setOffsets(event.target.value)} /></label>
          <label><span>{t('Join opens (minutes before the start)')}</span><input disabled={!canEdit} type="number" min={0} max={120} value={policy.join_window.before_minutes} onChange={(event) => setPolicy((current) => current && ({ ...current, join_window: { ...current.join_window, before_minutes: Number(event.target.value) } }))} /></label>
          <label><span>{t('Join stays open after the end (minutes)')}</span><input disabled={!canEdit} type="number" min={0} max={120} value={policy.join_window.after_minutes} onChange={(event) => setPolicy((current) => current && ({ ...current, join_window: { ...current.join_window, after_minutes: Number(event.target.value) } }))} /></label>
        </div>
        {canEdit ? <ActionButton variant="copper" onClick={save} disabled={saving}>{t(saving ? 'Saving...' : 'Save Policies')}</ActionButton> : <p className="academy-note">{t('Only administrators can change these policies.')}</p>}
      </SectionCard>
    </div>
  );
}

export default function PayrollPage() {
  const { t } = useDashboardLanguage();
  const { role } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'statements';
  const month = monthStart(params.get('month') || new Date().toISOString());
  const selectedTeacher = params.get('teacher');
  const [rows, setRows] = useState<StatementListRow[] | null>(null);
  const [statement, setStatement] = useState<TeacherStatement | null>(null);
  const [teachers, setTeachers] = useState<PayrollTeacher[]>([]);
  const [rates, setRates] = useState<PayRate[]>([]);
  const [rateTeacher, setRateTeacher] = useState('');
  const [reconciliation, setReconciliation] = useState<Record<string, unknown> | null>(null);
  const [modal, setModal] = useState<'approve' | 'paid' | 'adjust' | null>(null);
  const [form, setForm] = useState({ acknowledge: false, paidOn: new Date().toISOString().slice(0, 10), reference: '', note: '', minutes: '0', amount: '', currency: 'EGP', reason: '', rate: '', rateCurrency: 'EGP', effectiveFrom: monthStart(), rateNote: '' });
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const isAdmin = role === 'super_admin' || role === 'admin';
  const notify = useCallback((message: string, type: ToastMessage['type'] = 'info') => setToast({ type, message }), []);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  const loadList = useCallback(() => {
    listTeacherStatements(month).then(setRows).catch((error) => notify(toAcademyError(error).message, 'error'));
  }, [month, notify]);
  const loadStatement = useCallback(() => {
    if (!selectedTeacher) { setStatement(null); return; }
    getTeacherStatement(selectedTeacher, month).then(setStatement).catch((error) => notify(toAcademyError(error).message, 'error'));
  }, [month, selectedTeacher, notify]);

  useEffect(() => { if (tab === 'statements') loadList(); }, [tab, loadList]);
  useEffect(() => { if (tab === 'statements') loadStatement(); }, [tab, loadStatement]);
  useEffect(() => { if (tab === 'rates') listPayrollTeachers().then(setTeachers).catch((error) => notify(toAcademyError(error).message, 'error')); }, [tab, notify]);
  useEffect(() => { if (rateTeacher) listTeacherPayRates(rateTeacher).then(setRates).catch(() => setRates([])); }, [rateTeacher]);
  useEffect(() => { if (tab === 'reconciliation' && isAdmin) getReconciliationReport().then(setReconciliation).catch((error) => notify(toAcademyError(error).message, 'error')); }, [tab, isAdmin, notify]);

  const statementId = statement?.statement.id;
  const currencies = useMemo(() => Array.from(new Set((statement?.totals || []).map((total) => total.currency))), [statement]);

  async function act(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      notify(t(success), 'success');
      setModal(null);
      loadList();
      loadStatement();
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    }
  }

  function submitModal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!statementId) return;
    if (modal === 'approve') act(() => approveTeacherStatement(statementId, form.acknowledge), 'Statement approved. Its amounts are now frozen.');
    if (modal === 'paid') act(() => markStatementPaid(statementId, form.paidOn, form.reference, form.note), 'Payment recorded.');
    if (modal === 'adjust') act(() => addPayAdjustment(statementId, Number(form.minutes) || 0, Number(form.amount), form.currency, form.reason), 'Adjustment added.');
  }

  async function saveRate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const result = await setTeacherPayRate(rateTeacher, Number(form.rate), form.rateCurrency, form.effectiveFrom, form.rateNote);
      notify(t('Rate saved. {{count}} sessions were recalculated (approved statements are unchanged).', { count: result.resynced_sessions }), 'success');
      setRates(await listTeacherPayRates(rateTeacher));
      setTeachers(await listPayrollTeachers());
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    }
  }

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="FINANCE" title="Teacher Hours and Pay" subtitle="Monthly statements from delivered sessions, pay rates and academy pay policies." />
      <div className="academy-tabs" role="tablist">
        {(['statements', 'rates', 'policies', ...(isAdmin ? ['reconciliation'] : [])] as Tab[]).map((item) => (
          <button key={item} type="button" role="tab" aria-selected={tab === item} className={tab === item ? 'is-active' : ''} onClick={() => setParam('tab', item)}>
            {t({ statements: 'Statements', rates: 'Pay Rates', policies: 'Policies', reconciliation: 'Data Review' }[item])}
          </button>
        ))}
      </div>

      {tab === 'statements' && (
        <>
          <div className="academy-month-picker">
            <ActionButton variant="secondary" onClick={() => setParam('month', shiftMonth(month, -1))}>{t('Previous month')}</ActionButton>
            <strong>{month.slice(0, 7)}</strong>
            <ActionButton variant="secondary" onClick={() => setParam('month', shiftMonth(month, 1))}>{t('Next month')}</ActionButton>
          </div>
          <SectionCard title="Teachers this month">
            {!rows ? <p className="academy-note">{t('Loading statements')}</p> : rows.length === 0 ? <p className="academy-note">{t('No sessions this month.')}</p> : (
              <div className="academy-table-wrap">
                <table className="academy-table">
                  <thead><tr><th>{t('Teacher')}</th><th>{t('Status')}</th><th>{t('Payable hours')}</th><th>{t('Total due')}</th><th>{t('Needs attention')}</th><th /></tr></thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.teacher_id} className={row.teacher_id === selectedTeacher ? 'is-selected' : ''}>
                        <td>{row.teacher_name}</td>
                        <td><StatusBadge label={row.status.replace(/_/g, ' ')} /></td>
                        <td>{row.totals.map((total) => `${(total.payable_minutes / 60).toFixed(2)} h`).join(' + ') || '-'}</td>
                        <td>{row.totals.map((total) => formatMoney(total.total_due, total.currency)).join(' + ') || '-'}</td>
                        <td>
                          {row.missing_rate_rows > 0 && <StatusBadge label="missing rate" tone="danger" />}
                          {row.flagged_rows - row.missing_rate_rows > 0 && <StatusBadge label="policy needed" tone="danger" />}
                          {row.unresolved_sessions > 0 && <StatusBadge label={t('{{count}} without outcome', { count: row.unresolved_sessions })} tone="warning" />}
                        </td>
                        <td><ActionButton variant="secondary" onClick={() => setParam('teacher', row.teacher_id)}>{t('Open')}</ActionButton></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
          {statement && (
            <SectionCard title="Statement">
              <StatementView statement={statement} canManage onAction={(action) => {
                if (action === 'review' && statementId) act(() => submitStatementForReview(statementId), 'Statement sent for review.');
                else if (action !== 'review') {
                  setForm((current) => ({ ...current, currency: currencies[0] || current.currency, acknowledge: false }));
                  setModal(action);
                }
              }} />
            </SectionCard>
          )}
        </>
      )}

      {tab === 'rates' && (
        <div className="dashboard-grid dashboard-grid-2">
          <SectionCard title="Teachers">
            <div className="academy-table-wrap">
              <table className="academy-table">
                <thead><tr><th>{t('Teacher')}</th><th>{t('Current rate')}</th><th>{t('Effective from')}</th><th /></tr></thead>
                <tbody>
                  {teachers.map((teacher) => (
                    <tr key={teacher.teacher_id} className={teacher.teacher_id === rateTeacher ? 'is-selected' : ''}>
                      <td>{teacher.full_name}{teacher.status !== 'active' && <small className="academy-muted"> · {t(teacher.status)}</small>}</td>
                      <td>{teacher.hourly_rate ? formatMoney(teacher.hourly_rate, teacher.currency) : <StatusBadge label="missing rate" tone="danger" />}</td>
                      <td>{teacher.effective_from || '-'}</td>
                      <td><ActionButton variant="secondary" onClick={() => setRateTeacher(teacher.teacher_id)}>{t('Manage')}</ActionButton></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>
          {rateTeacher && (
            <SectionCard title="Rate history" subtitle="A new rate applies from its effective date. Approved statements never change; corrections appear as adjustments.">
              <ul className="academy-history">{rates.map((rate) => <li key={rate.id}>{rate.effective_from} · <strong>{formatMoney(rate.hourly_rate, rate.currency)}</strong> / {t('hour')}{rate.note ? ` · ${rate.note}` : ''}</li>)}</ul>
              <form className="dashboard-form" onSubmit={saveRate}>
                <label><span>{t('Hourly rate')}</span><input type="number" min="0.01" step="0.01" value={form.rate} onChange={(event) => setForm((current) => ({ ...current, rate: event.target.value }))} required /></label>
                <label><span>{t('Currency')}</span><input maxLength={3} value={form.rateCurrency} onChange={(event) => setForm((current) => ({ ...current, rateCurrency: event.target.value.toUpperCase() }))} required /></label>
                <label><span>{t('Effective from')}</span><input type="date" value={form.effectiveFrom} onChange={(event) => setForm((current) => ({ ...current, effectiveFrom: event.target.value }))} required /></label>
                <label><span>{t('Note (optional)')}</span><input value={form.rateNote} onChange={(event) => setForm((current) => ({ ...current, rateNote: event.target.value }))} /></label>
                <ActionButton type="submit" variant="copper">{t('Save Rate')}</ActionButton>
              </form>
            </SectionCard>
          )}
        </div>
      )}

      {tab === 'policies' && <PoliciesPanel canEdit={isAdmin} notify={notify} />}

      {tab === 'reconciliation' && isAdmin && (
        <SectionCard title="Historical data review" subtitle="Records the migration could not link with certainty. Nothing here was changed automatically.">
          {!reconciliation ? <p className="academy-note">{t('Loading')}</p> : (
            <div className="academy-reconciliation">
              {Object.entries(reconciliation).map(([key, value]) => (
                <details key={key}>
                  <summary>{t(key.replace(/_/g, ' '))}: <strong>{Array.isArray(value) ? value.length : value === null ? 0 : String(value)}</strong></summary>
                  {Array.isArray(value) && <pre>{JSON.stringify(value, null, 2)}</pre>}
                </details>
              ))}
            </div>
          )}
        </SectionCard>
      )}

      {modal && statement && (
        <DashboardModal title={modal === 'approve' ? 'Approve Statement' : modal === 'paid' ? 'Record Payment' : 'Add Adjustment'} subtitle={`${statement.teacher.full_name} · ${statement.period_month.slice(0, 7)}`} onClose={() => setModal(null)}>
          <form className="dashboard-form" onSubmit={submitModal}>
            {modal === 'approve' && (
              <>
                <p className="academy-note">{t('After approval the amounts are frozen. Later corrections become explicit adjustments on the next open statement.')}</p>
                {statement.unresolved_sessions > 0 && (
                  <label className="dashboard-check-filter"><input type="checkbox" checked={form.acknowledge} onChange={(event) => setForm((current) => ({ ...current, acknowledge: event.target.checked }))} />{t('Approve anyway: {{count}} sessions without an outcome will be paid later as adjustments if needed.', { count: statement.unresolved_sessions })}</label>
                )}
              </>
            )}
            {modal === 'paid' && (
              <>
                <label><span>{t('Payment date')}</span><input type="date" value={form.paidOn} onChange={(event) => setForm((current) => ({ ...current, paidOn: event.target.value }))} required /></label>
                <label><span>{t('Reference or receipt')}</span><input value={form.reference} onChange={(event) => setForm((current) => ({ ...current, reference: event.target.value }))} /></label>
                <label><span>{t('Note (optional)')}</span><input value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} /></label>
              </>
            )}
            {modal === 'adjust' && (
              <>
                <label><span>{t('Amount (negative to deduct)')}</span><input type="number" step="0.01" value={form.amount} onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))} required /></label>
                <label><span>{t('Currency')}</span><input maxLength={3} value={form.currency} onChange={(event) => setForm((current) => ({ ...current, currency: event.target.value.toUpperCase() }))} required /></label>
                <label><span>{t('Minutes (optional)')}</span><input type="number" value={form.minutes} onChange={(event) => setForm((current) => ({ ...current, minutes: event.target.value }))} /></label>
                <label><span>{t('Reason')}</span><textarea rows={2} value={form.reason} onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))} required /></label>
              </>
            )}
            <div className="dashboard-form-actions">
              <ActionButton type="submit" variant="copper">{t('Confirm')}</ActionButton>
              <ActionButton type="button" variant="secondary" onClick={() => setModal(null)}>{t('Cancel')}</ActionButton>
            </div>
          </form>
        </DashboardModal>
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

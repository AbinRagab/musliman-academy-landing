import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardPageHeader from '../components/DashboardPageHeader';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import StatCard from '../components/StatCard';
import Toast, { type ToastMessage } from '../components/Toast';
import { useAuth } from '../auth/AuthProvider';
import {
  getTeacherProfileRecord,
  listTeacherPayRates,
  saveTeacherProfileRecord,
  teacherOperationalMetrics,
  toAcademyError,
  type PayRate,
  type TeacherMetrics,
  type TeacherProfileRecord,
} from '../services/academyOpsService';
import { formatMoney, minutesToHours, monthStart, shiftMonth, timezoneOptions } from '../services/sessionTime';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import TeacherAvailabilityPanel from '../components/scheduling/TeacherAvailabilityPanel';

export function TeacherMetricsPanel({ teacherId, month }: { teacherId: string; month: string }) {
  const { t } = useDashboardLanguage();
  const [metrics, setMetrics] = useState<TeacherMetrics | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    teacherOperationalMetrics(teacherId, month).then((value) => { setMetrics(value); setError(''); }).catch((loadError) => setError(toAcademyError(loadError).message));
  }, [teacherId, month]);
  if (error) return <div className="dashboard-inline-error">{error}</div>;
  if (!metrics) return <p className="academy-note">{t('Loading metrics')}</p>;
  return (
    <>
      <div className="dashboard-grid dashboard-grid-4">
        <StatCard label="Active students" value={metrics.active_students} icon="users" />
        <StatCard label="Scheduled hours" value={minutesToHours(metrics.scheduled_minutes)} icon="calendar" />
        <StatCard label="Completed teaching hours" value={minutesToHours(metrics.completed_minutes)} icon="clock" />
        <StatCard label="Payable hours" value={minutesToHours(metrics.payable_minutes)} icon="award" />
        <StatCard label="Trials held" value={metrics.trials_held} icon="gift" />
        <StatCard label="Trials leading to enrollment" value={metrics.trials_enrolled} icon="checkCircle" />
        <StatCard label="Declined trials" value={metrics.trials_declined} icon="x" />
        <StatCard label="Decisions pending" value={metrics.trials_pending_decision} icon="clock" />
        <StatCard label="Trial no-shows" value={metrics.trial_no_shows} icon="user" />
        <StatCard label="Trial conversion rate" value={metrics.conversion_rate === null ? '-' : `${metrics.conversion_rate}%`} icon="chart" />
      </div>
      <p className="academy-note">
        {t('Conversion rate = trials that led to enrollment ÷ trials held by this teacher in the month ({{enrolled}} ÷ {{held}}). No-shows and cancellations are not counted as held. A lead with several trials counts as one enrollment, credited to the trial named at enrollment.',
          { enrolled: metrics.trials_enrolled, held: metrics.trials_held })}
      </p>
    </>
  );
}

const fields: Array<[keyof TeacherProfileRecord, string, string]> = [
  ['full_name', 'Full name', 'text'],
  ['gender', 'Gender', 'text'],
  ['nationality', 'Nationality', 'text'],
  ['date_of_birth', 'Date of birth', 'date'],
  ['phone', 'Phone', 'tel'],
  ['email', 'Email', 'email'],
  ['years_experience', 'Years of experience', 'number'],
  ['qualification', 'Educational qualification', 'text'],
  ['specialization', 'Specialization', 'text'],
  ['academy_start_date', 'Academy start date', 'date'],
  ['agreed_hours_per_week', 'Agreed working hours (hours per week)', 'number'],
];

export default function TeacherProfilePage() {
  const { teacherId = '' } = useParams();
  const { t } = useDashboardLanguage();
  const { role } = useAuth();
  const canSeePay = role === 'super_admin' || role === 'admin';
  const [record, setRecord] = useState<TeacherProfileRecord | null>(null);
  const [languages, setLanguages] = useState('');
  const [rates, setRates] = useState<PayRate[]>([]);
  const [month, setMonth] = useState(monthStart());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const load = useCallback(() => {
    getTeacherProfileRecord(teacherId)
      .then((value) => { setRecord(value); setLanguages((value.languages || []).join(', ')); })
      .catch((loadError) => setError(toAcademyError(loadError).message));
    if (canSeePay) listTeacherPayRates(teacherId).then(setRates).catch(() => setRates([]));
  }, [teacherId, canSeePay]);
  useEffect(load, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record) return;
    setSaving(true);
    try {
      const { id: _id, profile_id: _profile, ...patch } = record;
      await saveTeacherProfileRecord(teacherId, {
        ...patch,
        years_experience: record.years_experience === null || String(record.years_experience) === '' ? null : Number(record.years_experience),
        agreed_hours_per_week: record.agreed_hours_per_week === null || String(record.agreed_hours_per_week) === '' ? null : Number(record.agreed_hours_per_week),
        languages: languages.split(',').map((value) => value.trim()).filter(Boolean),
      });
      setToast({ type: 'success', message: t('Teacher profile saved.') });
    } catch (saveError) {
      setToast({ type: 'error', message: toAcademyError(saveError).message });
    } finally {
      setSaving(false);
    }
  }

  if (error) return <EmptyState title="Teacher unavailable" description={error} />;
  if (!record) return <div className="dashboard-loading" role="status">{t('Loading teacher')}</div>;

  const set = (key: keyof TeacherProfileRecord) => (value: string) => setRecord((current) => current && ({ ...current, [key]: value === '' ? null : value }));
  const currentRate = rates.find((rate) => rate.effective_from <= new Date().toISOString().slice(0, 10));

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="TEACHER PROFILE" title={record.full_name} subtitle="Profile, availability, operational metrics and pay rate." action={(
        <div className="academy-inline-actions">
          <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/timetable?teacher=${teacherId}`}>{t('View timetable')}</Link>
          <Link className="dashboard-action dashboard-action--ghost" to="/dashboard/admin/teachers">{t('All teachers')}</Link>
        </div>
      )} />

      <SectionCard title="Operational metrics" action={(
        <div className="academy-month-picker">
          <ActionButton variant="ghost" onClick={() => setMonth(shiftMonth(month, -1))}>{t('Previous month')}</ActionButton>
          <strong>{month.slice(0, 7)}</strong>
          <ActionButton variant="ghost" onClick={() => setMonth(shiftMonth(month, 1))}>{t('Next month')}</ActionButton>
        </div>
      )}>
        <TeacherMetricsPanel teacherId={teacherId} month={month} />
      </SectionCard>

      <div className="dashboard-grid dashboard-grid-2">
        <SectionCard title="Profile" subtitle="Private HR details: visible to academic administrators and the teacher only.">
          <form className="dashboard-form" onSubmit={save}>
            <div className="convert-form-grid">
              {fields.map(([key, label, type]) => (
                <label key={key}><span>{t(label)}</span><input type={type} value={record[key] === null || record[key] === undefined ? '' : String(record[key])} onChange={(event) => set(key)(event.target.value)} /></label>
              ))}
              <label><span>{t('Teaching languages (comma separated)')}</span><input value={languages} onChange={(event) => setLanguages(event.target.value)} /></label>
              <label>
                <span>{t('Time zone')}</span>
                <select value={record.timezone || ''} onChange={(event) => set('timezone')(event.target.value)}>
                  <option value="">{t('Not set')}</option>
                  {timezoneOptions([record.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </select>
              </label>
              <label>
                <span>{t('Status')}</span>
                <select value={record.status || 'active'} onChange={(event) => set('status')(event.target.value)}>
                  <option value="active">{t('Active')}</option>
                  <option value="inactive">{t('Inactive')}</option>
                </select>
              </label>
              <label className="convert-form-grid__wide"><span>{t('Availability')}</span><textarea rows={2} value={record.availability || ''} onChange={(event) => set('availability')(event.target.value)} /></label>
            </div>
            <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Save Profile')}</ActionButton>
          </form>
        </SectionCard>

        {canSeePay && (
          <SectionCard title="Hourly rate" subtitle="Entered manually by finance. Each rate applies from its effective date.">
            <p>{currentRate ? <>{t('Current rate')}: <strong>{formatMoney(currentRate.hourly_rate, currentRate.currency)}</strong> / {t('hour')} · {t('since {{date}}', { date: currentRate.effective_from })}</> : <span className="academy-warning-inline">{t('No rate entered: sessions are flagged for finance, never paid as zero.')}</span>}</p>
            <ul className="academy-history">{rates.map((rate) => <li key={rate.id}>{rate.effective_from} · {formatMoney(rate.hourly_rate, rate.currency)}{rate.note ? ` · ${rate.note}` : ''}</li>)}</ul>
            <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/payroll?tab=rates`}>{t('Manage rates')}</Link>
            <Link className="dashboard-action dashboard-action--ghost" to={`/dashboard/admin/payroll?month=${month}&teacher=${teacherId}`}>{t('Open monthly statement')}</Link>
          </SectionCard>
        )}
      </div>
      <TeacherAvailabilityPanel teacherId={teacherId} />
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import SectionCard from '../SectionCard';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { ACADEMY_TIMEZONE, formatTime, zonedParts } from '../../services/schedulingTime';
import { getSchedulingReadiness, setSchedulingMode, type SchedulingMode, type SchedulingReadiness } from '../../services/timetableService';
import { readinessProblemLabels, setupGapLabels } from './schedulingLabels';

// Prepare -> enforced is an explicit administrator decision, made with the
// open items in view. Everyone with booking access sees the state and lists.
export default function SchedulingModePanel({ onChanged }: { onChanged?: (mode: SchedulingMode) => void }) {
  const { t, language } = useDashboardLanguage();
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const [data, setData] = useState<SchedulingReadiness | null>(null);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<SchedulingMode | null>(null);
  const [note, setNote] = useState('');
  const [acknowledge, setAcknowledge] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    getSchedulingReadiness(12).then((value) => { setData(value); setError(''); }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : String(loadError)));
  }, []);
  useEffect(load, [load]);

  // Roles without booking access (finance, viewers) do not see this panel.
  if (!data) return error && !/not allowed/i.test(error) ? <div className="dashboard-inline-error" role="alert">{error}</div> : null;
  const openTeachers = data.teachers.length;
  const openAppointments = data.appointments_to_review;
  const hasOpen = openTeachers > 0 || openAppointments > 0;

  async function save() {
    if (!target) return;
    setSaving(true);
    setError('');
    try {
      await setSchedulingMode(target, note, acknowledge);
      setMessage(t(target === 'enforced' ? 'The scheduling rules are now enforced.' : 'Back in preparation mode. Teacher setup, appointments and guest links are unchanged.'));
      setTarget(null);
      setNote('');
      setAcknowledge(false);
      onChanged?.(target);
      load();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  }

  const enforced = data.mode === 'enforced';
  return (
    <SectionCard
      title={enforced ? 'Scheduling rules: enforced' : 'Scheduling rules: preparation mode'}
      subtitle={enforced
        ? 'Bookings must fit the teacher\'s recorded hours and program–language qualifications. Double-booking is refused.'
        : 'Teacher hours and qualifications are recorded and shown, but do not block bookings yet. Staff may make a labelled manual choice. Double-booking is refused.'}
      action={data.can_change ? (
        <ActionButton variant={enforced ? 'secondary' : 'copper'} onClick={() => { setTarget(enforced ? 'prepare' : 'enforced'); setMessage(''); }}>
          {t(enforced ? 'Switch back to preparation…' : 'Enforce the rules…')}
        </ActionButton>
      ) : undefined}
    >
      <div className={`scheduling-mode scheduling-mode--${data.mode}`}>
        <p className="scheduling-mode__summary" role="status">
          <span className="scheduling-mode__badge">{t(enforced ? 'Enforced' : 'Preparation')}</span>
          {' '}{t('{{ready}} of {{total}} active teachers have complete records · {{count}} upcoming appointments need review', { ready: data.teachers_ready, total: data.active_teachers, count: openAppointments })}
          {data.changed_at && <span className="academy-muted"> · {t('Last changed {{date}}', { date: zonedParts(data.changed_at, ACADEMY_TIMEZONE).date })}{data.changed_by ? ` (${data.changed_by})` : ''}</span>}
        </p>
        {message && <p className="academy-success" role="status">{message}</p>}

        <details open={openTeachers > 0 && openTeachers <= 10}>
          <summary>{t('Teachers who still need setup')} ({openTeachers})</summary>
          {openTeachers === 0 ? <p className="academy-muted">{t('Every active teacher has a time zone, weekly hours and at least one program–language qualification.')}</p> : (
            <ul className="academy-history">
              {data.teachers.map((item) => (
                <li key={item.id}>
                  <strong>{item.full_name}</strong> · {item.missing.map((gap) => t(setupGapLabels[gap])).join(' · ')}
                  {item.upcoming > 0 && <> · {t('{{count}} upcoming appointments', { count: item.upcoming })}</>}
                  {' '}<Link to={`/dashboard/admin/teachers/${item.id}#availability`}>{t('Complete setup')}</Link>
                </li>
              ))}
            </ul>
          )}
        </details>
        <details open={openAppointments > 0 && openAppointments <= 10}>
          <summary>{t('Upcoming appointments that need review')} ({openAppointments})</summary>
          {openAppointments === 0 ? <p className="academy-muted">{t('Every upcoming appointment fits its teacher\'s records.')}</p> : (
            <ul className="academy-history">
              {data.appointments.map((item) => (
                <li key={item.appointment_id}>
                  <strong>{item.learner_name || t('Learner')}</strong> · {zonedParts(item.starts_at, ACADEMY_TIMEZONE).date} <bdi dir="ltr">{formatTime(item.starts_at, ACADEMY_TIMEZONE, locale)}</bdi> ({ACADEMY_TIMEZONE})
                  {' '}· {item.teacher_name} · {t(item.session_type === 'trial' ? 'Free trial' : 'Regular session')} · {item.problems.map((code) => t(readinessProblemLabels[code] || code)).join(' · ')}
                  {' '}{item.class_id ? <Link to={`/dashboard/admin/sessions/${item.class_id}`}>{t('Open')}</Link> : <Link to="/dashboard/admin/free-trials">{t('Open trial')}</Link>}
                </li>
              ))}
            </ul>
          )}
        </details>
      </div>

      {target && (
        <DashboardModal title={target === 'enforced' ? 'Enforce the scheduling rules' : 'Switch back to preparation mode'} onClose={() => setTarget(null)}>
          {target === 'enforced' ? (
            <>
              <p>{t('From the moment you confirm, every new booking, reschedule, teacher change, weekly schedule and enrollment must fit the teacher\'s recorded hours and program–language qualifications. Existing appointments are not changed.')}</p>
              {hasOpen && (
                <div className="unconfirmed-panel" role="alert">
                  <strong>{t('{{teachers}} teachers still need setup and {{appointments}} upcoming appointments need review.', { teachers: openTeachers, appointments: openAppointments })}</strong>
                  <label className="unconfirmed-panel__ack">
                    <input type="checkbox" checked={acknowledge} onChange={(event) => setAcknowledge(event.target.checked)} />
                    <span>{t('I understand: incomplete teachers cannot be booked until their records are complete.')}</span>
                  </label>
                </div>
              )}
            </>
          ) : (
            <p>{t('Bookings will again be allowed with incomplete teacher records, as a labelled manual choice. Teacher setup, appointments, guest links and double-booking protection stay as they are.')}</p>
          )}
          <label className="dashboard-form"><span>{t('Note for the change log')}</span><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
          {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
          <div className="dashboard-form-actions">
            <ActionButton variant="copper" disabled={saving || (target === 'enforced' && hasOpen && !acknowledge)} onClick={save}>
              {t(saving ? 'Saving...' : target === 'enforced' ? 'Enforce now' : 'Switch to preparation')}
            </ActionButton>
            <ActionButton variant="ghost" onClick={() => setTarget(null)}>{t('Cancel')}</ActionButton>
          </div>
        </DashboardModal>
      )}
    </SectionCard>
  );
}

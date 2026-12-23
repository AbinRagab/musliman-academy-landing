import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import JoinSessionButton from '../components/academy/JoinSessionButton';
import SessionTimeText from '../components/academy/SessionTimeText';
import { getMyLearnersOverview, toAcademyError, type LearnerOverview } from '../services/academyOpsService';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { readSelectedLearner, selectedLearnerKey } from '../components/academy/academyOptions';
import { formatDate, formatDateTime } from '../i18n/format';

// Student or guardian home: next session in local time, teacher, Join,
// recent schedule changes, latest summary and homework, balance and next due.
export default function LearnerHomePanel({ onLearnerChange }: { onLearnerChange?: (studentId: string) => void }) {
  const { t } = useDashboardLanguage();
  const [learners, setLearners] = useState<LearnerOverview[] | null>(null);
  const [selected, setSelected] = useState<string | null>(readSelectedLearner());
  const [error, setError] = useState('');

  useEffect(() => {
    getMyLearnersOverview().then(setLearners).catch((loadError) => setError(toAcademyError(loadError).message));
  }, []);

  if (error) return <div className="dashboard-inline-error">{error}</div>;
  if (!learners || learners.length === 0) return null;
  const learner = learners.find((row) => row.student_id === selected) || learners[0];
  const next = learner.next_session;

  function choose(studentId: string) {
    setSelected(studentId);
    try { window.localStorage.setItem(selectedLearnerKey, studentId); } catch { /* per-viewer convenience only */ }
    onLearnerChange?.(studentId);
  }

  return (
    <div className="academy-learner-home">
      {learners.length > 1 && (
        <div className="academy-tabs" role="tablist" aria-label={t('Choose a learner')}>
          {learners.map((row) => (
            <button key={row.student_id} type="button" role="tab" aria-selected={row.student_id === learner.student_id} className={row.student_id === learner.student_id ? 'is-active' : ''} onClick={() => choose(row.student_id)}>
              {row.student_name}
            </button>
          ))}
        </div>
      )}
      <div className="dashboard-grid dashboard-grid-2">
        <SectionCard title="Next session" subtitle={`${learner.student_name} · ${learner.program || ''}`}>
          {next ? (
            <div className="academy-next-session">
              <SessionTimeText startsAt={next.starts_at} timezone={next.timezone} viewerTimezone={learner.timezone} />
              <p>{t('Teacher')}: <strong>{next.teacher_name || learner.teacher_name || '-'}</strong> · {t('{{count}} minutes', { count: next.duration_minutes })}</p>
              {next.rescheduled && <StatusBadge label="rescheduled" tone="warning" />}
              <JoinSessionButton classId={next.class_id} status={next.status} linkStatus={next.link_status} joinOpensAt={next.join_opens_at} joinClosesAt={next.join_closes_at} onError={setError} />
            </div>
          ) : <p className="academy-note">{t('No upcoming session scheduled. The academy will add your next class.')}</p>}
          {learner.recent_changes.length > 0 && (
            <ul className="academy-list">
              {learner.recent_changes.map((change, index) => (
                <li key={index}>{t(change.event_type === 'cancelled' ? 'A session was cancelled' : 'A session was moved')} · {formatDate(change.created_at)}{change.new_starts_at ? ` · ${t('new time')}: ${formatDateTime(change.new_starts_at)}` : ''}</li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Package and payments">
          <div className="academy-detail-grid">
            <span>{t('Remaining sessions')}</span><strong>{learner.remaining_sessions ?? 0}</strong>
            <span>{t('Next payment due')}</span><strong>{learner.next_payment_due || t('Nothing due')}</strong>
            {learner.overdue_payments > 0 && <><span>{t('Overdue')}</span><StatusBadge label="overdue" tone="danger" /></>}
          </div>
          <Link className="dashboard-action dashboard-action--secondary" to="/dashboard/student/payments">{t('Payment history')}</Link>
        </SectionCard>
      </div>
      {learner.latest_summary && (
        <SectionCard title="Latest class summary">
          <div className="convert-readonly-grid">
            <span>{t('Lesson covered')} <strong>{learner.latest_summary.lesson_covered || '-'}</strong></span>
            <span>{t('Progress')} <strong>{learner.latest_summary.progress_note || '-'}</strong></span>
            <span>{t('Homework')} <strong>{learner.latest_summary.homework || '-'}</strong></span>
            <span>{t('Teacher summary')} <strong>{learner.latest_summary.student_summary || '-'}</strong></span>
          </div>
        </SectionCard>
      )}
    </div>
  );
}

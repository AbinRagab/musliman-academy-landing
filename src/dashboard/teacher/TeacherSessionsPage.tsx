import { useMemo, useState } from 'react';
import ActionButton from '../components/ActionButton';
import DashboardPageHeader from '../components/DashboardPageHeader';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import ClassReportModal from '../components/academy/ClassReportModal';
import JoinSessionButton from '../components/academy/JoinSessionButton';
import SessionOutcomeModal from '../components/academy/SessionOutcomeModal';
import SessionTimeText from '../components/academy/SessionTimeText';
import TrialReportModal from '../components/academy/TrialReportModal';
import type { MySession } from '../services/academyOpsService';
import { useMySessions } from './useMySessions';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../i18n/catalogLabels';

type Action = { kind: 'outcome' | 'report' | 'trial'; session: MySession } | null;

function SessionRow({ session, onAction, onError }: { session: MySession; onAction: (action: Action) => void; onError: (message: string) => void }) {
  const { t } = useDashboardLanguage();
  const { programLabel } = useCatalogLabels();
  const started = new Date(session.starts_at) <= new Date();
  const upcoming = ['scheduled', 'rescheduled', 'live'].includes(session.status);
  const title = `${session.program ? programLabel(null, session.program) : t('Session')} · ${session.learner_name || ''}`;
  return (
    <article className="academy-session-row">
      <div>
        <div className="academy-session-row__title">
          <strong>{session.learner_name || t('Learner')}</strong>
          <StatusBadge label={session.session_type === 'trial' ? 'trial' : session.program || 'class'} tone={session.session_type === 'trial' ? 'info' : 'neutral'} />
          <StatusBadge label={session.status} />
        </div>
        <SessionTimeText startsAt={session.starts_at} timezone={session.timezone} compact />
        <small className="academy-muted">{t('{{count}} minutes', { count: session.duration_minutes })}</small>
        {session.preparation_notes && <p className="academy-note">{t('Preparation notes')}: {session.preparation_notes}</p>}
      </div>
      <div className="academy-inline-actions">
        {upcoming && <JoinSessionButton classId={session.class_id} status={session.status} linkStatus={session.link_status} joinOpensAt={session.join_opens_at} joinClosesAt={session.join_closes_at} onError={onError} />}
        {started && session.session_type === 'regular' && !session.outcome_recorded && <ActionButton variant="secondary" onClick={() => onAction({ kind: 'outcome', session })}>{t('Record Outcome')}</ActionButton>}
        {session.session_type === 'regular' && session.outcome_recorded && session.status !== 'teacher_absent' && (
          <ActionButton variant={session.report_submitted ? 'ghost' : 'secondary'} onClick={() => onAction({ kind: 'report', session })}>{t(session.report_submitted ? 'Edit Report' : 'Submit Report')}</ActionButton>
        )}
        {started && session.session_type === 'trial' && session.trial_id && (
          <ActionButton variant={session.feedback_submitted ? 'ghost' : 'secondary'} onClick={() => onAction({ kind: 'trial', session })}>{t(session.feedback_submitted ? 'Edit Trial Report' : 'Submit Trial Report')}</ActionButton>
        )}
      </div>
      <span className="dashboard-sr-only">{title}</span>
    </article>
  );
}

export function TeacherTodayPanel({ compact = false }: { compact?: boolean }) {
  const { t } = useDashboardLanguage();
  const { sessions, error, reload } = useMySessions(7, compact ? 2 : 14);
  const [action, setAction] = useState<Action>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const groups = useMemo(() => {
    const rows = sessions || [];
    const todayKey = new Date().toDateString();
    return {
      today: rows.filter((row) => new Date(row.starts_at).toDateString() === todayKey && row.status !== 'cancelled'),
      upcomingTrials: rows.filter((row) => row.session_type === 'trial' && ['scheduled', 'rescheduled'].includes(row.status) && new Date(row.starts_at) > new Date()),
      awaiting: rows.filter((row) => new Date(row.starts_at) <= new Date() && row.status !== 'cancelled' && (
        (row.session_type === 'regular' && (!row.outcome_recorded || (!row.report_submitted && row.status === 'completed')))
        || (row.session_type === 'trial' && !row.feedback_submitted)
      )),
      upcoming: rows.filter((row) => new Date(row.starts_at) > new Date() && ['scheduled', 'rescheduled'].includes(row.status)),
    };
  }, [sessions]);

  if (error) return <div className="dashboard-inline-error">{error}</div>;
  if (!sessions) return <p className="academy-note">{t('Loading sessions')}</p>;

  const done = (message: string) => {
    setAction(null);
    setToast({ type: 'success', message: t(message) });
    reload();
  };
  const onError = (message: string) => setToast({ type: 'error', message });

  return (
    <>
      <SectionCard title="Today's sessions" subtitle="Times are shown in each session's zone and yours.">
        {groups.today.length === 0 ? <p className="academy-note">{t('No sessions today.')}</p> : groups.today.map((session) => <SessionRow key={session.class_id} session={session} onAction={setAction} onError={onError} />)}
      </SectionCard>
      <SectionCard title="Awaiting your action" subtitle="Outcomes and reports for sessions that already started.">
        {groups.awaiting.length === 0 ? <p className="academy-note">{t('Nothing waiting. Thank you!')}</p> : groups.awaiting.map((session) => <SessionRow key={session.class_id} session={session} onAction={setAction} onError={onError} />)}
      </SectionCard>
      {!compact && (
        <>
          <SectionCard title="Assigned trials">
            {groups.upcomingTrials.length === 0 ? <p className="academy-note">{t('No upcoming trials.')}</p> : groups.upcomingTrials.map((session) => <SessionRow key={session.class_id} session={session} onAction={setAction} onError={onError} />)}
          </SectionCard>
          <SectionCard title="Upcoming sessions">
            {groups.upcoming.length === 0 ? <p className="academy-note">{t('No upcoming sessions.')}</p> : groups.upcoming.map((session) => <SessionRow key={session.class_id} session={session} onAction={setAction} onError={onError} />)}
          </SectionCard>
        </>
      )}

      {action?.kind === 'outcome' && (
        <SessionOutcomeModal classId={action.session.class_id} title={`${action.session.program || ''} · ${action.session.learner_name || ''}`} sessionType={action.session.session_type}
          durationMinutes={action.session.duration_minutes} currentStatus={action.session.status} mode="teacher"
          onClose={() => setAction(null)} onSaved={() => done('Outcome saved.')} />
      )}
      {action?.kind === 'report' && (
        <ClassReportModal classId={action.session.class_id} title={`${action.session.program || ''} · ${action.session.learner_name || ''}`}
          initial={{ student_summary: action.session.student_summary, homework: action.session.homework, progress_note: action.session.progress_note }}
          onClose={() => setAction(null)} onSaved={() => done('Report saved.')} />
      )}
      {action?.kind === 'trial' && action.session.trial_id && (
        <TrialReportModal trialId={action.session.trial_id} learnerName={action.session.learner_name || ''} preparationNotes={action.session.preparation_notes}
          durationMinutes={action.session.duration_minutes} onClose={() => setAction(null)} onSaved={() => done('Trial report submitted.')} />
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </>
  );
}

export default function TeacherSessionsPage() {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="MY SESSIONS" title="Sessions" subtitle="Join, record what happened, and submit reports." />
      <TeacherTodayPanel />
      <p className="academy-note">{t('A Join click is not attendance. Record what actually happened.')}</p>
    </div>
  );
}

export function TeacherSessionsUnavailable() {
  return <EmptyState title="Sessions unavailable" description="Your teacher account is not linked to a teacher record yet." />;
}

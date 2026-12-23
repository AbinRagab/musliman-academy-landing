import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import ActionButton from './components/ActionButton';
import SessionTimeText from './components/academy/SessionTimeText';
import { getGuestSession, guestJoinSession, toAcademyError, type GuestSession } from './services/academyOpsService';
import { DashboardLanguageSelect, useDashboardLanguage } from './i18n/DashboardLanguageProvider';

const stateCopy: Record<string, string> = {
  not_open: 'Joining opens shortly before the start time. Please come back then.',
  link_pending: 'The meeting link is not ready yet. Please contact the academy.',
  cancelled: 'This session was cancelled. The academy will contact you.',
  ended: 'This session has ended.',
  not_found: 'This invitation link is not valid. Please contact the academy.',
};

// Guest landing page for one session. Opening, previewing or scanning this
// page records nothing; only the Join button records a join click.
export default function GuestJoinPage() {
  const { token = '' } = useParams();
  const { t } = useDashboardLanguage();
  const [session, setSession] = useState<GuestSession | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.appendChild(meta);
    getGuestSession(token).then(setSession).catch(() => setSession({ state: 'not_found' }));
    return () => { meta.remove(); };
  }, [token]);

  async function join() {
    setJoining(true);
    setError('');
    try {
      const url = await guestJoinSession(token);
      window.location.assign(url);
    } catch (joinError) {
      setError(toAcademyError(joinError).message);
      getGuestSession(token).then(setSession).catch(() => undefined);
    } finally {
      setJoining(false);
    }
  }

  return (
    <main className="academy-guest">
      <div className="academy-guest__card">
        <div className="academy-guest__brand">
          <img src="/assets/musliman-logo-dark-bg-transparent.png" alt={t('Musliman Academy')} />
          <DashboardLanguageSelect />
        </div>
        {!session ? <p role="status">{t('Loading your class')}</p> : session.state === 'not_found' ? (
          <p>{t(stateCopy.not_found)}</p>
        ) : (
          <>
            <h1>{t(session.session_type === 'trial' ? 'Your free trial class' : 'Your class')}</h1>
            {session.learner_first_name && <p>{t('Assalamu alaikum {{name}}', { name: session.learner_first_name })}</p>}
            <dl className="academy-guest__facts">
              <dt>{t('Program')}</dt><dd>{session.program || '-'}</dd>
              <dt>{t('Teacher')}</dt><dd>{session.teacher_name || '-'}</dd>
              <dt>{t('Time')}</dt><dd><SessionTimeText startsAt={session.starts_at} timezone={session.timezone} /></dd>
              <dt>{t('Duration')}</dt><dd>{t('{{count}} minutes', { count: session.duration_minutes || 30 })}</dd>
            </dl>
            {session.state === 'open' ? (
              <ActionButton variant="copper" onClick={join} disabled={joining}>{t(joining ? 'Joining...' : 'Join Class Now')}</ActionButton>
            ) : <p className="academy-note">{t(stateCopy[session.state] || '')}</p>}
            {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
          </>
        )}
      </div>
    </main>
  );
}

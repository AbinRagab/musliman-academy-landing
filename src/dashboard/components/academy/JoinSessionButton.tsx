import { useState } from 'react';
import ActionButton from '../ActionButton';
import { joinClassSession, toAcademyError } from '../../services/academyOpsService';
import { joinState } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

const stateMessages: Record<string, string> = {
  not_open: 'Join opens shortly before the start time.',
  no_link: 'Meeting link missing. The academy has been asked to add it.',
  link_needs_review: 'Meeting link needs review by the academy.',
  ended: 'This session has ended.',
  cancelled: 'This session was cancelled.',
};

// Records a Join click against this occurrence on the server, then opens the
// meeting. Never offered as a working button when the link is missing.
export default function JoinSessionButton({ classId, status, linkStatus, joinOpensAt, joinClosesAt, onError }: {
  classId: string;
  status: string;
  linkStatus: string;
  joinOpensAt: string | null;
  joinClosesAt: string | null;
  onError?: (message: string) => void;
}) {
  const { t } = useDashboardLanguage();
  const [busy, setBusy] = useState(false);
  const state = joinState({ status, linkStatus, joinOpensAt, joinClosesAt });

  if (state !== 'open') {
    return (
      <span className={`academy-join-hint academy-join-hint--${state}`} role="status">
        {t(stateMessages[state] || 'Join is not available.')}
      </span>
    );
  }

  async function join() {
    // Open the tab synchronously so pop-up blockers allow it, then point it at the link.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    try {
      const url = await joinClassSession(classId);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (error) {
      tab?.close();
      onError?.(toAcademyError(error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ActionButton type="button" variant="copper" onClick={join} disabled={busy}>
      {t(busy ? 'Joining...' : 'Join')}
    </ActionButton>
  );
}

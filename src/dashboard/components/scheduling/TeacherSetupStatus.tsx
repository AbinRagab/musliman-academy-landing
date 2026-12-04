import { useEffect, useState } from 'react';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { getTeacherSetupStatus, type SchedulingMode, type SetupGap } from '../../services/timetableService';
import { setupGapLabels } from './schedulingLabels';

// Under a plain teacher list (teacher change, enrollment): what this teacher's
// records do not confirm, and whether that blocks saving in the current mode.
export default function TeacherSetupStatus({ teacherId, programId = null, language = null }: { teacherId: string; programId?: string | null; language?: string | null }) {
  const { t } = useDashboardLanguage();
  const [status, setStatus] = useState<{ mode: SchedulingMode; missing: SetupGap[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    if (!teacherId) return undefined;
    getTeacherSetupStatus(teacherId, programId, language)
      .then((value) => { if (!cancelled) setStatus(value); })
      .catch(() => { if (!cancelled) setStatus(null); });
    return () => { cancelled = true; };
  }, [teacherId, programId, language]);

  if (!status || !status.missing.length) return null;
  const items = status.missing.map((gap) => t(setupGapLabels[gap])).join(' · ');
  return status.mode === 'prepare' ? (
    <div className="unconfirmed-panel" role="note">
      <strong>{t('Teacher setup incomplete')}</strong>: {t('Unconfirmed')}: {items}.
      {' '}{t('Allowed in preparation mode; double-booking is still refused.')}
    </div>
  ) : (
    <div className="academy-warning" role="status">
      {t('This teacher cannot be booked while the scheduling rules are enforced')}: {items}.
    </div>
  );
}

import { browserTimezone, formatInZone } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

// The session's own time with its zone, plus the viewer's local time when the
// zones differ, so a learner in New York and a teacher in Riyadh read the same
// occurrence correctly.
export default function SessionTimeText({ startsAt, timezone, viewerTimezone, compact = false }: {
  startsAt: string | null | undefined;
  timezone: string | null | undefined;
  viewerTimezone?: string | null;
  compact?: boolean;
}) {
  const { t, language } = useDashboardLanguage();
  if (!startsAt) return <span className="academy-muted">{t('Time not set')}</span>;
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const zone = timezone || 'Africa/Cairo';
  const session = formatInZone(startsAt, zone, locale);
  const viewerZone = viewerTimezone || browserTimezone();
  const viewer = viewerZone !== session.zone ? formatInZone(startsAt, viewerZone, locale) : null;
  return (
    <span className={`academy-time ${compact ? 'academy-time--compact' : ''}`}>
      <strong>{session.date} · {session.time}</strong>
      <small>{session.zone}{session.offset ? ` (${session.offset})` : ''}</small>
      {viewer && <small className="academy-time__viewer">{t('Your time: {{time}}', { time: `${viewer.date} ${viewer.time} (${viewer.zone})` })}</small>}
    </span>
  );
}

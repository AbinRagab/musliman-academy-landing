import type { LeadActivity } from '../services/leadsService';
import { activityText, activityTitle } from '../i18n/activityText';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

function formatDate(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

export default function LeadTimeline({ activities }: { activities: LeadActivity[] }) {
  const { language, t } = useDashboardLanguage();

  return (
    <div className="lead-timeline">
      {activities.length ? activities.map((activity) => (
        <article className="lead-timeline__item" key={activity.id}>
          <span />
          <div>
            <strong>{activityTitle(activity.action_type, t)}</strong>
            {/* Known sentences in the page language; staff-written and unknown text exactly as stored (P2-F2). */}
            <p>{activityText(activity.action_type, activity.description, t)}</p>
            <small>{formatDate(activity.created_at, language)}</small>
          </div>
        </article>
      )) : (
        <div className="lead-kanban__empty">{t('No activity recorded yet.')}</div>
      )}
    </div>
  );
}

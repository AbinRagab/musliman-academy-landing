import Icon from '../../components/Icon';
import ActionButton from './ActionButton';
import StatusBadge from './StatusBadge';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

export type ScheduleItem = {
  time: string;
  title: string;
  meta: string;
  status: string;
  platform?: string;
};

export default function ScheduleCard({
  items,
  onViewDetails,
  actionLabel = 'View Details',
}: {
  items: ScheduleItem[];
  onViewDetails?: (item: ScheduleItem) => void;
  actionLabel?: string;
}) {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-schedule-list">
      {items.map((item) => (
        <article className="dashboard-schedule-card" key={`${item.time}-${item.title}`}>
          <div className="dashboard-schedule-card__time">{item.time}</div>
          <div>
            <h3>{t(item.title)}</h3>
            <p>{t(item.meta)}</p>
            {item.platform && <small><Icon name="video" size={14} /> {t(item.platform)}</small>}
          </div>
          <StatusBadge label={item.status} />
          <ActionButton
            variant="secondary"
            onClick={() => {
              onViewDetails?.(item);
            }}
            disabled={!onViewDetails}
          >
            {t(actionLabel)}
          </ActionButton>
        </article>
      ))}
    </div>
  );
}

import type { StatusTone } from '../types';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import Badge from './ui/Badge';

const toneByStatus: Record<string, StatusTone> = {
  active: 'success',
  enabled: 'success',
  paid: 'success',
  present: 'success',
  converted: 'success',
  completed: 'success',
  ready: 'success',
  live: 'info',
  upcoming: 'info',
  scheduled: 'neutral',
  disabled: 'neutral',
  inactive: 'neutral',
  pending: 'warning',
  'pending payment': 'warning',
  overdue: 'danger',
  late: 'warning',
  draft: 'warning',
  'needs review': 'danger',
  absent: 'danger',
  'no show': 'danger',
  no_show: 'danger',
  lost: 'danger',
  contacted: 'info',
  new: 'info',
  trial_scheduled: 'info',
  follow_up_later: 'warning',
};

export default function StatusBadge({ label, tone }: { label: string; tone?: StatusTone }) {
  const { t, language } = useDashboardLanguage();
  const normalizedLabel = label.toLowerCase().replace(/_/g, ' ');
  const resolvedTone = tone || toneByStatus[label.toLowerCase()] || toneByStatus[normalizedLabel] || 'neutral';

  // Prefer the label as written ("Calculated by System"); fall back to the normalised status key ("in_progress").
  const text = t(label) !== label ? t(label) : t(normalizedLabel);
  // Sentence case in English ("Trial scheduled", not "trial scheduled"); Arabic has no letter case.
  const display = language === 'en' && text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  return <Badge tone={resolvedTone}>{display}</Badge>;
}

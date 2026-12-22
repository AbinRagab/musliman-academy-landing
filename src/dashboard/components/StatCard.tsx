import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import MetricCard from './ui/MetricCard';

type StatCardProps = {
  label: string;
  value: string | number;
  trend?: string;
  icon?: string;
};

/** Page counts (not catalogue KPIs). Same tile as KpiCard. */
export default function StatCard({ label, value, trend, icon = 'chart' }: StatCardProps) {
  const { t } = useDashboardLanguage();
  return <MetricCard icon={icon} label={t(label)} value={typeof value === 'string' ? t(value) : value} note={trend ? t(trend) : null} />;
}

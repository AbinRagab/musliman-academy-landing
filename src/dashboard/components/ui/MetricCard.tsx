import type { ReactNode } from 'react';
import Icon from '../../../components/Icon';

type MetricCardProps = {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  icon?: string;
  /** Extra attributes for tests and the KPI contract (data-kpi, data-state). */
  dataAttributes?: Record<`data-${string}`, string>;
  busy?: boolean;
  title?: string;
};

/** Presentational metric tile shared by KpiCard (catalogue KPIs) and StatCard (page counts). */
export default function MetricCard({ label, value, note, icon = 'chart', dataAttributes, busy, title }: MetricCardProps) {
  return (
    <article className="dashboard-stat" aria-busy={busy || undefined} title={title} {...dataAttributes}>
      <div className="dashboard-stat__icon">
        <Icon name={icon} size={22} />
      </div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
      </div>
    </article>
  );
}

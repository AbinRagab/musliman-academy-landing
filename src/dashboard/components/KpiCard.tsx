import type { ReactNode } from 'react';
import Icon from '../../components/Icon';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { KPI_DEFINITIONS, type DashboardKpis, type KpiId } from '../kpi/definitions';
import { describeKpi } from '../kpi/format';

export type KpiState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: DashboardKpis };

type KpiCardProps = {
  id: KpiId;
  state: KpiState;
  onRetry?: () => void;
  /** Shown for period KPIs when there is no more specific note, e.g. "This month (Cairo)". */
  periodLabel?: string;
};

/**
 * One KPI with distinct states: loading (skeleton), error (message + retry), zero ("0"),
 * rate without denominator ("—" + reason) and multi-currency money (one line per currency).
 * Cards for groups the role cannot see render nothing.
 */
export default function KpiCard({ id, state, onRetry, periodLabel }: KpiCardProps) {
  const { t, language } = useDashboardLanguage();
  const definition = KPI_DEFINITIONS[id];
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en';

  let value: ReactNode;
  let note: ReactNode = null;

  if (state.status === 'loading') {
    value = <span className="dashboard-stat__skeleton" aria-hidden="true" />;
    note = t('Loading…');
  } else if (state.status === 'error') {
    value = '—';
    note = (
      <span className="dashboard-stat__error" role="alert">
        {t("Couldn't load")}
        {onRetry && <button type="button" className="dashboard-stat__retry" onClick={onRetry}>{t('Retry')}</button>}
      </span>
    );
  } else {
    const display = describeKpi(state.data, id, t, locale);
    if (!display) return null;
    value = Array.isArray(display.value)
      ? <span className="dashboard-stat__money">{display.value.map((line) => <span key={line}>{line}</span>)}</span>
      : display.value;
    note = display.note ?? (definition.scope === 'period' ? periodLabel ?? null : null);
  }

  return (
    <article className="dashboard-stat" data-kpi={id} data-state={state.status} aria-busy={state.status === 'loading'} title={t(definition.definition)}>
      <div className="dashboard-stat__icon">
        <Icon name={definition.icon} size={22} />
      </div>
      <div>
        <span>{t(definition.label)}</span>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
      </div>
    </article>
  );
}

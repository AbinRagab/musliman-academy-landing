import { formatMoney, ratePercent, readKpi, type DashboardKpis, type KpiId } from './definitions';

type Translate = (message: string, params?: Record<string, string | number>) => string;

export type KpiDisplay = {
  /** One string, or one per currency for money. */
  value: string | string[];
  note: string | null;
};

/** How a KPI reads on a card or in a report row. null = the caller's role does not receive it. */
export function describeKpi(data: DashboardKpis, id: KpiId, t: Translate, locale: string): KpiDisplay | null {
  const numbers = new Intl.NumberFormat(locale);
  const kpi = readKpi(data, id);
  if (kpi.kind === 'unavailable') return null;

  if (kpi.kind === 'count') {
    return { value: numbers.format(kpi.value), note: kpi.secondary ? t(kpi.secondary.key, kpi.secondary.params) : null };
  }

  if (kpi.kind === 'rate') {
    const percent = ratePercent(kpi.numerator, kpi.denominator);
    if (percent === null) return { value: '—', note: t('No records in this period to calculate a rate') };
    const ofText = t('{{numerator}} of {{denominator}}', { numerator: numbers.format(kpi.numerator), denominator: numbers.format(kpi.denominator) });
    const excused = id === 'O7' ? data.operations?.O7_attendance.excused ?? 0 : 0;
    return {
      value: `${numbers.format(percent)}%`,
      note: excused > 0 ? `${ofText} · ${t('{{count}} excused', { count: numbers.format(excused) })}` : ofText,
    };
  }

  if (kpi.lines.length === 0) {
    return { value: numbers.format(0), note: id === 'F2' ? t('Nothing outstanding') : t('No payments in this period') };
  }
  const value = kpi.lines.map((line) => formatMoney(line.amount, line.currency, locale));
  if (id === 'F2') {
    const overdue = kpi.lines.reduce((sum, line) => sum + (line.overdue_rows || 0), 0);
    return { value, note: overdue > 0 ? t('{{count}} overdue', { count: numbers.format(overdue) }) : t('None overdue') };
  }
  const rows = kpi.lines.reduce((sum, line) => sum + line.rows, 0);
  return { value, note: t('{{count}} payments', { count: numbers.format(rows) }) };
}

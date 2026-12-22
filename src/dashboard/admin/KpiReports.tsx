import { useMemo, useState } from 'react';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import SectionCard from '../components/SectionCard';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { KPI_DEFINITIONS, REPORT_TABS, currentCairoMonth, isValidPeriod, previousCairoMonth, type KpiId } from '../kpi/definitions';
import { describeKpi } from '../kpi/format';
import { useDashboardKpis } from '../kpi/useDashboardKpis';

type ReportRow = { id: KpiId; metric: string; value: string; detail: string; definition: string };

function csvEscape(value: unknown) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Reports: every row is a KPI from the shared catalogue for one Cairo period
 * (default: the current calendar month). Money stays per currency; no estimated costs.
 */
export default function KpiReports() {
  const { t, language } = useDashboardLanguage();
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en';
  const [draft, setDraft] = useState(currentCairoMonth);
  const [period, setPeriod] = useState(currentCairoMonth);
  const [activeTab, setActiveTab] = useState<(typeof REPORT_TABS)[number]['tab']>('Admissions');
  const { state, reload } = useDashboardKpis(period);
  const draftValid = isValidPeriod(draft.from, draft.to);

  function apply(next: { from: string; to: string }) {
    setDraft(next);
    if (isValidPeriod(next.from, next.to)) setPeriod(next);
  }

  const rowsByTab = useMemo(() => {
    const result = new Map<string, ReportRow[]>();
    if (state.status !== 'ready') return result;
    for (const { tab, ids } of REPORT_TABS) {
      const rows: ReportRow[] = [];
      for (const id of ids) {
        const display = describeKpi(state.data, id, t, locale);
        if (!display) continue;
        rows.push({
          id,
          metric: t(KPI_DEFINITIONS[id].label),
          value: Array.isArray(display.value) ? display.value.join(' · ') : display.value,
          detail: display.note || '',
          definition: t(KPI_DEFINITIONS[id].definition),
        });
      }
      if (rows.length) result.set(tab, rows);
    }
    return result;
  }, [locale, state, t]);

  const tabs = REPORT_TABS.filter(({ tab }) => state.status !== 'ready' || rowsByTab.has(tab));
  const currentTab = tabs.some(({ tab }) => tab === activeTab) ? activeTab : tabs[0]?.tab;
  const rows = (currentTab && rowsByTab.get(currentTab)) || [];

  function exportCsv() {
    if (state.status !== 'ready') return;
    const lines = [['metric', 'value', 'detail', 'definition', 'period_from', 'period_to', 'timezone'].join(',')];
    for (const tabRows of rowsByTab.values()) {
      for (const row of tabRows) {
        lines.push([row.metric, row.value, row.detail, row.definition, state.data.period.from, state.data.period.to, state.data.period.timezone].map(csvEscape).join(','));
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `musliman-reports-${period.from}-to-${period.to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const columns: Array<DataTableColumn<ReportRow>> = [
    { header: 'KPI', accessor: (row) => <span className="kpi-report-name"><strong>{row.metric}</strong><small>{row.definition}</small></span> },
    { header: 'Value', accessor: (row) => <strong data-kpi-value={row.id}>{row.value}</strong> },
    { header: 'Detail', accessor: 'detail' },
  ];

  return (
    <>
      <SectionCard title="Report period" subtitle="Dates are academy calendar days in Africa/Cairo.">
        <div className="lead-date-range kpi-report-period">
          <label>
            <span>{t('From')}</span>
            <input type="date" value={draft.from} max={draft.to || undefined} onChange={(event) => apply({ ...draft, from: event.target.value })} />
          </label>
          <label>
            <span>{t('To')}</span>
            <input type="date" value={draft.to} min={draft.from || undefined} onChange={(event) => apply({ ...draft, to: event.target.value })} />
          </label>
          <ActionButton variant="secondary" onClick={() => apply(currentCairoMonth())}><DashboardText>This month</DashboardText></ActionButton>
          <ActionButton variant="secondary" onClick={() => apply(previousCairoMonth())}><DashboardText>Last month</DashboardText></ActionButton>
          <ActionButton variant="secondary" onClick={exportCsv} disabled={state.status !== 'ready'}>
            <Icon name="download" size={18} />
            <DashboardText>Export Reports</DashboardText>
          </ActionButton>
        </div>
        {!draftValid && <p className="dashboard-inline-error" role="alert">{t('Choose a start date on or before the end date, within three years.')}</p>}
        {state.status === 'ready' && (
          <p className="dashboard-list-note">
            {t('Showing {{from}} to {{to}} (Africa/Cairo).', { from: state.data.period.from, to: state.data.period.to })}{' '}
            {state.data.admissions && state.data.admissions.internal_leads_excluded > 0
              ? t('{{count}} Internal/Test leads are excluded from admissions figures.', { count: state.data.admissions.internal_leads_excluded })
              : null}
          </p>
        )}
      </SectionCard>

      {tabs.length > 0 && (
        <div className="admin-tabs" role="tablist" aria-label={t('Report sections')}>
          {tabs.map(({ tab }) => (
            <button key={tab} type="button" role="tab" aria-selected={currentTab === tab} className={currentTab === tab ? 'is-active' : ''} onClick={() => setActiveTab(tab)}>
              <DashboardText>{tab}</DashboardText>
            </button>
          ))}
        </div>
      )}

      <SectionCard title={currentTab || 'Reports & Insights'} subtitle="Figures for the selected period, from the shared KPI definitions.">
        {state.status === 'loading' && <p className="dashboard-empty-copy" role="status">{t('Loading…')}</p>}
        {state.status === 'error' && (
          <p className="dashboard-inline-error" role="alert">
            {t("Couldn't load reports.")} <button type="button" className="dashboard-stat__retry" onClick={reload}>{t('Retry')}</button>
          </p>
        )}
        {state.status === 'ready' && rows.length > 0 && <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} tableClassName="kpi-report-table" />}
        {state.status === 'ready' && rows.length === 0 && <p className="dashboard-empty-copy">{t('No report figures are available for your role.')}</p>}
        {state.status === 'ready' && currentTab === 'Finance' && (
          <p className="dashboard-list-note">{t('Amounts are shown per currency and never added together. Estimated teacher cost and net revenue are not shown until payroll-based figures are available.')}</p>
        )}
      </SectionCard>
    </>
  );
}

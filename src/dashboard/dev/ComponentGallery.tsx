import { useState } from 'react';
import { Badge, Button, DataState, IconButton, MetricCard, PageHeader, Pagination, type DataStatus } from '../components/ui';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

/**
 * Development-only gallery of the shared dashboard components (registered only when
 * import.meta.env.DEV is true). Not translated on purpose: it is a tool for developers.
 */
export default function ComponentGallery() {
  const { t } = useDashboardLanguage();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<DataStatus>('ready');

  return (
    <div className="dashboard-page">
      <PageHeader title="Components" actions={<Button variant="copper" iconStart="plus">Add Lead</Button>} />

      <section className="dashboard-card">
        <h2>Buttons</h2>
        <div className="dashboard-page-actions">
          <Button>Save</Button>
          <Button variant="secondary">Cancel</Button>
          <Button variant="ghost">View Details</Button>
          <Button variant="danger">Delete</Button>
          <Button variant="copper">Record Payment</Button>
          <Button size="sm" variant="secondary" iconStart="refresh">Refresh</Button>
          <Button loading>Save</Button>
          <Button disabled>Save</Button>
          <Button variant="secondary" iconEnd="chevronRight">Next</Button>
          <IconButton icon="x" label="Close" />
          <IconButton icon="chevronRight" label="Next" directional />
        </div>
      </section>

      <section className="dashboard-card">
        <h2>Badges</h2>
        <div className="dashboard-page-actions">
          {(['success', 'info', 'warning', 'danger', 'neutral', 'brand'] as const).map((tone) => (
            <Badge key={tone} tone={tone}>{tone}</Badge>
          ))}
        </div>
      </section>

      <section className="dashboard-stats-grid">
        <MetricCard icon="users" label={t('New student leads')} value={17} note={t('This month (Cairo)')} />
        <MetricCard icon="wallet" label={t('Payments')} value="—" note={t("Couldn't load")} />
        <MetricCard icon="calendar" label={t('Trials next 7 days')} value={0} />
        <MetricCard icon="chart" label={t('Lead conversion')} value="0%" note="0 / 17" busy />
      </section>

      <section className="dashboard-card">
        <h2>Data states</h2>
        <div className="dashboard-page-actions">
          {(['loading', 'error', 'empty', 'ready'] as const).map((value) => (
            <Button key={value} size="sm" variant={value === status ? 'primary' : 'secondary'} onClick={() => setStatus(value)}>{value}</Button>
          ))}
        </div>
        <DataState status={status} subject="payments" error="Network error" onRetry={() => setStatus('ready')} emptyTitle="No payments">
          <p>{t('Ready')}</p>
        </DataState>
        <Pagination total={137} page={page} pageSize={25} onPageChange={setPage} />
      </section>
    </div>
  );
}

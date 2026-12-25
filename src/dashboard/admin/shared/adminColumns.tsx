// Table columns shared by the admin list pages.
import DashboardActionMenu, { type DashboardMenuAction, type DashboardPrimaryAction } from '../../components/DashboardActionMenu';
import type { DataTableColumn } from '../../components/DataTable';
import StatusBadge from '../../components/StatusBadge';
import { statusTone, type GenericRow } from './adminRows';

export const statusColumn = (key = 'status'): DataTableColumn<GenericRow> => ({
  header: 'Status',
  accessor: (row) => <StatusBadge label={String(row[key] || '-')} tone={statusTone(String(row[key] || ''))} />,
});

export function createActionsColumn(
  label: string,
  getPrimary: (row: GenericRow) => DashboardPrimaryAction,
  getItems: (row: GenericRow) => DashboardMenuAction[],
): DataTableColumn<GenericRow> {
  return {
    header: 'Actions',
    accessor: (row) => (
      <DashboardActionMenu
        label={`${label} actions`}
        primaryAction={getPrimary(row)}
        actions={getItems(row)}
      />
    ),
  };
}

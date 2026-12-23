import FilterBar from '../../components/FilterBar';
import ProgramSelect from '../../components/ProgramSelect';
import { Button } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import type { LeadStatus, TeacherOption } from '../../services/leadsService';
import { activeFilterCount, EMPTY_FILTERS, statusFilterOptions, type FollowUpFilter, type LeadListFilters } from './leadList';
import type { QueueConfig } from './queues';
import type { OwnerOption } from './useAdmissionsData';

export type ViewMode = 'table' | 'pipeline';

export default function AdmissionsToolbar({
  queue,
  filters,
  onChange,
  sources,
  owners,
  teachers,
  view,
  onViewChange,
}: {
  queue: QueueConfig;
  filters: LeadListFilters;
  onChange: (filters: LeadListFilters) => void;
  sources: string[];
  owners: OwnerOption[];
  teachers: TeacherOption[];
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
}) {
  const { t } = useDashboardLanguage();
  const { sourceLabel } = useCatalogLabels();
  const set = <K extends keyof LeadListFilters>(key: K, value: LeadListFilters[K]) => onChange({ ...filters, [key]: value });
  const active = activeFilterCount(filters);

  return (
    <div className="admissions-toolbar lead-toolbar">
      <FilterBar search={filters.search} onSearchChange={(value) => set('search', value)}>
        <label>
          <span>{t('Status')}</span>
          <select value={filters.status} onChange={(event) => set('status', event.target.value as LeadStatus | 'all')}>
            {statusFilterOptions(queue).map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Follow-up')}</span>
          <select value={filters.followUp} onChange={(event) => set('followUp', event.target.value as FollowUpFilter)}>
            <option value="all">{t('Any follow-up')}</option>
            <option value="due">{t('Due today or overdue')}</option>
            <option value="overdue">{t('Overdue')}</option>
            <option value="none">{t('No follow-up set')}</option>
          </select>
        </label>
        <label>
          <span>{t(queue.ownerLabel)}</span>
          <select value={filters.owner} onChange={(event) => set('owner', event.target.value)}>
            <option value="all">{t('Everyone')}</option>
            <option value="unassigned">{t('Unassigned')}</option>
            {owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.full_name}</option>)}
          </select>
        </label>
        {queue.conversion && (
          <label>
            <span>{t('Teacher')}</span>
            <select value={filters.teacher} onChange={(event) => set('teacher', event.target.value)}>
              <option value="all">{t('All teachers')}</option>
              <option value="unassigned">{t('No teacher')}</option>
              {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
            </select>
          </label>
        )}
        <ProgramSelect label={t('Program')} value={filters.program} onChange={(value) => set('program', value)} includeAllOption />
        <label>
          <span>{t('Source')}</span>
          <select value={filters.source} onChange={(event) => set('source', event.target.value)}>
            <option value="all">{t('All sources')}</option>
            {sources.map((source) => <option key={source} value={source}>{sourceLabel(source)}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Created from')}</span>
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => set('from', event.target.value)} />
        </label>
        <label>
          <span>{t('Created to')}</span>
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => set('to', event.target.value)} />
        </label>
      </FilterBar>
      <div className="admissions-toolbar__row">
        <div className="admissions-toolbar__summary">
          {active > 0 && (
            <>
              <span>{t('{{count}} filters applied', { count: active })}</span>
              <Button variant="ghost" size="sm" onClick={() => onChange(EMPTY_FILTERS)}>{t('Clear filters')}</Button>
            </>
          )}
        </div>
        <div className="dashboard-view-toggle" role="group" aria-label={t('View')}>
          <button className={view === 'table' ? 'is-active' : ''} type="button" aria-pressed={view === 'table'} onClick={() => onViewChange('table')}>{t('Table')}</button>
          <button className={view === 'pipeline' ? 'is-active' : ''} type="button" aria-pressed={view === 'pipeline'} onClick={() => onViewChange('pipeline')}>{t('Pipeline')}</button>
        </div>
      </div>
    </div>
  );
}

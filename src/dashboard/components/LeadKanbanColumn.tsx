import { useDroppable } from '@dnd-kit/core';
import { useState } from 'react';
import LeadStatusBadge from './LeadStatusBadge';
import LeadKanbanCard from './LeadKanbanCard';
import type { LeadRecord, LeadStatus } from '../services/leadsService';
import type { LeadSignal } from '../services/kpiService';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

export type LeadKanbanColumnConfig = {
  status: LeadStatus;
  label: string;
};

export default function LeadKanbanColumn({
  column,
  leads,
  total,
  signals,
  canDrag,
  onOpenLead,
  onQuickStatus,
}: {
  column: LeadKanbanColumnConfig;
  leads: LeadRecord[];
  /** Exact number of leads in this stage when only the first cards are loaded (server paging). */
  total?: number;
  signals?: Map<string, LeadSignal>;
  canDrag: boolean;
  onOpenLead: (lead: LeadRecord) => void;
  onQuickStatus: (lead: LeadRecord) => void;
}) {
  const { t } = useDashboardLanguage();
  const [visibleCount, setVisibleCount] = useState(10);
  const { isOver, setNodeRef } = useDroppable({
    id: column.status,
    data: { status: column.status },
  });
  const visibleLeads = leads.slice(0, visibleCount);
  const hiddenCount = Math.max(leads.length - visibleLeads.length, 0);
  const notLoaded = Math.max((total ?? leads.length) - leads.length, 0);

  return (
    <section ref={setNodeRef} className={`lead-kanban__column${isOver ? ' is-over' : ''}`}>
      <div className="lead-kanban__header">
        <LeadStatusBadge status={column.status} />
        <strong className="lead-kanban__count">{total ?? leads.length}</strong>
      </div>
      <div className="lead-kanban__cards">
        {leads.length ? (
          <>
            {visibleLeads.map((lead) => (
              <LeadKanbanCard
                key={lead.id}
                lead={lead}
                signal={signals?.get(lead.id)}
                canDrag={canDrag}
                onOpen={onOpenLead}
                onQuickStatus={onQuickStatus}
              />
            ))}
            {hiddenCount > 0 && (
              <button className="lead-kanban__show-more" type="button" onClick={() => setVisibleCount((current) => current + 10)}>
                {t('Show {{count}} more ({{hidden}} not shown)', { count: Math.min(10, hiddenCount), hidden: hiddenCount })}
              </button>
            )}
            {hiddenCount === 0 && notLoaded > 0 && (
              <p className="dashboard-list-note lead-kanban__more-note">{t('{{count}} more in this stage. Use the table view to see them all.', { count: notLoaded })}</p>
            )}
          </>
        ) : (
          <div className="lead-kanban__empty">{t('No leads in this stage')}</div>
        )}
      </div>
    </section>
  );
}

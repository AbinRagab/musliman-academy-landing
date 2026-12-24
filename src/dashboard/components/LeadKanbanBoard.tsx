import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useState } from 'react';
import LeadCard from './LeadCard';
import LeadKanbanColumn, { type LeadKanbanColumnConfig } from './LeadKanbanColumn';
import type { LeadRecord, LeadStatus } from '../services/leadsService';
import type { LeadSignal } from '../services/kpiService';

const LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  no_response: 'No Response',
  follow_up_later: 'Follow-up Later',
  trial_scheduled: 'Trial Scheduled',
  trial_completed: 'Trial Completed',
  enrolled: 'Enrolled',
  lost: 'Lost',
};

/** Pipeline of one Admissions queue: one column per status of that queue (Phase 4, decision D1). */
export default function LeadKanbanBoard({
  statuses,
  leads,
  totals,
  signals,
  canDrag = false,
  onMoveLead,
  onOpenLead,
  onQuickStatus,
}: {
  statuses: LeadStatus[];
  leads: LeadRecord[];
  /** Exact per-stage totals when the board shows only the first cards of each stage. */
  totals?: Partial<Record<LeadStatus, number>>;
  signals?: Map<string, LeadSignal>;
  canDrag?: boolean;
  onMoveLead?: (lead: LeadRecord, status: LeadStatus) => void | Promise<void>;
  onOpenLead: (lead: LeadRecord) => void;
  onQuickStatus: (lead: LeadRecord) => void;
}) {
  const [activeLead, setActiveLead] = useState<LeadRecord | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  function handleDragStart(event: DragStartEvent) {
    setActiveLead((event.active.data.current?.lead as LeadRecord | undefined) || null);
  }

  async function handleDragEnd(event: DragEndEvent) {
    const lead = event.active.data.current?.lead as LeadRecord | undefined;
    const status = event.over?.data.current?.status as LeadStatus | undefined;

    setActiveLead(null);

    if (!lead || !status || lead.status === status || !onMoveLead) {
      return;
    }

    await onMoveLead(lead, status);
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveLead(null)}
    >
      <div className={`lead-kanban${canDrag ? ' is-draggable' : ''}`}>
        {statuses.map((status) => ({ status, label: LABELS[status] } as LeadKanbanColumnConfig)).map((column) => (
          <LeadKanbanColumn
            key={column.status}
            column={column}
            leads={leads.filter((lead) => lead.status === column.status)}
            total={totals?.[column.status]}
            signals={signals}
            canDrag={canDrag}
            onOpenLead={onOpenLead}
            onQuickStatus={onQuickStatus}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={null}>
        {activeLead && (
          <div className="lead-card-drag-overlay">
            <LeadCard lead={activeLead} signal={signals?.get(activeLead.id)} onOpen={() => undefined} onQuickStatus={() => undefined} />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

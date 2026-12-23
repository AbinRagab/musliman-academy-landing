import { CSS } from '@dnd-kit/utilities';
import { useDraggable } from '@dnd-kit/core';
import LeadCard from './LeadCard';
import type { LeadRecord } from '../services/leadsService';
import type { LeadSignal } from '../services/kpiService';

export default function LeadKanbanCard({
  lead,
  signal,
  canDrag,
  onOpen,
  onQuickStatus,
}: {
  lead: LeadRecord;
  signal?: LeadSignal;
  canDrag: boolean;
  onOpen: (lead: LeadRecord) => void;
  onQuickStatus: (lead: LeadRecord) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
    disabled: !canDrag,
  });
  const style = {
    transform: CSS.Translate.toString(transform),
  };
  // Dragging is pointer-only (keyboard users change the stage in the lead details), so the wrapper
  // must not become a second focusable "button" around the card's own button (axe nested-interactive).
  const { role: _role, tabIndex: _tabIndex, 'aria-roledescription': _roleDescription, 'aria-describedby': _describedBy, ...dragAttributes } = attributes;

  return (
    <div
      ref={setNodeRef}
      className={`lead-kanban-card${isDragging ? ' is-dragging' : ''}${canDrag ? ' is-draggable' : ''}`}
      style={style}
      {...dragAttributes}
      {...listeners}
    >
      <LeadCard lead={lead} signal={signal} onOpen={onOpen} onQuickStatus={onQuickStatus} />
    </div>
  );
}

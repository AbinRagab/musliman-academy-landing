import { useEffect, useRef, useState } from 'react';
import { fetchLeadsPage, ServerPagingUnavailable, type LeadRecord, type LeadsPage, type LeadStatus } from '../../services/leadsService';
import type { LeadListFilters, SortKey } from './leadList';
import type { QueueId } from './queues';

export type ServerLeadsState =
  /** previous: the last page of the same queue, kept on screen (marked as updating) while the next one loads. */
  | { status: 'loading'; previous?: LeadsPage }
  | { status: 'error'; message: string }
  | { status: 'unavailable' }
  | { status: 'ready'; page: LeadsPage };

const toFilters = (filters: LeadListFilters): Record<string, string> => ({ ...filters });

/**
 * Server-paged table (Phase 4D-2): one page plus exact counts from academy_leads_page(). Reports
 * "unavailable" when the database does not have the function yet, so the page can fall back to the client list.
 */
export function useServerLeadsPage(queue: QueueId, filters: LeadListFilters, sort: SortKey, page: number, pageSize: number, refreshKey: number, enabled: boolean) {
  const [state, setState] = useState<ServerLeadsState>({ status: 'loading' });
  const request = useRef(0);
  const shownQueue = useRef(queue);
  const key = JSON.stringify({ queue, filters, sort, page, pageSize });

  useEffect(() => {
    if (!enabled) return;
    const id = ++request.current;
    // Another tab's totals are never shown while this tab loads.
    const sameQueue = shownQueue.current === queue;
    shownQueue.current = queue;
    setState((current) => ({ status: 'loading', previous: !sameQueue ? undefined : current.status === 'ready' ? current.page : current.status === 'loading' ? current.previous : undefined }));
    // Searches wait for typing to pause; everything else loads at once.
    const timer = setTimeout(() => {
      fetchLeadsPage({ queue, filters: toFilters(filters), sort, limit: pageSize, offset: (page - 1) * pageSize })
        .then((result) => { if (id === request.current) setState({ status: 'ready', page: result }); })
        .catch((error: unknown) => {
          if (id !== request.current) return;
          if (error instanceof ServerPagingUnavailable) setState({ status: 'unavailable' });
          else setState({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load leads.' });
        });
    }, filters.search ? 250 : 0);
    return () => clearTimeout(timer);
    // key covers queue, filters, sort and paging.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey, enabled]);

  return state;
}

export type ServerPipelineState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; leads: LeadRecord[]; totals: Partial<Record<LeadStatus, number>> };

const PER_COLUMN = 50;

/** Pipeline on the server: the first cards of every stage and each stage's exact total. */
export function useServerPipeline(queue: QueueId, statuses: LeadStatus[], filters: LeadListFilters, refreshKey: number, enabled: boolean) {
  const [state, setState] = useState<ServerPipelineState>({ status: 'loading' });
  const request = useRef(0);
  const key = JSON.stringify({ queue, statuses, filters });

  useEffect(() => {
    if (!enabled) return;
    const id = ++request.current;
    setState({ status: 'loading' });
    const timer = setTimeout(() => {
      Promise.all(statuses.map((status) => fetchLeadsPage({ queue, filters: { ...toFilters(filters), status }, sort: 'created_desc', limit: PER_COLUMN, offset: 0 })))
        .then((pages) => {
          if (id !== request.current) return;
          const totals: Partial<Record<LeadStatus, number>> = {};
          statuses.forEach((status, index) => { totals[status] = pages[index].total; });
          setState({ status: 'ready', leads: pages.flatMap((result) => result.rows), totals });
        })
        .catch((error: unknown) => { if (id === request.current) setState({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load leads.' }); });
    }, filters.search ? 250 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey, enabled]);

  return state;
}

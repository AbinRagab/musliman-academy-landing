import { useCallback, useEffect, useRef, useState } from 'react';
import type { KpiState } from '../components/KpiCard';
import { fetchDashboardKpis } from '../services/kpiService';

/** Loads dashboard_kpis() for a period (default: current Cairo month). Stale responses are ignored. */
export function useDashboardKpis(period?: { from: string; to: string }) {
  const [state, setState] = useState<KpiState>({ status: 'loading' });
  const requestId = useRef(0);
  const from = period?.from;
  const to = period?.to;

  const load = useCallback(() => {
    const current = ++requestId.current;
    setState({ status: 'loading' });
    fetchDashboardKpis(from && to ? { from, to } : undefined)
      .then((data) => {
        if (current === requestId.current) setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (current !== requestId.current) return;
        if (import.meta.env.DEV) console.error('KPI load failed:', error);
        setState({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load KPIs.' });
      });
  }, [from, to]);

  useEffect(() => {
    load();
  }, [load]);

  return { state, reload: load };
}

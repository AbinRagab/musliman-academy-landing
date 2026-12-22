// KPI catalogue, lead contact signals and the Internal/Test classification (Phase 1C).
// Every function throws on failure: callers show an error state, never a silent zero.
import { supabase } from '../../lib/supabaseClient';
import type { DashboardKpis } from '../kpi/definitions';
import { toAcademyError } from './academyOpsService';

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

/** All KPIs the caller's role may see. Omitted dates mean the current Cairo calendar month. */
export async function fetchDashboardKpis(period?: { from: string; to: string }): Promise<DashboardKpis> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('dashboard_kpis', { p_from: period?.from ?? null, p_to: period?.to ?? null });
  if (error) throw toAcademyError(error);
  if (!data || typeof data !== 'object' || !('period' in data)) throw new Error('The KPI service returned an unexpected response.');
  return data as DashboardKpis;
}

export type LeadSignal = { sharedContactCount: number; possibleDuplicateCount: number; trialAwaitingOutcome: boolean };

export const SIGNAL_CHUNK = 500;

/** Contact signals for the given leads, requested in chunks so any number of leads is covered. */
export async function fetchLeadSignals(leadIds: string[]): Promise<Map<string, LeadSignal>> {
  const client = requireSupabase();
  const ids = Array.from(new Set(leadIds.filter(Boolean)));
  const result = new Map<string, LeadSignal>();
  for (let index = 0; index < ids.length; index += SIGNAL_CHUNK) {
    const chunk = ids.slice(index, index + SIGNAL_CHUNK);
    const { data, error } = await client.rpc('lead_contact_signals', { p_lead_ids: chunk });
    if (error) throw toAcademyError(error);
    for (const row of (data || []) as Array<{ lead_id: string; shared_contact_count: number; possible_duplicate_count: number; trial_awaiting_outcome: boolean }>) {
      result.set(row.lead_id, {
        sharedContactCount: Number(row.shared_contact_count) || 0,
        possibleDuplicateCount: Number(row.possible_duplicate_count) || 0,
        trialAwaitingOutcome: Boolean(row.trial_awaiting_outcome),
      });
    }
  }
  return result;
}

/** Administrators only. The database requires a meaningful reason and audits every change. */
export async function setLeadClassification(leadId: string, internal: boolean, reason: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('set_lead_classification', { p_lead_id: leadId, p_internal: internal, p_reason: reason.trim() });
  if (error) throw toAcademyError(error);
}

/** Exact row count for a table, used for "showing N of M" notes and record counts. */
export async function countTableRows(table: string): Promise<number> {
  const client = requireSupabase();
  const { count, error } = await client.from(table).select('id', { count: 'exact', head: true });
  if (error) throw toAcademyError(error);
  if (typeof count !== 'number') throw new Error(`Could not count ${table}.`);
  return count;
}

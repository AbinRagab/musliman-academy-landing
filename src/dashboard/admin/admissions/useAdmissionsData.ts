import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchAssignableProfiles,
  fetchLeads,
  fetchTeacherOptions,
  type LeadRecord,
  type TeacherOption,
} from '../../services/leadsService';
import { fetchLeadSignals, type LeadSignal } from '../../services/kpiService';

export type OwnerOption = { id: string; full_name: string; email: string; role: string; status: string };

export type AdmissionsData = {
  status: 'loading' | 'error' | 'ready';
  error: string | null;
  leads: LeadRecord[];
  owners: OwnerOption[];
  teachers: TeacherOption[];
  signals: Map<string, LeadSignal>;
  /** Duplicate and trial indicators failed; the list itself is complete. */
  signalsError: boolean;
  reload: () => Promise<void>;
  /** Replaces one lead in place (after a save), without reloading the list. */
  patchLead: (lead: LeadRecord) => void;
};

/**
 * The people leads can be assigned to and, when the list is not paged on the server, the leads of both
 * queues with their Phase 1C contact signals. fetchLeads() checks the rows against the exact count, so a
 * partial list is reported as an error (never shown as if complete).
 * includeLeads: false (Phase 4D-2 server paging) loads only owners and teachers; null waits.
 */
export function useAdmissionsData(includeLeads: boolean | null = true): AdmissionsData {
  const [status, setStatus] = useState<AdmissionsData['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [signals, setSignals] = useState<Map<string, LeadSignal>>(new Map());
  const [signalsError, setSignalsError] = useState(false);
  const request = useRef(0);

  const reload = useCallback(async () => {
    if (includeLeads === null) return;
    const id = ++request.current;
    setStatus((current) => (current === 'ready' ? 'ready' : 'loading'));
    try {
      const [leadRows, ownerRows, teacherRows] = await Promise.all([includeLeads ? fetchLeads() : Promise.resolve([] as LeadRecord[]), fetchAssignableProfiles(), fetchTeacherOptions()]);
      if (id !== request.current) return;
      setLeads(leadRows);
      setOwners(ownerRows as OwnerOption[]);
      setTeachers(teacherRows);
      setError(null);
      setStatus('ready');
      setSignalsError(false);
      if (!includeLeads) return;
      fetchLeadSignals(leadRows.map((lead) => lead.id))
        .then((map) => { if (id === request.current) setSignals(map); })
        .catch((signalError) => {
          if (import.meta.env.DEV) console.error('Lead signals load failed:', signalError);
          if (id !== request.current) return;
          setSignals(new Map());
          setSignalsError(true);
        });
    } catch (loadError) {
      if (import.meta.env.DEV) console.error('Admissions load failed:', loadError);
      if (id !== request.current) return;
      setLeads([]);
      setError(loadError instanceof Error ? loadError.message : null);
      setStatus('error');
    }
  }, [includeLeads]);

  useEffect(() => { void reload(); }, [reload]);

  const patchLead = useCallback((lead: LeadRecord) => {
    setLeads((current) => current.map((item) => (item.id === lead.id ? { ...item, ...lead } : item)));
  }, []);

  return { status, error, leads, owners, teachers, signals, signalsError, reload, patchLead };
}

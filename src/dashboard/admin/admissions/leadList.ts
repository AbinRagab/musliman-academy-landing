// Filtering and sorting of an Admissions queue. Pure functions, so the rules are unit-tested and the same
// rules can later run on the server (Phase 4D) without changing what people see.
import type { LeadRecord, LeadStatus } from '../../services/leadsService';
import { leadMatchesAttributionSearch } from '../../services/leadAttribution';
import { CAIRO, followUpState } from './followUp';
import { STATUS_LABELS, type QueueConfig } from './queues';

export type FollowUpFilter = 'all' | 'due' | 'overdue' | 'none';
export type SortKey = 'created_desc' | 'created_asc' | 'follow_up_asc' | 'name_asc' | 'status_asc';

export type LeadListFilters = {
  search: string;
  status: LeadStatus | 'all';
  program: string;
  source: string;
  /** 'all', 'unassigned' or a profile id. */
  owner: string;
  /** 'all', 'unassigned' or a teacher id (student queue only). */
  teacher: string;
  followUp: FollowUpFilter;
  /** Created between these Cairo dates (inclusive), YYYY-MM-DD or empty. */
  from: string;
  to: string;
  /** Phase 4B (D2): confirmed linked duplicates are hidden unless shown. */
  duplicates: 'hide' | 'show';
};

export const EMPTY_FILTERS: LeadListFilters = {
  search: '', status: 'all', program: 'all', source: 'all', owner: 'all', teacher: 'all', followUp: 'all', from: '', to: '', duplicates: 'hide',
};

export const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'created_desc', label: 'Newest first' },
  { value: 'created_asc', label: 'Oldest first' },
  { value: 'follow_up_asc', label: 'Follow-up due' },
  { value: 'name_asc', label: 'Name A-Z' },
  { value: 'status_asc', label: 'Status' },
];

/** Number of filters that differ from the defaults (search included). */
export function activeFilterCount(filters: LeadListFilters) {
  // Showing linked duplicates widens the list, so it is not counted as a filter.
  return (Object.keys(EMPTY_FILTERS) as Array<keyof LeadListFilters>).filter((key) => key !== 'duplicates' && filters[key].trim() !== EMPTY_FILTERS[key]).length;
}

export const digitsOnly = (value: string | null | undefined) => String(value ?? '').replace(/\D/g, '');

const cairoDate = (iso: string) =>
  // machine-format: en-CA gives YYYY-MM-DD for comparisons, never shown to people.
  new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

const normalise = (value: string | null | undefined) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Name, WhatsApp (digits, so "+20 100" finds "0100…"), email, country, program and campaign fields. */
export function matchesSearch(lead: LeadRecord, query: string) {
  const text = normalise(query);
  if (!text) return true;
  if (normalise(lead.full_name).includes(text)) return true;
  if (normalise(lead.email).includes(text) || normalise(lead.country).includes(text) || normalise(lead.programName ?? lead.program_name).includes(text)) return true;
  const digits = digitsOnly(text);
  if (digits.length >= 3 && digits.length === text.replace(/[\s+()-]/g, '').length && digitsOnly(lead.whatsapp).includes(digits.replace(/^0+/, ''))) return true;
  return leadMatchesAttributionSearch(lead, text);
}

export function matchesFilters(lead: LeadRecord, filters: LeadListFilters, queue: QueueConfig, now = new Date()) {
  if ((lead.lead_type ?? 'student') !== queue.leadType) return false;
  if (filters.duplicates === 'hide' && lead.duplicate_of) return false;
  if (filters.status !== 'all' && lead.status !== filters.status) return false;
  if (filters.program !== 'all' && lead.program_id !== filters.program && lead.programName !== filters.program) return false;
  if (filters.source !== 'all' && (lead.source || 'website') !== filters.source) return false;
  if (filters.owner === 'unassigned' ? Boolean(lead.assigned_to) : filters.owner !== 'all' && lead.assigned_to !== filters.owner) return false;
  if (queue.conversion && (filters.teacher === 'unassigned' ? Boolean(lead.assigned_teacher_id) : filters.teacher !== 'all' && lead.assigned_teacher_id !== filters.teacher)) return false;
  if (filters.followUp !== 'all') {
    const state = followUpState(lead, now);
    if (filters.followUp === 'due' && state !== 'today' && state !== 'overdue') return false;
    if (filters.followUp === 'overdue' && state !== 'overdue') return false;
    // "No follow-up set": open leads without a date (closed leads never need one).
    if (filters.followUp === 'none' && (lead.next_follow_up_at || lead.status === 'enrolled' || lead.status === 'lost')) return false;
  }
  if (filters.from || filters.to) {
    const day = cairoDate(lead.created_at);
    if (filters.from && day < filters.from) return false;
    if (filters.to && day > filters.to) return false;
  }
  return matchesSearch(lead, filters.search);
}

export function filterLeads(leads: LeadRecord[], filters: LeadListFilters, queue: QueueConfig, now = new Date()) {
  return leads.filter((lead) => matchesFilters(lead, filters, queue, now));
}

const time = (iso: string | null | undefined, missing: number) => (iso ? new Date(iso).getTime() : missing);

export function sortLeads(leads: LeadRecord[], sort: SortKey, queue: QueueConfig) {
  const order = (status: LeadStatus) => {
    const index = queue.pipeline.indexOf(status);
    return index === -1 ? queue.pipeline.length : index;
  };
  // Ties fall back to newest first, then id, so pages never shuffle.
  const tie = (a: LeadRecord, b: LeadRecord) => time(b.created_at, 0) - time(a.created_at, 0) || a.id.localeCompare(b.id);
  return [...leads].sort((a, b) => {
    switch (sort) {
      case 'created_asc': return time(a.created_at, 0) - time(b.created_at, 0) || a.id.localeCompare(b.id);
      case 'follow_up_asc': return time(a.next_follow_up_at, Number.MAX_SAFE_INTEGER) - time(b.next_follow_up_at, Number.MAX_SAFE_INTEGER) || tie(a, b);
      case 'name_asc': return a.full_name.localeCompare(b.full_name) || tie(a, b);
      case 'status_asc': return order(a.status) - order(b.status) || tie(a, b);
      default: return tie(a, b);
    }
  });
}

export function pageOf<T>(rows: T[], page: number, pageSize: number) {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  return { rows: rows.slice((current - 1) * pageSize, current * pageSize), page: current, pages };
}

/** Status options for the filter, in workflow order (with Enrolled for the student queue). */
export function statusFilterOptions(queue: QueueConfig) {
  return [{ value: 'all' as const, label: 'All statuses' }, ...queue.pipeline.map((status) => ({ value: status, label: STATUS_LABELS[status] }))];
}

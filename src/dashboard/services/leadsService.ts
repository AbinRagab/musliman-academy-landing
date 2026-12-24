import { supabase } from '../../lib/supabaseClient';
import type { AuthRole } from '../auth/AuthProvider';
import { cairoDayRange } from '../kpi/definitions';
import { getAcademyTodayDate } from './dateUtils';
import { leadMatchesAttributionSearch } from './leadAttribution';
import { fetchPrograms as fetchActivePrograms } from '../../shared/services/programsService';
import { fetchActiveTeacherOptions, resolveOperationalTeacherId, resolveTeacherNamesById } from './teachersService';

export type LeadStatus =
  | 'new'
  | 'contacted'
  | 'no_response'
  | 'follow_up_later'
  | 'trial_scheduled'
  | 'trial_completed'
  | 'enrolled'
  | 'lost';

export type LeadPriority = 'low' | 'normal' | 'high' | 'urgent';
export type LeadType = 'student' | 'teacher_training';

export type LeadRecord = {
  id: string;
  full_name: string;
  whatsapp: string | null;
  country: string | null;
  student_age: string | null;
  program_id: string | null;
  program_name: string | null;
  preferred_time: string | null;
  message: string | null;
  source: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  campaign_id: string | null;
  adset_id: string | null;
  ad_id: string | null;
  campaign_name: string | null;
  adset_name: string | null;
  ad_name: string | null;
  landing_page: string | null;
  referrer: string | null;
  fbclid: string | null;
  form_type: string | null;
  lead_type: LeadType | null;
  status: LeadStatus;
  assigned_to: string | null;
  assigned_teacher_id: string | null;
  last_contact_at: string | null;
  next_follow_up_at: string | null;
  notes: string | null;
  lead_priority: LeadPriority | null;
  lost_reason: string | null;
  converted_student_id: string | null;
  email?: string | null;
  timezone?: string | null;
  teaching_language?: string | null;
  /** Set only by an administrator through set_lead_classification (Phase 1C). */
  is_internal?: boolean;
  internal_reason?: string | null;
  internal_marked_at?: string | null;
  /** Phase 4B (migration 20261224100000): the next step, the last recorded attempt, and a confirmed duplicate link. */
  next_action?: string | null;
  last_contact_attempt_at?: string | null;
  duplicate_of?: string | null;
  duplicate_reason?: string | null;
  duplicate_marked_at?: string | null;
  created_at: string;
  updated_at: string;
  programName?: string;
  assignedOwnerName?: string;
  assignedTeacherName?: string;
};

export type LeadActivity = {
  id: string;
  lead_id: string;
  action_type: string;
  description: string | null;
  old_value: string | null;
  new_value: string | null;
  created_by: string | null;
  created_at: string;
  createdByName?: string;
};

export type TeacherOption = {
  id: string;
  profileId?: string | null;
  full_name: string;
  email: string;
  specialization?: string | null;
  languages?: string[] | null;
  availability?: string | null;
  assignedStudents: number;
  activeTrialLoad: number;
};

export type LeadFilters = {
  search?: string;
  status?: LeadStatus | 'all';
  programId?: string | 'all';
  source?: string | 'all';
  assignedOwnerId?: string | 'all';
  assignedTeacherId?: string | 'all';
  followUpToday?: boolean;
};

export type CreateLeadPayload = {
  full_name: string;
  whatsapp?: string;
  country?: string;
  student_age?: string;
  program_id?: string;
  program_name?: string;
  preferred_time?: string;
  message?: string;
  source?: string;
  form_type?: string;
  lead_type?: LeadType;
  email?: string;
  timezone?: string;
  teaching_language?: string;
  assigned_to?: string;
  next_follow_up_at?: string;
};

export type UpdateLeadPayload = Partial<{
  full_name: string;
  whatsapp: string | null;
  email: string | null;
  timezone: string | null;
  country: string | null;
  student_age: string | null;
  program_id: string | null;
  program_name: string | null;
  preferred_time: string | null;
  message: string | null;
  source: string | null;
  form_type: string | null;
  lead_type: LeadType;
  status: LeadStatus;
  assigned_to: string | null;
  assigned_teacher_id: string | null;
  next_follow_up_at: string | null;
  lost_reason: string | null;
  notes: string | null;
}>;

function requireSupabase() {
  if (!supabase) {
    throw new Error('Supabase is not configured for this environment.');
  }

  return supabase;
}

async function getCurrentUserId() {
  const client = requireSupabase();
  const { data } = await client.auth.getSession();
  return data.session?.user.id || null;
}

async function addActivity(leadId: string, actionType: string, description: string, oldValue?: string | null, newValue?: string | null) {
  const client = requireSupabase();
  const currentUserId = await getCurrentUserId();

  await client.from('lead_activity_logs').insert({
    lead_id: leadId,
    action_type: actionType,
    description,
    old_value: oldValue || null,
    new_value: newValue || null,
    created_by: currentUserId,
  });
}

async function hydrateLeads(leads: LeadRecord[]) {
  const client = requireSupabase();
  const programIds = Array.from(new Set(leads.map((lead) => lead.program_id).filter(Boolean))) as string[];
  const ownerProfileIds = Array.from(new Set(leads.map((lead) => lead.assigned_to).filter(Boolean))) as string[];
  const teacherIds = Array.from(new Set(leads.map((lead) => lead.assigned_teacher_id).filter(Boolean))) as string[];

  const [{ data: programs }, { data: profiles }, teacherById] = await Promise.all([
    programIds.length
      ? client.from('programs').select('id, name').in('id', programIds)
      : Promise.resolve({ data: [] }),
    ownerProfileIds.length
      ? client.from('profiles').select('id, full_name').in('id', ownerProfileIds)
      : Promise.resolve({ data: [] }),
    resolveTeacherNamesById(teacherIds),
  ]);

  const programById = new Map((programs || []).map((program) => [program.id, program.name]));
  const profileById = new Map((profiles || []).map((profile) => [profile.id, profile.full_name]));

  return leads.map((lead) => ({
    ...lead,
    programName: lead.program_id
      ? programById.get(lead.program_id) || lead.program_name || 'Program not assigned'
      : lead.program_name || 'Program not assigned',
    assignedOwnerName: lead.assigned_to ? profileById.get(lead.assigned_to) || 'Assigned owner' : 'Unassigned',
    assignedTeacherName: lead.assigned_teacher_id ? teacherById.get(lead.assigned_teacher_id) || 'Assigned teacher' : 'Unassigned',
  }));
}

/** Rows per request. PostgREST caps responses (1000 by default), so the list is read in pages. */
export const LEAD_PAGE_SIZE = 1000;

export async function fetchLeads(filters: LeadFilters = {}) {
  const client = requireSupabase();
  const buildQuery = (withCount: boolean) => {
    let query = client
      .from('leads')
      .select('*', withCount ? { count: 'exact' } : undefined)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true });

    if (filters.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }

    if (filters.programId && filters.programId !== 'all') {
      query = query.eq('program_id', filters.programId);
    }

    if (filters.source && filters.source !== 'all') {
      query = query.eq('source', filters.source);
    }

    if (filters.assignedOwnerId && filters.assignedOwnerId !== 'all') {
      query = query.eq('assigned_to', filters.assignedOwnerId);
    }

    if (filters.assignedTeacherId && filters.assignedTeacherId !== 'all') {
      query = query.eq('assigned_teacher_id', filters.assignedTeacherId);
    }

    if (filters.followUpToday) {
      const { start, end } = cairoDayRange(getAcademyTodayDate());
      query = query.gte('next_follow_up_at', start).lt('next_follow_up_at', end);
    }
    return query;
  };

  // Read every page, then check the rows against the exact count so nothing is dropped silently.
  // If leads arrive while paging, read once more; if it still does not match, report it.
  async function readAll() {
    const first = await buildQuery(true).range(0, LEAD_PAGE_SIZE - 1);
    if (first.error) throw first.error;
    const total = first.count;
    if (typeof total !== 'number') throw new Error('Could not count leads.');
    const rows = [...((first.data || []) as LeadRecord[])];
    // The remaining pages are independent, so they are requested together.
    const offsets: number[] = [];
    for (let offset = rows.length; offset < total; offset += LEAD_PAGE_SIZE) offsets.push(offset);
    const pages = await Promise.all(offsets.map((offset) => buildQuery(false).range(offset, offset + LEAD_PAGE_SIZE - 1)));
    for (const page of pages) {
      if (page.error) throw page.error;
      rows.push(...((page.data || []) as LeadRecord[]));
    }
    const unique = new Map(rows.map((row) => [row.id, row]));
    return { rows: Array.from(unique.values()), total };
  }

  let result = await readAll();
  if (result.rows.length !== result.total) result = await readAll();
  if (result.rows.length !== result.total) {
    throw new Error(`Loaded ${result.rows.length} of ${result.total} leads. Refresh to try again.`);
  }
  const data = result.rows;

  const hydrated = await hydrateLeads((data || []) as LeadRecord[]);
  const search = filters.search?.trim().toLowerCase();

  if (!search) {
    return hydrated;
  }

  return hydrated.filter((lead) => (
    lead.full_name.toLowerCase().includes(search)
    || (lead.whatsapp || '').toLowerCase().includes(search)
    || (lead.country || '').toLowerCase().includes(search)
    || (lead.programName || '').toLowerCase().includes(search)
    || leadMatchesAttributionSearch(lead, search)
  ));
}

export async function fetchLeadById(id: string) {
  const client = requireSupabase();
  const { data, error } = await client.from('leads').select('*').eq('id', id).single();

  if (error) {
    throw error;
  }

  const [lead] = await hydrateLeads([data as LeadRecord]);
  return lead;
}

export async function createLead(payload: CreateLeadPayload) {
  const client = requireSupabase();
  const { data, error } = await client.from('leads').insert({ ...payload, status: 'new' }).select('*').single();

  if (error) {
    throw error;
  }

  await addActivity(data.id, 'created', 'Lead created from dashboard.', null, 'new');
  const [hydrated] = await hydrateLeads([data as LeadRecord]);
  return hydrated;
}

export async function updateLeadStatus(leadId: string, status: LeadStatus, oldStatus?: string) {
  const client = requireSupabase();
  const payload: Partial<LeadRecord> = { status, updated_at: new Date().toISOString() };

  if (status === 'lost') {
    payload.lost_reason = 'Marked lost from CRM action.';
  }

  const { data, error } = await client.from('leads').update(payload).eq('id', leadId).select('*').single();

  if (error) {
    throw error;
  }

  try {
    await addActivity(leadId, status === 'lost' ? 'lost' : 'status_changed', `Lead moved from ${oldStatus || 'unknown'} to ${status}.`, oldStatus, status);
  } catch (activityError) {
    if (import.meta.env.DEV) {
      console.error('Lead status activity log failed:', activityError);
    }
  }

  return data as LeadRecord;
}

export async function updateLead(leadId: string, payload: UpdateLeadPayload) {
  const client = requireSupabase();
  const { data, error } = await client
    .from('leads')
    .update(payload)
    .eq('id', leadId)
    .select('*')
    .single();

  if (error) {
    throw error;
  }

  await addActivity(leadId, 'updated', 'Lead details updated.');
  const [hydrated] = await hydrateLeads([data as LeadRecord]);
  return hydrated;
}

export async function assignLeadOwner(leadId: string, ownerId: string | null) {
  const client = requireSupabase();
  const { data, error } = await client.from('leads').update({ assigned_to: ownerId }).eq('id', leadId).select('*').single();

  if (error) {
    throw error;
  }

  await addActivity(leadId, 'assigned_owner', 'Admissions owner updated.', null, ownerId);
  return data as LeadRecord;
}

export async function assignLeadTeacher(leadId: string, teacherId: string | null) {
  const client = requireSupabase();
  const operationalTeacherId = await resolveOperationalTeacherId(teacherId);
  const { data, error } = await client.from('leads').update({ assigned_teacher_id: operationalTeacherId }).eq('id', leadId).select('*').single();

  if (error) {
    throw error;
  }

  // The lead's preferred teacher only. Delivered trials keep the teacher who
  // taught them; an upcoming trial is reassigned from its session page.
  await addActivity(leadId, 'assigned_teacher', 'Teacher assignment updated.', null, operationalTeacherId);
  return data as LeadRecord;
}

export async function addLeadNote(leadId: string, note: string) {
  const lead = await fetchLeadById(leadId);
  const client = requireSupabase();
  const nextNotes = [lead.notes, note].filter(Boolean).join('\n\n');
  const { data, error } = await client.from('leads').update({ notes: nextNotes }).eq('id', leadId).select('*').single();

  if (error) {
    throw error;
  }

  await addActivity(leadId, 'note_added', note);
  return data as LeadRecord;
}

/**
 * Sets the next follow-up and the next step (Phase 4, owner decision D4). Scheduling is not a contact:
 * it never writes last_contact_at and never changes the status; contacts are recorded separately.
 */
export async function scheduleLeadFollowUp(leadId: string, nextFollowUpAt: string, nextStep: string) {
  const client = requireSupabase();
  const update = (values: Record<string, string>) => client.from('leads').update(values).eq('id', leadId).select('*').single();
  // Phase 4B keeps the next step on the lead; before migration 20261224100000 the column does not exist yet.
  let { data, error } = await update({ next_follow_up_at: nextFollowUpAt, next_action: nextStep.trim() });
  if (error && (error.code === 'PGRST204' || /next_action/.test(error.message || ''))) {
    ({ data, error } = await update({ next_follow_up_at: nextFollowUpAt }));
  }

  if (error) {
    throw error;
  }

  await addActivity(leadId, 'follow_up_added', nextStep.trim(), null, nextFollowUpAt);
  const [hydrated] = await hydrateLeads([data as LeadRecord]);
  return hydrated;
}

export type FollowUpDueRow = Pick<LeadRecord, 'id' | 'full_name' | 'lead_type' | 'status' | 'next_follow_up_at' | 'country'>;

/**
 * Open leads whose follow-up is due today (Cairo) or earlier, oldest first, with the exact total.
 * Row access is the leads policy's, so only Admissions roles receive rows (Today, Phase 4).
 */
export async function fetchFollowUpsDue(limit = 25): Promise<{ rows: FollowUpDueRow[]; total: number }> {
  const client = requireSupabase();
  const { end } = cairoDayRange(getAcademyTodayDate());
  const { data, error, count } = await client
    .from('leads')
    .select('id, full_name, lead_type, status, next_follow_up_at, country', { count: 'exact' })
    .not('status', 'in', '(enrolled,lost)')
    .lt('next_follow_up_at', end)
    .order('next_follow_up_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return { rows: (data || []) as FollowUpDueRow[], total: count ?? (data || []).length };
}

export type ContactChannel = 'whatsapp' | 'phone' | 'email' | 'in_person' | 'other';
export type ContactOutcome = 'reached' | 'no_answer' | 'left_message' | 'wrong_number' | 'other';

export type ContactAttempt = {
  id: string;
  lead_id: string;
  attempted_at: string;
  channel: ContactChannel;
  outcome: ContactOutcome;
  note: string | null;
  next_action: string | null;
  next_follow_up_at: string | null;
  status_before: LeadStatus | null;
  status_after: LeadStatus | null;
  recorded_by: string | null;
  recorded_role: string | null;
  created_at: string;
  recordedByName?: string;
};

export type RecordContactInput = {
  leadId: string;
  attemptedAt: string;
  channel: ContactChannel;
  outcome: ContactOutcome;
  note?: string | null;
  status?: LeadStatus | null;
  nextAction?: string | null;
  nextFollowUpAt?: string | null;
};

/** Records a real contact attempt (Phase 4B). Contact dates are set by the database from attempts only (D4/D5). */
export async function recordLeadContact(input: RecordContactInput) {
  const client = requireSupabase();
  const { data, error } = await client.rpc('record_lead_contact', {
    p_lead_id: input.leadId,
    p_attempted_at: input.attemptedAt,
    p_channel: input.channel,
    p_outcome: input.outcome,
    p_note: input.note || null,
    p_status: input.status || null,
    p_next_action: input.nextAction || null,
    p_next_follow_up_at: input.nextFollowUpAt || null,
  });
  if (error) throw error;
  return data as ContactAttempt;
}

export async function fetchContactAttempts(leadId: string): Promise<ContactAttempt[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('lead_contact_attempts')
    .select('*')
    .eq('lead_id', leadId)
    .order('attempted_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  const rows = (data || []) as ContactAttempt[];
  const ids = Array.from(new Set(rows.map((row) => row.recorded_by).filter(Boolean))) as string[];
  if (!ids.length) return rows;
  const { data: people } = await client.from('profiles').select('id, full_name').in('id', ids);
  const names = new Map((people || []).map((person: { id: string; full_name: string | null }) => [person.id, person.full_name || '']));
  return rows.map((row) => ({ ...row, recordedByName: row.recorded_by ? names.get(row.recorded_by) : undefined }));
}

export type DuplicateCandidate = {
  lead_id: string;
  full_name: string;
  status: LeadStatus;
  created_at: string;
  duplicate_of: string | null;
  same_phone: boolean;
  same_email: boolean;
  same_name: boolean;
  minutes_apart: number;
};

/** Possible duplicates of one lead with the evidence (same type only; rows follow the leads policies). */
export async function fetchDuplicateCandidates(leadId: string): Promise<DuplicateCandidate[]> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('lead_duplicate_candidates', { p_lead_id: leadId });
  if (error) throw error;
  return (data || []) as DuplicateCandidate[];
}

export async function markLeadDuplicate(leadId: string, primaryId: string, reason: string) {
  const client = requireSupabase();
  const { error } = await client.rpc('mark_lead_duplicate', { p_lead_id: leadId, p_primary_id: primaryId, p_reason: reason, p_confirm: true });
  if (error) throw error;
}

export async function unmarkLeadDuplicate(leadId: string, reason: string) {
  const client = requireSupabase();
  const { error } = await client.rpc('unmark_lead_duplicate', { p_lead_id: leadId, p_reason: reason });
  if (error) throw error;
}

export type LeadUniqueCounts = {
  A1_submissions: number;
  A1_linked_duplicates: number;
  A1_unique: number;
  T1_submissions: number;
  T1_linked_duplicates: number;
  T1_unique: number;
  linked_duplicates_open: number;
};

/** Raw submissions (A1/T1, unchanged in dashboard_kpis) and unique leads without confirmed linked duplicates. */
export async function fetchLeadUniqueCounts(): Promise<LeadUniqueCounts> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('lead_unique_counts');
  if (error) throw error;
  return data as LeadUniqueCounts;
}

export type LeadsPageQuery = {
  queue: 'student' | 'training';
  filters: Record<string, string>;
  sort: string;
  limit: number;
  offset: number;
};

export type LeadsPage = {
  total: number;
  rows: LeadRecord[];
  statusCounts: Partial<Record<LeadStatus, number>>;
  hiddenDuplicates: number;
  /** Every lead of the queue the caller can see, before filters. */
  queueTotal: number;
  sources: string[];
};

/** Thrown when the database has no academy_leads_page() yet (before migration 20261224120000). */
export class ServerPagingUnavailable extends Error {}

/**
 * One page of a queue with the exact filtered total, per-status counts and hidden linked duplicates
 * (Phase 4D-2). Rows follow the caller's leads policies (security invoker).
 */
export async function fetchLeadsPage(query: LeadsPageQuery): Promise<LeadsPage> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('academy_leads_page', {
    p_filters: { ...query.filters, queue: query.queue },
    p_sort: query.sort,
    p_limit: query.limit,
    p_offset: query.offset,
  });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new ServerPagingUnavailable(error.message);
    throw error;
  }
  const result = data as { total: number; rows: LeadRecord[]; status_counts: Record<string, number>; hidden_duplicates: number; queue_total: number; sources: string[] };
  return {
    total: result.total,
    rows: await hydrateLeads(result.rows || []),
    statusCounts: result.status_counts || {},
    hiddenDuplicates: result.hidden_duplicates || 0,
    queueTotal: result.queue_total || 0,
    sources: (result.sources || []).slice().sort(),
  };
}

/** Every row matching the filters, fetched page by page (for export). */
export async function fetchAllLeadsPages(query: Omit<LeadsPageQuery, 'limit' | 'offset'>): Promise<LeadRecord[]> {
  const rows: LeadRecord[] = [];
  let total = Infinity;
  while (rows.length < total) {
    const page = await fetchLeadsPage({ ...query, limit: 200, offset: rows.length });
    total = page.total;
    rows.push(...page.rows);
    if (!page.rows.length) break;
  }
  if (rows.length !== total) throw new Error(`Export stopped at ${rows.length} of ${total} leads. Please try again.`);
  return rows;
}

/** Records in either queue with the same phone key (last 9 digits) or email, for the Add Lead warning. */
export async function findContactMatches(phoneKey: string, email: string): Promise<LeadRecord[]> {
  const searches = [phoneKey, email].filter(Boolean);
  const pages = await Promise.all(searches.flatMap((search) => (['student', 'training'] as const).map((queue) =>
    fetchLeadsPage({ queue, filters: { search, duplicates: 'show' }, sort: 'created_desc', limit: 20, offset: 0 }))));
  const seen = new Map<string, LeadRecord>();
  pages.forEach((page) => page.rows.forEach((row) => seen.set(row.id, row)));
  return Array.from(seen.values());
}

export async function fetchLeadActivity(leadId: string) {
  const client = requireSupabase();
  const { data, error } = await client
    .from('lead_activity_logs')
    .select('*')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: false });

  if (error) {
    throw error;
  }

  return (data || []) as LeadActivity[];
}

export async function fetchPrograms() {
  return fetchActivePrograms();
}

export async function fetchAssignableProfiles(roles: AuthRole[] = ['super_admin', 'admin', 'admissions', 'academic_manager']) {
  const client = requireSupabase();
  const { data, error } = await client
    .from('profiles')
    .select('id, full_name, email, role, status')
    .in('role', roles)
    .eq('status', 'active')
    .order('full_name');

  if (error) {
    throw error;
  }

  return data || [];
}

export async function fetchTeacherOptions() {
  return fetchActiveTeacherOptions() as Promise<TeacherOption[]>;
}

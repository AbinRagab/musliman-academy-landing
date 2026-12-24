import { describe, expect, it } from 'vitest';
import type { LeadRecord } from '../../services/leadsService';
import { addDays, cairoInstant, followUpState, fromCairoInput, isMeaningfulNextStep, suggestedFollowUpInput, toCairoInput } from './followUp';
import { activeFilterCount, EMPTY_FILTERS, filterLeads, matchesSearch, pageOf, sortLeads } from './leadList';
import { leadPath, manualStatusChange, QUEUES, queueOfLead } from './queues';

const lead = (patch: Partial<LeadRecord> = {}): LeadRecord => ({
  id: patch.id ?? 'l1', full_name: 'Amal Example', whatsapp: '+20 100 123 4567', country: 'Egypt', student_age: null, program_id: null, program_name: null,
  preferred_time: null, message: null, source: 'website', utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null,
  campaign_id: null, adset_id: null, ad_id: null, campaign_name: null, adset_name: null, ad_name: null, landing_page: null, referrer: null, fbclid: null,
  form_type: 'free_trial', lead_type: 'student', status: 'new', assigned_to: null, assigned_teacher_id: null, last_contact_at: null, next_follow_up_at: null,
  notes: null, lead_priority: null, lost_reason: null, converted_student_id: null, created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z',
  ...patch,
});

describe('queues (owner decision D1)', () => {
  it('puts every lead in exactly one queue by its type', () => {
    expect(queueOfLead(lead())).toBe('student');
    expect(queueOfLead(lead({ lead_type: null }))).toBe('student');
    expect(queueOfLead(lead({ lead_type: 'teacher_training' }))).toBe('training');
    expect(leadPath(lead({ id: 'x', lead_type: 'teacher_training' }))).toBe('/dashboard/admin/leads/training?lead=x');
    expect(leadPath(lead({ id: 'y' }))).toBe('/dashboard/admin/leads?lead=y');
  });

  it('keeps the existing status rules per queue', () => {
    expect(manualStatusChange(lead({ lead_type: 'teacher_training' }), 'trial_scheduled')).toEqual({ ok: false, reason: 'Teacher training leads follow a separate review flow.' });
    expect(manualStatusChange(lead(), 'enrolled').ok).toBe(false);
    expect(manualStatusChange(lead({ converted_student_id: 's1' }), 'enrolled').ok).toBe(true);
    expect(manualStatusChange(lead(), 'contacted').ok).toBe(true);
    expect(manualStatusChange(lead(), 'new').ok).toBe(false);
    expect(QUEUES.training.statuses).toEqual(['new', 'contacted', 'follow_up_later', 'lost']);
    expect(QUEUES.student.pipeline).toContain('enrolled');
  });
});

describe('follow-ups in Cairo time (owner decision D4)', () => {
  it('suggests two days ahead at 10:00 Cairo, on the Cairo calendar', () => {
    // 23:30 UTC on 23 Dec is already 24 Dec in Cairo (UTC+2): two days later is 26 Dec.
    expect(suggestedFollowUpInput(new Date('2026-12-23T23:30:00Z'))).toBe('2026-12-26T10:00');
    expect(suggestedFollowUpInput(new Date('2026-12-23T09:00:00Z'))).toBe('2026-12-25T10:00');
  });

  it('reads and writes datetime inputs as Cairo time, including summer time', () => {
    expect(fromCairoInput('2026-12-25T10:00')).toBe('2026-12-25T08:00:00.000Z');
    expect(fromCairoInput('2026-07-15T10:00')).toBe('2026-07-15T07:00:00.000Z');
    expect(toCairoInput('2026-12-25T08:00:00.000Z')).toBe('2026-12-25T10:00');
    expect(fromCairoInput('')).toBeNull();
    expect(cairoInstant('2026-12-01', '00:00').toISOString()).toBe('2026-11-30T22:00:00.000Z');
    expect(addDays('2026-12-31', 2)).toBe('2027-01-02');
  });

  it('classifies follow-ups like KPI A4 and ignores closed leads', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    expect(followUpState(lead({ next_follow_up_at: '2026-12-22T12:00:00Z' }), now)).toBe('overdue');
    expect(followUpState(lead({ next_follow_up_at: '2026-12-23T20:00:00Z' }), now)).toBe('today');
    expect(followUpState(lead({ next_follow_up_at: '2026-12-23T22:30:00Z' }), now)).toBe('upcoming'); // 00:30 on 24 Dec in Cairo
    expect(followUpState(lead({ next_follow_up_at: '2026-12-01T12:00:00Z', status: 'lost' }), now)).toBe('none');
  });

  it('asks for a meaningful next step', () => {
    expect(isMeaningfulNextStep('Call the mother after 6 pm about the trial time')).toBe(true);
    expect(isMeaningfulNextStep('follow up')).toBe(false);
    expect(isMeaningfulNextStep('  ok ')).toBe(false);
  });
});

describe('queue list filters and sorting', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  const rows = [
    lead({ id: 'a', full_name: 'Amal', created_at: '2026-12-20T08:00:00Z', next_follow_up_at: '2026-12-22T08:00:00Z', status: 'contacted', assigned_to: 'o1' }),
    lead({ id: 'b', full_name: 'Bilal', whatsapp: '00971 50 111 2222', created_at: '2026-12-21T23:30:00Z' }), // 22 Dec in Cairo
    lead({ id: 'c', full_name: 'Carim', lead_type: 'teacher_training', created_at: '2026-12-22T08:00:00Z' }),
    lead({ id: 'd', full_name: 'Dina', status: 'lost', next_follow_up_at: '2026-12-01T08:00:00Z' }),
  ];

  it('shows only the queue\'s lead type', () => {
    expect(filterLeads(rows, EMPTY_FILTERS, QUEUES.student, now).map((r) => r.id)).toEqual(['a', 'b', 'd']);
    expect(filterLeads(rows, EMPTY_FILTERS, QUEUES.training, now).map((r) => r.id)).toEqual(['c']);
  });

  it('filters follow-ups, owners and Cairo creation dates', () => {
    const f = (patch: Partial<typeof EMPTY_FILTERS>) => filterLeads(rows, { ...EMPTY_FILTERS, ...patch }, QUEUES.student, now).map((r) => r.id);
    expect(f({ followUp: 'due' })).toEqual(['a']);
    expect(f({ followUp: 'overdue' })).toEqual(['a']);
    expect(f({ followUp: 'none' })).toEqual(['b']);
    expect(f({ owner: 'unassigned' })).toEqual(['b', 'd']);
    expect(f({ owner: 'o1' })).toEqual(['a']);
    expect(f({ from: '2026-12-22', to: '2026-12-22' })).toEqual(['b']);
    expect(activeFilterCount({ ...EMPTY_FILTERS, search: 'x', owner: 'o1' })).toBe(2);
  });

  it('finds WhatsApp numbers whatever the formatting', () => {
    expect(matchesSearch(rows[1], '050 111')).toBe(true);
    expect(matchesSearch(rows[1], '+971501112222')).toBe(true);
    expect(matchesSearch(rows[0], '01001234567')).toBe(true);
    expect(matchesSearch(rows[0], 'bilal')).toBe(false);
  });

  it('sorts stably and pages without losing rows', () => {
    expect(sortLeads(rows, 'follow_up_asc', QUEUES.student).map((r) => r.id)).toEqual(['d', 'a', 'c', 'b']);
    expect(sortLeads(rows, 'status_asc', QUEUES.student)[0].status).toBe('new');
    const many = Array.from({ length: 53 }, (_, i) => i);
    expect(pageOf(many, 3, 25)).toEqual({ rows: [50, 51, 52], page: 3, pages: 3 });
    expect(pageOf(many, 9, 25).page).toBe(3);
  });
});

describe('linked duplicates in the list (owner decision D2)', () => {
  const primary = lead({ id: 'p', full_name: 'Primary' });
  const duplicate = lead({ id: 'd', full_name: 'Second form', duplicate_of: 'p' });
  it('hides confirmed linked duplicates by default and shows them on request', () => {
    expect(filterLeads([primary, duplicate], EMPTY_FILTERS, QUEUES.student).map((row) => row.id)).toEqual(['p']);
    expect(filterLeads([primary, duplicate], { ...EMPTY_FILTERS, duplicates: 'show' }, QUEUES.student).map((row) => row.id)).toEqual(['p', 'd']);
  });
  it('showing duplicates widens the list, so it is not counted as an applied filter', () => {
    expect(activeFilterCount({ ...EMPTY_FILTERS, duplicates: 'show' })).toBe(0);
  });
});

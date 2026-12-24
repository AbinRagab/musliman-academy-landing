import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();
vi.mock('../../lib/supabaseClient', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args), from: (...args: unknown[]) => from(...args) },
  isSupabaseConfigured: true,
  supabaseConfigMessage: '',
}));

import { ServerPagingUnavailable, fetchAllLeadsPages, fetchLeadsPage } from './leadsService';

// Leads without program, owner or teacher, so no name lookups are needed.
const lead = (index: number) => ({ id: `lead-${index}`, full_name: `Lead ${index}`, status: 'new', program_id: null, assigned_to: null, assigned_teacher_id: null });
const page = (total: number, from: number, count: number) => ({
  data: { total, rows: Array.from({ length: count }, (_, i) => lead(from + i)), status_counts: {}, hidden_duplicates: 0, queue_total: total, sources: [] },
  error: null,
});

describe('Server paging (Phase 4D-2)', () => {
  beforeEach(() => { rpc.mockReset(); from.mockReset(); });

  it('export reads every page with the same filters until the exact total', async () => {
    rpc.mockImplementation((_name: string, args: { p_offset: number }) => Promise.resolve(page(450, args.p_offset, Math.min(200, 450 - args.p_offset))));
    const rows = await fetchAllLeadsPages({ queue: 'student', filters: { status: 'new' }, sort: 'name_asc' });
    expect(rows).toHaveLength(450);
    expect(new Set(rows.map((row) => row.id)).size).toBe(450);
    expect(rpc.mock.calls.map((call) => call[1].p_offset)).toEqual([0, 200, 400]);
    for (const call of rpc.mock.calls) {
      expect(call[0]).toBe('academy_leads_page');
      expect(call[1]).toMatchObject({ p_filters: { status: 'new', queue: 'student' }, p_sort: 'name_asc', p_limit: 200 });
    }
  });

  it('export fails instead of returning a partial list when rows run out before the total', async () => {
    rpc.mockImplementation((_name: string, args: { p_offset: number }) => Promise.resolve(args.p_offset === 0 ? page(450, 0, 200) : page(450, args.p_offset, 0)));
    await expect(fetchAllLeadsPages({ queue: 'student', filters: {}, sort: 'created_desc' })).rejects.toThrow('Export stopped at 200 of 450 leads');
  });

  it('export fails when any page request fails', async () => {
    rpc.mockImplementation((_name: string, args: { p_offset: number }) => Promise.resolve(args.p_offset === 0 ? page(450, 0, 200) : { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }));
    await expect(fetchAllLeadsPages({ queue: 'student', filters: {}, sort: 'created_desc' })).rejects.toMatchObject({ code: '57014' });
  });

  it('reports a missing function separately, so the page can fall back; other errors are thrown', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    await expect(fetchLeadsPage({ queue: 'student', filters: {}, sort: 'created_desc', limit: 25, offset: 0 })).rejects.toBeInstanceOf(ServerPagingUnavailable);
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } });
    const failure = fetchLeadsPage({ queue: 'student', filters: {}, sort: 'created_desc', limit: 25, offset: 0 });
    await expect(failure).rejects.not.toBeInstanceOf(ServerPagingUnavailable);
    await expect(failure).rejects.toMatchObject({ code: '42501' });
  });
});

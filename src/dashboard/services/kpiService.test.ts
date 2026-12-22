import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();
vi.mock('../../lib/supabaseClient', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args), from: (...args: unknown[]) => from(...args) },
  isSupabaseConfigured: true,
  supabaseConfigMessage: '',
}));

import { SIGNAL_CHUNK, countTableRows, fetchDashboardKpis, fetchLeadSignals, setLeadClassification } from './kpiService';
import { LEAD_PAGE_SIZE, fetchLeads } from './leadsService';

describe('KPI service', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('asks for the current Cairo month when no period is given', async () => {
    rpc.mockResolvedValue({ data: { period: { from: '2026-12-01', to: '2026-12-31' } }, error: null });
    await fetchDashboardKpis();
    expect(rpc).toHaveBeenCalledWith('dashboard_kpis', { p_from: null, p_to: null });
    await fetchDashboardKpis({ from: '2026-11-01', to: '2026-11-30' });
    expect(rpc).toHaveBeenLastCalledWith('dashboard_kpis', { p_from: '2026-11-01', p_to: '2026-11-30' });
  });

  it('throws on a failed request instead of returning zeroes', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'Not allowed.' } });
    await expect(fetchDashboardKpis()).rejects.toThrow('Not allowed.');
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(fetchDashboardKpis()).rejects.toThrow('unexpected response');
    rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchDashboardKpis()).rejects.toThrow('Failed to fetch');
  });

  it('requests contact signals in chunks so any number of leads is covered', async () => {
    const ids = Array.from({ length: SIGNAL_CHUNK * 2 + 7 }, (_, index) => `lead-${index}`);
    rpc.mockImplementation((_name: string, args: { p_lead_ids: string[] }) => Promise.resolve({
      data: args.p_lead_ids.map((id) => ({ lead_id: id, shared_contact_count: 1, possible_duplicate_count: id === 'lead-3' ? 1 : 0, trial_awaiting_outcome: false })),
      error: null,
    }));
    const signals = await fetchLeadSignals([...ids, 'lead-1', '']);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc.mock.calls.map(([, args]) => args.p_lead_ids.length)).toEqual([SIGNAL_CHUNK, SIGNAL_CHUNK, 7]);
    expect(signals.size).toBe(ids.length);
    expect(signals.get('lead-3')).toEqual({ sharedContactCount: 1, possibleDuplicateCount: 1, trialAwaitingOutcome: false });
  });

  it('fails the whole signal load if one chunk fails', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
    await expect(fetchLeadSignals(Array.from({ length: SIGNAL_CHUNK + 1 }, (_, index) => `l${index}`))).rejects.toThrow('timeout');
  });

  it('sends the classification with a trimmed reason and surfaces database refusals', async () => {
    rpc.mockResolvedValue({ data: { lead_id: 'l1', is_internal: true }, error: null });
    await setLeadClassification('l1', true, '  Staff booking used to test  ');
    expect(rpc).toHaveBeenCalledWith('set_lead_classification', { p_lead_id: 'l1', p_internal: true, p_reason: 'Staff booking used to test' });
    rpc.mockResolvedValue({ data: null, error: { message: 'Only an active administrator can classify leads.' } });
    await expect(setLeadClassification('l1', true, 'Staff booking used to test')).rejects.toThrow('Only an active administrator');
  });

  it('counts table rows exactly and throws when the count is missing', async () => {
    const select = vi.fn().mockResolvedValue({ count: 1204, error: null });
    from.mockReturnValue({ select });
    await expect(countTableRows('classes')).resolves.toBe(1204);
    expect(select).toHaveBeenCalledWith('id', { count: 'exact', head: true });
    select.mockResolvedValue({ count: null, error: null });
    await expect(countTableRows('classes')).rejects.toThrow('Could not count classes');
  });
});

// Minimal PostgREST query double: records range() calls and serves rows from an array.
function leadsTable(total: number, options: { shrinkAfterFirst?: boolean } = {}) {
  const rows = Array.from({ length: total }, (_, index) => ({ id: `lead-${index}`, full_name: `Lead ${index}`, created_at: '2026-12-01T00:00:00Z', status: 'new' }));
  const ranges: Array<[number, number]> = [];
  let calls = 0;
  const builder = (withCount: boolean) => {
    const query = {
      order: () => query,
      eq: () => query,
      gte: () => query,
      lt: () => query,
      range: (start: number, end: number) => {
        ranges.push([start, end]);
        calls += 1;
        const source = options.shrinkAfterFirst && calls > 1 ? rows.slice(0, total - 5) : rows;
        return Promise.resolve({ data: source.slice(start, end + 1), error: null, count: withCount ? total : null });
      },
    };
    return query;
  };
  return {
    ranges,
    table: (name: string) => {
      if (name === 'leads') return { select: (_columns: string, opts?: { count?: string }) => builder(Boolean(opts?.count)) };
      return { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) };
    },
  };
}

describe('lead list loading', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('reads every page past the 1000-row response cap', async () => {
    const fake = leadsTable(LEAD_PAGE_SIZE * 2 + 300);
    from.mockImplementation(fake.table);
    const leads = await fetchLeads();
    expect(leads).toHaveLength(2300);
    expect(fake.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('loads an empty list without extra requests', async () => {
    const fake = leadsTable(0);
    from.mockImplementation(fake.table);
    await expect(fetchLeads()).resolves.toEqual([]);
    expect(fake.ranges).toHaveLength(1);
  });

  it('refuses to show a partial list when rows disappear while paging', async () => {
    const fake = leadsTable(1500, { shrinkAfterFirst: true });
    from.mockImplementation(fake.table);
    await expect(fetchLeads()).rejects.toThrow(/Loaded \d+ of 1500 leads/);
  });
});

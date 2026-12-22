import { beforeEach, describe, expect, it, vi } from 'vitest';

// Phase 1C removed the estimated teacher cost and net revenue fields from the dashboard. The
// payments.teacher_cost / payments.net_revenue columns still hold historical values, so no payment
// write may send them: an update that sends them (even as 0 or null) would overwrite history.

const writes: Array<{ op: 'insert' | 'update'; body: Record<string, unknown> }> = [];
const from = vi.fn();
vi.mock('../../lib/supabaseClient', () => ({
  supabase: { from: (...args: unknown[]) => from(...args) },
  isSupabaseConfigured: true,
  supabaseConfigMessage: '',
}));

import { saveAdminPayment, updatePaymentStatus } from './adminOperationsService';
import { updateStudentPayment } from './paymentsService';

const HISTORICAL_FIELDS = ['teacher_cost', 'net_revenue', 'teacherCost', 'netRevenue'];

function chain() {
  const single = () => Promise.resolve({ data: { id: 'p1' }, error: null });
  const select = () => ({ single });
  const record = (op: 'insert' | 'update') => (body: Record<string, unknown>) => {
    writes.push({ op, body });
    return op === 'update' ? { eq: () => ({ select }) } : { select };
  };
  return { insert: record('insert'), update: record('update') };
}

describe('payment writes keep historical finance fields', () => {
  beforeEach(() => {
    writes.length = 0;
    from.mockReset();
    from.mockImplementation((table: string) => {
      expect(table).toBe('payments');
      return chain();
    });
  });

  it('the admin payment form never sends teacher cost or net revenue, on insert or update', async () => {
    const row = { studentId: 's1', amount: 100, currency: 'usd', status: 'paid', teacherCost: 40, netRevenue: 60 };
    await saveAdminPayment({ ...row, id: '' });
    await saveAdminPayment({ ...row, id: 'p1' });
    expect(writes.map((write) => write.op)).toEqual(['insert', 'update']);
    for (const { body } of writes) {
      for (const field of HISTORICAL_FIELDS) expect(body).not.toHaveProperty(field);
      expect(body.currency).toBe('USD');
    }
  });

  it('status changes only send the status and its timestamps', async () => {
    await updatePaymentStatus('p1', 'refunded');
    expect(Object.keys(writes[0].body).sort()).toEqual(['refunded_at', 'status', 'updated_at']);
  });

  it('the student record payment editor never sends teacher cost or net revenue', async () => {
    await updateStudentPayment({ id: 'p1', studentId: 's1', amount: 100, teacherCost: 40, netRevenue: 60 } as Parameters<typeof updateStudentPayment>[0]);
    expect(writes).toHaveLength(1);
    for (const field of HISTORICAL_FIELDS) expect(writes[0].body).not.toHaveProperty(field);
  });
});

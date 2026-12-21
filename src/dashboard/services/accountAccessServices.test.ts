import { beforeEach, describe, expect, it, vi } from 'vitest';

// Every client call is recorded; profile/teacher/student writes must go through the RPCs.
const rpc = vi.fn();
const from = vi.fn((..._args: unknown[]) => { throw new Error('direct table write is not allowed here'); });
vi.mock('../../lib/supabaseClient', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args), from: (...args: unknown[]) => from(...args) },
  isSupabaseConfigured: true,
  supabaseConfigMessage: '',
}));

import { updateUserRole, updateUserStatus } from './accountsService';
import { updateTeacherStatus } from './adminOperationsService';
import { deactivateStudent } from './studentsService';

const refused = { message: 'Account not found or not permitted.', code: '42501' };

describe('account access changes (migration 20261221100000)', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockClear();
  });

  it('changes a role through set_account_access with the trimmed reason', async () => {
    rpc.mockResolvedValue({ data: { id: 'p1', role: 'admissions', status: 'active' }, error: null });
    await expect(updateUserRole('p1', 'admissions', '  Moved to the admissions team  ')).resolves.toMatchObject({ role: 'admissions' });
    expect(rpc).toHaveBeenCalledWith('set_account_access', { p_profile_id: 'p1', p_role: 'admissions', p_status: null, p_reason: 'Moved to the admissions team' });
    expect(from).not.toHaveBeenCalled();
  });

  it('changes a status through set_account_access', async () => {
    rpc.mockResolvedValue({ data: { id: 'p1', status: 'inactive' }, error: null });
    await updateUserStatus('p1', 'inactive', 'Family paused lessons');
    expect(rpc).toHaveBeenCalledWith('set_account_access', { p_profile_id: 'p1', p_role: null, p_status: 'inactive', p_reason: 'Family paused lessons' });
  });

  it('raises a refused account change instead of reporting success', async () => {
    rpc.mockResolvedValue({ data: null, error: refused });
    await expect(updateUserStatus('p1', 'inactive', 'Family paused lessons')).rejects.toMatchObject(refused);
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(updateUserRole('p1', 'admin', 'Promotion approved by owner')).rejects.toThrow('The account was not updated.');
  });

  it('deactivates a teacher in one RPC and raises its errors', async () => {
    rpc.mockResolvedValue({ data: { id: 't1', profile_id: 'p1', status: 'inactive' }, error: null });
    await expect(updateTeacherStatus('t1', 'inactive', ' Contract ended in December ')).resolves.toMatchObject({ status: 'inactive' });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('set_teacher_access', { p_teacher_id: 't1', p_active: false, p_reason: 'Contract ended in December' });
    expect(from).not.toHaveBeenCalled();

    rpc.mockResolvedValue({ data: null, error: { message: 'Teacher not found or not permitted.', code: '42501' } });
    await expect(updateTeacherStatus('t1', 'active', 'Contract renewed for 2027')).rejects.toMatchObject({ code: '42501' });
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(updateTeacherStatus('t1', 'active', 'Contract renewed for 2027')).rejects.toThrow('The teacher was not updated.');
  });

  it('deactivates a learner and their account in one RPC and raises its errors', async () => {
    rpc.mockResolvedValue({ data: { id: 's1', profile_id: 'p9' }, error: null });
    await deactivateStudent('s1', 'Family moved abroad');
    expect(rpc).toHaveBeenCalledWith('deactivate_student_account', { p_student_id: 's1', p_reason: 'Family moved abroad' });
    expect(from).not.toHaveBeenCalled();

    rpc.mockResolvedValue({ data: null, error: { message: 'A reason of at least 10 characters is required to change an account role or status.', code: '22023' } });
    await expect(deactivateStudent('s1', 'short')).rejects.toMatchObject({ code: '22023' });
  });
});

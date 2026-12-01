import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const invoke = vi.fn();
vi.mock('../../lib/supabaseClient', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args), functions: { invoke: (...args: unknown[]) => invoke(...args) } },
  isSupabaseConfigured: true,
  supabaseConfigMessage: '',
}));

import { bookTrialSession, enrollLearner, provideStudentAccess, toAcademyError } from './academyOpsService';

describe('academy operations service', () => {
  beforeEach(() => {
    rpc.mockReset();
    invoke.mockReset();
  });

  it('turns coded database errors into a code, a readable message and the hint', () => {
    const error = toAcademyError({ message: 'TRIAL_ALREADY_BOOKED: This lead already has an upcoming trial. Reschedule it instead.', hint: 'trial-1' });
    expect(error.code).toBe('TRIAL_ALREADY_BOOKED');
    expect(error.message).toBe('This lead already has an upcoming trial. Reschedule it instead.');
    expect(error.hint).toBe('trial-1');
    expect(toAcademyError({ message: 'Plain message' }).code).toBeNull();
  });

  it('books through one RPC with the booking key, time zone and duration', async () => {
    rpc.mockResolvedValue({ data: { trial_id: 't', class_id: 'c', created: true }, error: null });
    await bookTrialSession({ leadId: 'l', teacherId: 'tch', programId: null, classDate: '2026-12-02', startTime: '10:00', timezone: 'America/New_York', durationMinutes: 30, meetingLink: '', preparationNotes: 'prep', bookingKey: 'key-123456' });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('book_trial_session', expect.objectContaining({
      p_booking_key: 'key-123456', p_timezone: 'America/New_York', p_duration_minutes: 30, p_meeting_link: null, p_preparation_notes: 'prep',
    }));
  });

  it('sends the guardian email in the enrollment payload (regression: it used to be dropped)', async () => {
    rpc.mockResolvedValue({ data: { student_id: 's', created: true }, error: null });
    await enrollLearner('lead-1', 'trial-1', {
      student_name: 'Sara', learner_type: 'child', timezone: 'America/Toronto', program_id: 'p', level: 'L1', start_date: '2026-12-10', status: 'active',
      guardian: { full_name: 'Huda', email: 'family@example.test' }, schedule: [{ dayOfWeek: 'Monday', startTime: '17:00', durationMinutes: 30 }],
    });
    const payload = rpc.mock.calls[0][1].p_payload;
    expect(payload.guardian.email).toBe('family@example.test');
    expect(payload.schedule).toEqual([{ dayOfWeek: 'Monday', startTime: '17:00', durationMinutes: 30 }]);
  });

  it('creates a missing account once and links it; a retry links instead of creating another', async () => {
    rpc
      .mockResolvedValueOnce({ data: { status: 'needs_account', email: 'adam@example.test', full_name: 'Adam' }, error: null })
      .mockResolvedValueOnce({ data: { status: 'linked', profile_id: 'p1' }, error: null });
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    await expect(provideStudentAccess('student-1', 'TempPass123')).resolves.toMatchObject({ status: 'linked' });
    expect(invoke).toHaveBeenCalledWith('create-user', { body: expect.objectContaining({ role: 'student', email: 'adam@example.test', link_student_id: 'student-1' }) });

    rpc.mockReset();
    invoke.mockReset();
    rpc
      .mockResolvedValueOnce({ data: { status: 'needs_account', email: 'adam@example.test', full_name: 'Adam' }, error: null })
      .mockResolvedValueOnce({ data: { status: 'linked', profile_id: 'p1' }, error: null });
    invoke.mockResolvedValue({ data: null, error: { message: 'An account with this email already exists.' } });
    await expect(provideStudentAccess('student-1', 'TempPass123')).resolves.toMatchObject({ status: 'linked' });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ops from '../../services/academyOpsService';
import ManualDeliveryControl from './ManualDeliveryControl';

vi.mock('../../../lib/supabaseClient', () => ({ supabase: null, isSupabaseConfigured: false, supabaseConfigMessage: '' }));
vi.mock('../../services/academyOpsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/academyOpsService')>()),
  markSessionSharedManually: vi.fn(),
}));

const mocked = vi.mocked(ops);
const lastShared = { recorded_at: '2026-12-01T09:00:00Z', recorded_by: 'Ops Admissions', shared_starts_at: '2026-12-03T15:00:00Z', shared_timezone: 'Europe/London' };

describe('WhatsApp delivery control', () => {
  beforeEach(() => vi.clearAllMocks());

  it('records manual delivery once and reports a retry as already recorded', async () => {
    const onRecorded = vi.fn();
    const notify = vi.fn();
    mocked.markSessionSharedManually.mockResolvedValueOnce({ id: 'd1', created: true, class_version: 1, recorded_at: '', manual_status: 'shared_current' });
    render(<ManualDeliveryControl classId="c1" status="not_shared" lastShared={null} upcoming canRecord onRecorded={onRecorded} notify={notify} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark invitation sent via WhatsApp' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(mocked.markSessionSharedManually).toHaveBeenCalledWith('c1');
    expect(notify).toHaveBeenCalledWith('Recorded: invitation sent via WhatsApp for the current time.', 'success');
  });

  it('after a reschedule, warns that the updated time still has to be shared and keeps the last record visible', () => {
    render(<ManualDeliveryControl classId="c1" status="needs_update" lastShared={lastShared} upcoming canRecord onRecorded={vi.fn()} notify={vi.fn()} />);
    expect(screen.getByText(/updated time not shared yet/i)).toBeInTheDocument();
    expect(screen.getByText(/Send the updated time, then record it/)).toBeInTheDocument();
    expect(screen.getByText(/Last shared .* by Ops Admissions/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark invitation sent via WhatsApp' })).toBeInTheDocument();
  });

  it('offers no action once the current time is shared, or for a past session, or without permission', () => {
    const { rerender } = render(<ManualDeliveryControl classId="c1" status="shared_current" lastShared={lastShared} upcoming canRecord onRecorded={vi.fn()} notify={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<ManualDeliveryControl classId="c1" status="not_shared" lastShared={null} upcoming={false} canRecord onRecorded={vi.fn()} notify={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<ManualDeliveryControl classId="c1" status="not_shared" lastShared={null} upcoming canRecord={false} onRecorded={vi.fn()} notify={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

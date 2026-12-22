import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import KpiCard from './KpiCard';
import type { DashboardKpis } from '../kpi/definitions';

const data: DashboardKpis = {
  period: { from: '2026-12-01', to: '2026-12-31', today: '2026-12-22', timezone: 'Africa/Cairo', cutover: '2026-12-03', generated_at: '2026-12-22T10:00:00Z' },
  admissions: {
    A1_new_student_leads: 0, A2_awaiting_first_contact: 0, A2_oldest_age_days: null, A3_unassigned: 2, A4_follow_ups_due: 0, A4_follow_ups_overdue: 0,
    A5_trials_next_7_days: 0, A5b_trials_awaiting_outcome: 1, A6_trials_held: 0, A7_trial_show_rate: { numerator: 0, denominator: 0 },
    A8_lead_conversion: { numerator: 0, denominator: 0 }, A9_trial_conversion: { numerator: 0, denominator: 0 }, A10_enrolments: 0,
    T1_new_training_applications: 0, T2_training_awaiting_contact: 0, internal_leads_excluded: 0,
  },
  finance: {
    F1_collected: [], F2_outstanding: [{ currency: 'EGP', amount: 500, rows: 2, overdue_amount: 300, overdue_rows: 1 }, { currency: 'USD', amount: 25, rows: 1, overdue_amount: 25, overdue_rows: 1 }],
    F2_outstanding_rows: 3, F2_overdue_rows: 2, F4_payments_due_7_days: 0, F5_statements_awaiting: 0,
    payment_counts: { paid: 0, pending_not_due: 0, overdue: 0, refunded: 0, cancelled: 0, total: 0 }, currencies_without_code: 0,
  },
};

describe('KpiCard', () => {
  it('shows a skeleton while loading, not a zero', () => {
    const { container } = render(<KpiCard id="A2" state={{ status: 'loading' }} />);
    expect(container.querySelector('[data-state="loading"]')).not.toBeNull();
    expect(container.querySelector('.dashboard-stat__skeleton')).not.toBeNull();
    expect(screen.queryByText('0')).toBeNull();
  });

  it('shows an error with a retry, not a zero', () => {
    const onRetry = vi.fn();
    render(<KpiCard id="A2" state={{ status: 'error', message: 'Failed to fetch' }} onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load");
    expect(screen.queryByText('0')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows a real zero with its period', () => {
    render(<KpiCard id="A1" state={{ status: 'ready', data }} periodLabel="This month (Cairo)" />);
    expect(screen.getByText('0')).toBeTruthy();
    expect(screen.getByText('This month (Cairo)')).toBeTruthy();
  });

  it('shows "—" and the reason for a rate with no denominator', () => {
    render(<KpiCard id="A8" state={{ status: 'ready', data }} />);
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByText('No records in this period to calculate a rate')).toBeTruthy();
  });

  it('flags past trials awaiting an outcome on the trials card', () => {
    render(<KpiCard id="A5" state={{ status: 'ready', data }} />);
    expect(screen.getByText('1 past trials awaiting outcome')).toBeTruthy();
  });

  it('lists each currency separately', () => {
    const { container } = render(<KpiCard id="F2" state={{ status: 'ready', data }} />);
    const lines = Array.from(container.querySelectorAll('.dashboard-stat__money span')).map((node) => node.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('500');
    expect(lines[1]).toContain('25');
    expect(screen.getByText('2 overdue')).toBeTruthy();
  });

  it('renders nothing for a group the role does not receive', () => {
    const { container } = render(<KpiCard id="O1" state={{ status: 'ready', data }} />);
    expect(container.innerHTML).toBe('');
  });
});

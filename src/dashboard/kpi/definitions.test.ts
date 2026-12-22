import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ADMISSIONS_STUDENT_KPIS,
  ADMISSIONS_TRAINING_KPIS,
  DASHBOARD_KPIS,
  KPI_DEFINITIONS,
  OPERATIONS_KPIS,
  PAYMENTS_KPIS,
  REPORT_TABS,
  cairoDayRange,
  cairoMidnightUtc,
  cappedListNote,
  currentCairoMonth,
  formatMoney,
  isValidPeriod,
  previousCairoMonth,
  ratePercent,
  readKpi,
  type DashboardKpis,
  type KpiId,
} from './definitions';
import { describeKpi } from './format';
import { isFollowUpDue, isFollowUpOverdue } from './leadIndicators';

const t = (message: string, params?: Record<string, string | number>) =>
  Object.entries(params || {}).reduce((text, [key, value]) => text.split(`{{${key}}}`).join(String(value)), message);

function sample(overrides: Partial<DashboardKpis> = {}): DashboardKpis {
  return {
    period: { from: '2026-12-01', to: '2026-12-31', today: '2026-12-22', timezone: 'Africa/Cairo', cutover: '2026-12-03', generated_at: '2026-12-22T10:00:00Z' },
    admissions: {
      A1_new_student_leads: 13, A2_awaiting_first_contact: 13, A2_oldest_age_days: 40, A3_unassigned: 14, A4_follow_ups_due: 3, A4_follow_ups_overdue: 2,
      A5_trials_next_7_days: 0, A5b_trials_awaiting_outcome: 1, A6_trials_held: 0, A7_trial_show_rate: { numerator: 0, denominator: 0 },
      A8_lead_conversion: { numerator: 1, denominator: 4 }, A9_trial_conversion: { numerator: 0, denominator: 0 }, A10_enrolments: 0,
      T1_new_training_applications: 2, T2_training_awaiting_contact: 13, internal_leads_excluded: 0,
    },
    finance: {
      F1_collected: [{ currency: 'EGP', amount: 1500, rows: 1 }, { currency: 'USD', amount: 150, rows: 2 }],
      F2_outstanding: [{ currency: 'EGP', amount: 500, rows: 2, overdue_amount: 300, overdue_rows: 1 }],
      F2_outstanding_rows: 2, F2_overdue_rows: 1, F4_payments_due_7_days: 2, F5_statements_awaiting: 0,
      payment_counts: { paid: 3, pending_not_due: 1, overdue: 1, refunded: 0, cancelled: 0, total: 5 }, currencies_without_code: 0,
    },
    ...overrides,
  };
}

describe('KPI catalogue', () => {
  it('places the approved cards on each surface', () => {
    expect(DASHBOARD_KPIS).toEqual(['A2', 'A5', 'O1', 'O2', 'O3', 'F2']);
    expect(OPERATIONS_KPIS).toEqual(['A2', 'A3', 'A5', 'O1', 'F4', 'F5']);
    expect(ADMISSIONS_STUDENT_KPIS).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A8']);
    expect(ADMISSIONS_TRAINING_KPIS).toEqual(['T1', 'T2']);
    expect(PAYMENTS_KPIS).toEqual(['PAY_PAID', 'PAY_PENDING', 'PAY_OVERDUE']);
    expect(REPORT_TABS.flatMap((tab) => tab.ids)).toEqual(['A1', 'A6', 'A7', 'A8', 'A9', 'A10', 'T1', 'O5', 'O6', 'S1', 'S2', 'O7', 'O8', 'F1', 'F2']);
  });

  it('has no estimated teacher cost or net revenue KPI', () => {
    const text = JSON.stringify(KPI_DEFINITIONS).toLowerCase();
    expect(text).not.toContain('teacher cost');
    expect(text).not.toContain('net revenue');
    expect(Object.keys(KPI_DEFINITIONS)).not.toContain('F3');
  });

  it('every label, definition and note has an Arabic translation', () => {
    const provider = readFileSync('src/dashboard/i18n/DashboardLanguageProvider.tsx', 'utf8');
    const hasKey = (key: string) => provider.includes(`${JSON.stringify(key)}:`) || provider.includes(`'${key}':`)
      || (/^[A-Za-z]+$/.test(key) && new RegExp(`^\\s+${key}:`, 'm').test(provider));
    const keys = [
      ...Object.values(KPI_DEFINITIONS).flatMap((definition) => [definition.label, definition.definition]),
      'Oldest waiting {{days}} days', '{{count}} overdue', '{{count}} past trials awaiting outcome', '{{trial}} trial · {{regular}} regular',
      'No records in this period to calculate a rate', '{{numerator}} of {{denominator}}', '{{count}} excused', 'Nothing outstanding',
      'No payments in this period', 'None overdue', '{{count}} payments',
      ...REPORT_TABS.map((tab) => tab.tab),
    ];
    expect(keys.filter((key) => !hasKey(key))).toEqual([]);
  });

  it('reads groups the role receives and marks the others unavailable', () => {
    const data = sample();
    expect(readKpi(data, 'A2')).toEqual({ kind: 'count', value: 13, secondary: { key: 'Oldest waiting {{days}} days', params: { days: 40 } } });
    expect(readKpi(data, 'O1')).toEqual({ kind: 'unavailable' });
    expect(readKpi(data, 'PAY_OVERDUE')).toMatchObject({ kind: 'count', value: 1 });
  });

  it('never reports a rate without a denominator as 0%', () => {
    expect(ratePercent(0, 0)).toBeNull();
    expect(ratePercent(1, 3)).toBe(33);
    expect(describeKpi(sample(), 'A7', t, 'en')).toEqual({ value: '—', note: 'No records in this period to calculate a rate' });
    expect(describeKpi(sample(), 'A8', t, 'en')).toEqual({ value: '25%', note: '1 of 4' });
  });

  it('keeps zero distinct from missing data', () => {
    expect(describeKpi(sample(), 'A5', t, 'en')?.value).toBe('0');
    expect(describeKpi(sample(), 'O1', t, 'en')).toBeNull();
  });

  it('shows one line per currency and never a combined total', () => {
    const collected = describeKpi(sample(), 'F1', t, 'en');
    expect(collected?.value).toEqual([formatMoney(1500, 'EGP'), formatMoney(150, 'USD')]);
    expect(collected?.note).toBe('3 payments');
    expect(describeKpi(sample(), 'F2', t, 'en')?.note).toBe('1 overdue');
    const empty = sample({ finance: { ...sample().finance!, F1_collected: [], F2_outstanding: [] } });
    expect(describeKpi(empty, 'F1', t, 'en')).toEqual({ value: '0', note: 'No payments in this period' });
    expect(describeKpi(empty, 'F2', t, 'en')).toEqual({ value: '0', note: 'Nothing outstanding' });
  });

  it('formats unknown or missing currency codes without inventing one', () => {
    expect(formatMoney(10, '(none)')).toBe('10 (none)');
    expect(formatMoney(12.5, 'USD')).toBe('$12.50');
  });

  it('only adds a "showing N of M" note when rows are hidden', () => {
    expect(cappedListNote(50, 132)).toEqual({ shown: 50, total: 132 });
    expect(cappedListNote(12, 12)).toBeNull();
    expect(cappedListNote(12, undefined)).toBeNull();
  });
});

describe('Cairo calendar', () => {
  it('uses the Cairo month, not the browser month, near midnight', () => {
    // 22:30 UTC on 31 March is 00:30 on 1 April in Cairo (UTC+2).
    expect(currentCairoMonth(new Date('2026-03-31T22:30:00Z'))).toEqual({ from: '2026-04-01', to: '2026-04-30' });
    expect(currentCairoMonth(new Date('2026-03-31T21:59:00Z'))).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(currentCairoMonth(new Date('2028-02-10T12:00:00Z'))).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(previousCairoMonth(new Date('2027-01-15T12:00:00Z'))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('finds Cairo midnight in winter (UTC+2) and summer time (UTC+3)', () => {
    expect(cairoMidnightUtc('2026-03-01').toISOString()).toBe('2026-02-28T22:00:00.000Z');
    expect(cairoMidnightUtc('2026-07-01').toISOString()).toBe('2026-06-30T21:00:00.000Z');
    expect(cairoDayRange('2026-12-22')).toEqual({ start: '2026-12-21T22:00:00.000Z', end: '2026-12-22T22:00:00.000Z' });
  });

  it('validates report periods like the database does', () => {
    expect(isValidPeriod('2026-12-01', '2026-12-31')).toBe(true);
    expect(isValidPeriod('2026-12-10', '2026-12-10')).toBe(true);
    expect(isValidPeriod('2026-12-10', '2026-12-09')).toBe(false);
    expect(isValidPeriod('2020-01-01', '2026-01-01')).toBe(false);
    expect(isValidPeriod('', '2026-01-01')).toBe(false);
  });

  it('flags follow-ups by Cairo date, ignoring closed leads', () => {
    const today = '2026-12-22';
    // 23:30 Cairo on 22 Dec is 21:30 UTC: still today, due but not overdue.
    expect(isFollowUpDue({ next_follow_up_at: '2026-12-22T21:30:00Z', status: 'contacted' }, today)).toBe(true);
    expect(isFollowUpOverdue({ next_follow_up_at: '2026-12-22T21:30:00Z', status: 'contacted' }, today)).toBe(false);
    // 00:30 Cairo on 23 Dec is 22:30 UTC on 22 Dec: tomorrow in Cairo.
    expect(isFollowUpDue({ next_follow_up_at: '2026-12-22T22:30:00Z', status: 'contacted' }, today)).toBe(false);
    expect(isFollowUpOverdue({ next_follow_up_at: '2026-12-20T10:00:00Z', status: 'no_response' }, today)).toBe(true);
    expect(isFollowUpDue({ next_follow_up_at: '2026-12-20T10:00:00Z', status: 'lost' }, today)).toBe(false);
    expect(isFollowUpDue({ next_follow_up_at: null, status: 'new' }, today)).toBe(false);
  });

  it('defines every KPI id it reads', () => {
    for (const id of Object.keys(KPI_DEFINITIONS) as KpiId[]) {
      expect(['count', 'rate', 'money', 'unavailable']).toContain(readKpi(sample(), id).kind);
    }
  });
});

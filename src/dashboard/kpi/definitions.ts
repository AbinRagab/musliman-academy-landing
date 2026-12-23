// One catalogue of dashboard KPIs (Phase 1C). Every card on Dashboard, Operations, Admissions and
// Reports reads its number from dashboard_kpis() and its wording from here, so the same name always
// means the same filter, statuses, date boundary and denominator.
//
// Shared rules (enforced in SQL, migration 20261222100000):
// - Academy calendar is Africa/Cairo. A period [from, to] covers from 00:00 Cairo on `from` to 00:00
//   Cairo on the day after `to`.
// - Student admissions exclude teacher-training leads (tracked separately as T1/T2) and leads an
//   administrator classified as Internal/Test, together with the trials and enrolments that came from them.
// - Counts are exact. Rates carry their numerator and denominator; with no denominator they show "—".
// - Money is reported per currency and never added across currencies. No estimated costs or net revenue.

export type KpiRate = { numerator: number; denominator: number };
export type KpiMoneyLine = { currency: string; amount: number; rows: number; overdue_amount?: number; overdue_rows?: number };

export type DashboardKpis = {
  period: { from: string; to: string; today: string; timezone: string; cutover: string; generated_at: string };
  admissions?: {
    A1_new_student_leads: number;
    A2_awaiting_first_contact: number;
    A2_oldest_age_days: number | null;
    A3_unassigned: number;
    A4_follow_ups_due: number;
    A4_follow_ups_overdue: number;
    A5_trials_next_7_days: number;
    A5b_trials_awaiting_outcome: number;
    A6_trials_held: number;
    A7_trial_show_rate: KpiRate;
    A8_lead_conversion: KpiRate;
    A9_trial_conversion: KpiRate;
    A10_enrolments: number;
    T1_new_training_applications: number;
    T2_training_awaiting_contact: number;
    internal_leads_excluded: number;
    list_totals?: { new_leads: number; upcoming_trials: number };
  };
  operations?: {
    O1_sessions_today: number;
    O2_sessions_without_outcome: number;
    O3_reports_overdue: number;
    O4_attendance_issues_today: number;
    O5_sessions_completed: { total: number; trial: number; regular: number };
    O6_report_completion: KpiRate;
    O7_attendance: KpiRate & { present: number; late: number; absent: number; excused: number; cancelled: number };
    O8_open_teacher_warnings: number;
    list_totals?: { outcomes_missing: number; reports_overdue: number; links_missing: number };
  };
  students?: { S1_active_students: number; S2_active_without_teacher: number };
  finance?: {
    F1_collected: KpiMoneyLine[];
    F2_outstanding: KpiMoneyLine[];
    F2_outstanding_rows: number;
    F2_overdue_rows: number;
    F4_payments_due_7_days: number;
    F5_statements_awaiting: number;
    payment_counts: { paid: number; pending_not_due: number; overdue: number; refunded: number; cancelled: number; total: number };
    currencies_without_code: number;
    list_totals?: { payments_due: number; statements_awaiting: number };
  };
};

export type KpiGroup = 'admissions' | 'training' | 'operations' | 'students' | 'finance';
export type KpiKind = 'count' | 'rate' | 'money';

export type KpiDefinition = {
  id: string;
  group: KpiGroup;
  kind: KpiKind;
  label: string;
  /** What is counted, in one sentence; shown under the value and in Reports. */
  definition: string;
  /** "live" = state right now (period ignored); "period" = within the selected Cairo period. */
  scope: 'live' | 'period';
  icon: string;
  /** Where the card links to, so every card is actionable. */
  href?: string;
};

export const KPI_DEFINITIONS = {
  A1: { id: 'A1', group: 'admissions', kind: 'count', scope: 'period', icon: 'phone', href: '/dashboard/admin/leads',
    label: 'New student leads', definition: 'Student enquiries received in the period. Excludes teacher training and Internal/Test leads.' },
  A2: { id: 'A2', group: 'admissions', kind: 'count', scope: 'live', icon: 'phone', href: '/dashboard/admin/leads',
    label: 'Awaiting first contact', definition: 'Student leads still in status New.' },
  A3: { id: 'A3', group: 'admissions', kind: 'count', scope: 'live', icon: 'users', href: '/dashboard/admin/leads',
    label: 'Unassigned leads', definition: 'New or contacted student leads with no owner.' },
  A4: { id: 'A4', group: 'admissions', kind: 'count', scope: 'live', icon: 'clock', href: '/dashboard/admin/leads',
    label: 'Follow-ups due', definition: 'Open student leads with a follow-up dated today or earlier (Cairo).' },
  A5: { id: 'A5', group: 'admissions', kind: 'count', scope: 'live', icon: 'gift', href: '/dashboard/admin/operations',
    label: 'Trials next 7 days', definition: 'Scheduled trial sessions starting within the next 7 days.' },
  A5b: { id: 'A5b', group: 'admissions', kind: 'count', scope: 'live', icon: 'bell', href: '/dashboard/admin/operations',
    label: 'Trials awaiting outcome', definition: 'Trial sessions that ended over an hour ago with no outcome recorded.' },
  A6: { id: 'A6', group: 'admissions', kind: 'count', scope: 'period', icon: 'gift',
    label: 'Trials held', definition: 'Student trials completed in the period (by session start, Cairo).' },
  A7: { id: 'A7', group: 'admissions', kind: 'rate', scope: 'period', icon: 'chart',
    label: 'Trial show rate', definition: 'Trials held ÷ (trials held + no-shows) in the period.' },
  A8: { id: 'A8', group: 'admissions', kind: 'rate', scope: 'period', icon: 'chart', href: '/dashboard/admin/leads',
    label: 'Lead conversion', definition: 'Student leads created in the period that became students ÷ all student leads created in the period (lost included).' },
  A9: { id: 'A9', group: 'admissions', kind: 'rate', scope: 'period', icon: 'chart',
    label: 'Trial to enrolment', definition: 'Trials marked converted ÷ trials held in the period.' },
  A10: { id: 'A10', group: 'admissions', kind: 'count', scope: 'period', icon: 'student',
    label: 'Enrolments', definition: 'Students with an enrolment date in the period. Records without an enrolment date are not counted.' },
  T1: { id: 'T1', group: 'training', kind: 'count', scope: 'period', icon: 'teacher', href: '/dashboard/admin/leads',
    label: 'New training applications', definition: 'Teacher-training applications received in the period.' },
  T2: { id: 'T2', group: 'training', kind: 'count', scope: 'live', icon: 'teacher', href: '/dashboard/admin/leads',
    label: 'Training awaiting contact', definition: 'Teacher-training applications still in status New.' },
  O1: { id: 'O1', group: 'operations', kind: 'count', scope: 'live', icon: 'calendar', href: '/dashboard/admin/classes',
    label: 'Sessions today', definition: 'Sessions starting today (Cairo date), cancelled excluded.' },
  O2: { id: 'O2', group: 'operations', kind: 'count', scope: 'live', icon: 'bell', href: '/dashboard/admin/operations',
    label: 'Sessions without outcome', definition: 'Sessions that ended over an hour ago and are still scheduled or live.' },
  O3: { id: 'O3', group: 'operations', kind: 'count', scope: 'live', icon: 'report', href: '/dashboard/admin/operations',
    label: 'Reports overdue', definition: 'Completed regular sessions older than 24 hours with no teacher report.' },
  O4: { id: 'O4', group: 'operations', kind: 'count', scope: 'live', icon: 'clipboard', href: '/dashboard/admin/attendance',
    label: 'Attendance issues today', definition: 'Absent or late attendance for sessions held today (Cairo).' },
  O5: { id: 'O5', group: 'operations', kind: 'count', scope: 'period', icon: 'calendar',
    label: 'Sessions completed', definition: 'Sessions completed in the period (trial and regular).' },
  O6: { id: 'O6', group: 'operations', kind: 'rate', scope: 'period', icon: 'report',
    label: 'Report completion', definition: 'Completed regular sessions with a teacher report ÷ all completed regular sessions in the period.' },
  O7: { id: 'O7', group: 'operations', kind: 'rate', scope: 'period', icon: 'clipboard',
    label: 'Attendance rate', definition: '(Present + late) ÷ (present + late + absent) in the period. Excused is shown separately.' },
  O8: { id: 'O8', group: 'operations', kind: 'count', scope: 'live', icon: 'bell',
    label: 'Open teacher warnings', definition: 'Teacher warnings not yet resolved.' },
  S1: { id: 'S1', group: 'students', kind: 'count', scope: 'live', icon: 'users', href: '/dashboard/admin/students',
    label: 'Active students', definition: 'Student records with status Active.' },
  S2: { id: 'S2', group: 'students', kind: 'count', scope: 'live', icon: 'teacher', href: '/dashboard/admin/students',
    label: 'Active students without a teacher', definition: 'Active students with no assigned teacher.' },
  F1: { id: 'F1', group: 'finance', kind: 'money', scope: 'period', icon: 'award', href: '/dashboard/admin/payments',
    label: 'Collected', definition: 'Paid payments with a payment date in the period, per currency.' },
  F2: { id: 'F2', group: 'finance', kind: 'money', scope: 'live', icon: 'award', href: '/dashboard/admin/payments',
    label: 'Outstanding payments', definition: 'Pending or overdue payments, per currency. Overdue = due before today (Cairo).' },
  F4: { id: 'F4', group: 'finance', kind: 'count', scope: 'live', icon: 'clock', href: '/dashboard/admin/payments',
    label: 'Payments due in 7 days', definition: 'Pending or overdue payments due within 7 days or with no due date.' },
  F5: { id: 'F5', group: 'finance', kind: 'count', scope: 'live', icon: 'report', href: '/dashboard/admin/payroll',
    label: 'Teacher statements awaiting', definition: 'Teacher pay statements in review or approved and not yet paid.' },
  PAY_PAID: { id: 'PAY_PAID', group: 'finance', kind: 'count', scope: 'live', icon: 'award',
    label: 'Paid', definition: 'All payments with status Paid.' },
  PAY_PENDING: { id: 'PAY_PENDING', group: 'finance', kind: 'count', scope: 'live', icon: 'clock',
    label: 'Pending', definition: 'Pending or overdue payments not yet past their due date (or with no due date).' },
  PAY_OVERDUE: { id: 'PAY_OVERDUE', group: 'finance', kind: 'count', scope: 'live', icon: 'bell',
    label: 'Overdue', definition: 'Pending or overdue payments whose due date is before today (Cairo).' },
} as const satisfies Record<string, KpiDefinition>;

export type KpiId = keyof typeof KPI_DEFINITIONS;

/** Dashboard shows six action cards; detail lives in each section. */
/**
 * Figures on the Today workspace (Phase 3). A2, A3, O2, O3, F4 and F5 are not cards any more: each is the
 * exact count of a task list on the same page. Cards for groups a role cannot see render nothing.
 */
export const TODAY_KPIS: KpiId[] = ['O1', 'A5', 'F2'];
export const ADMISSIONS_STUDENT_KPIS: KpiId[] = ['A1', 'A2', 'A3', 'A4', 'A5', 'A8'];
export const ADMISSIONS_TRAINING_KPIS: KpiId[] = ['T1', 'T2'];
export const PAYMENTS_KPIS: KpiId[] = ['PAY_PAID', 'PAY_PENDING', 'PAY_OVERDUE'];
export const REPORT_TABS: Array<{ tab: 'Admissions' | 'Academic' | 'Attendance' | 'Teachers' | 'Finance'; ids: KpiId[] }> = [
  { tab: 'Admissions', ids: ['A1', 'A6', 'A7', 'A8', 'A9', 'A10', 'T1'] },
  { tab: 'Academic', ids: ['O5', 'O6', 'S1', 'S2'] },
  { tab: 'Attendance', ids: ['O7'] },
  { tab: 'Teachers', ids: ['O8'] },
  { tab: 'Finance', ids: ['F1', 'F2'] },
];
export const REPORT_KPIS: KpiId[] = ['A1', 'A6', 'A7', 'A8', 'A9', 'A10', 'T1', 'O5', 'O6', 'O7', 'O8', 'S1', 'S2', 'F1', 'F2'];

export type KpiValue =
  | { kind: 'count'; value: number; secondary?: { key: string; params?: Record<string, string | number> } }
  | { kind: 'rate'; numerator: number; denominator: number }
  | { kind: 'money'; lines: KpiMoneyLine[] }
  | { kind: 'unavailable' };

/** Reads one KPI from the payload. `unavailable` means the caller's role does not receive that group. */
export function readKpi(kpis: DashboardKpis, id: KpiId): KpiValue {
  const a = kpis.admissions;
  const o = kpis.operations;
  const s = kpis.students;
  const f = kpis.finance;
  const count = (value: number | undefined, secondary?: { key: string; params?: Record<string, string | number> }): KpiValue =>
    typeof value === 'number' ? { kind: 'count', value, secondary } : { kind: 'unavailable' };
  const rate = (value: KpiRate | undefined): KpiValue =>
    value ? { kind: 'rate', numerator: value.numerator, denominator: value.denominator } : { kind: 'unavailable' };

  switch (id) {
    case 'A1': return count(a?.A1_new_student_leads);
    case 'A2': return count(a?.A2_awaiting_first_contact,
      a && a.A2_awaiting_first_contact > 0 && a.A2_oldest_age_days !== null ? { key: 'Oldest waiting {{days}} days', params: { days: a.A2_oldest_age_days } } : undefined);
    case 'A3': return count(a?.A3_unassigned);
    case 'A4': return count(a?.A4_follow_ups_due,
      a && a.A4_follow_ups_overdue > 0 ? { key: '{{count}} overdue', params: { count: a.A4_follow_ups_overdue } } : undefined);
    case 'A5': return count(a?.A5_trials_next_7_days,
      a && a.A5b_trials_awaiting_outcome > 0 ? { key: '{{count}} past trials awaiting outcome', params: { count: a.A5b_trials_awaiting_outcome } } : undefined);
    case 'A5b': return count(a?.A5b_trials_awaiting_outcome);
    case 'A6': return count(a?.A6_trials_held);
    case 'A7': return rate(a?.A7_trial_show_rate);
    case 'A8': return rate(a?.A8_lead_conversion);
    case 'A9': return rate(a?.A9_trial_conversion);
    case 'A10': return count(a?.A10_enrolments);
    case 'T1': return count(a?.T1_new_training_applications);
    case 'T2': return count(a?.T2_training_awaiting_contact);
    case 'O1': return count(o?.O1_sessions_today);
    case 'O2': return count(o?.O2_sessions_without_outcome);
    case 'O3': return count(o?.O3_reports_overdue);
    case 'O4': return count(o?.O4_attendance_issues_today);
    case 'O5': return count(o?.O5_sessions_completed.total,
      o ? { key: '{{trial}} trial · {{regular}} regular', params: { trial: o.O5_sessions_completed.trial, regular: o.O5_sessions_completed.regular } } : undefined);
    case 'O6': return rate(o?.O6_report_completion);
    case 'O7': return o ? { kind: 'rate', numerator: o.O7_attendance.numerator, denominator: o.O7_attendance.denominator } : { kind: 'unavailable' };
    case 'O8': return count(o?.O8_open_teacher_warnings);
    case 'S1': return count(s?.S1_active_students);
    case 'S2': return count(s?.S2_active_without_teacher);
    case 'F1': return f ? { kind: 'money', lines: f.F1_collected } : { kind: 'unavailable' };
    case 'F2': return f ? { kind: 'money', lines: f.F2_outstanding } : { kind: 'unavailable' };
    case 'F4': return count(f?.F4_payments_due_7_days);
    case 'F5': return count(f?.F5_statements_awaiting);
    case 'PAY_PAID': return count(f?.payment_counts.paid);
    case 'PAY_PENDING': return count(f?.payment_counts.pending_not_due);
    case 'PAY_OVERDUE': return count(f?.payment_counts.overdue);
    default: return { kind: 'unavailable' };
  }
}

/** Whole-number percentage, or null when there is no denominator (shown as "—", never as 0%). */
export function ratePercent(numerator: number, denominator: number): number | null {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 100);
}

export function formatMoney(amount: number, currency: string, locale = 'en'): string {
  const value = Number(amount) || 0;
  if (/^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
    } catch {
      // Unknown ISO code: fall through to a plain number with the code.
    }
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)} ${currency}`;
}

/** "Showing 50 of 132" note for capped lists. Returns null when nothing is hidden. */
export function cappedListNote(shown: number, total: number | undefined | null): { shown: number; total: number } | null {
  if (typeof total !== 'number' || total <= shown) return null;
  return { shown, total };
}

// ---- Cairo calendar helpers for the Reports period picker ----

const CAIRO = 'Africa/Cairo';

function cairoParts(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

const iso = (year: number, month: number, day: number) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** The current calendar month in Cairo, as inclusive ISO dates. */
export function currentCairoMonth(now = new Date()): { from: string; to: string } {
  const { year, month } = cairoParts(now);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: iso(year, month, 1), to: iso(year, month, lastDay) };
}

export function previousCairoMonth(now = new Date()): { from: string; to: string } {
  const { year, month } = cairoParts(now);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  return { from: iso(prevYear, prevMonth, 1), to: iso(prevYear, prevMonth, lastDay) };
}

export function isValidPeriod(from: string, to: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return false;
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start && (end - start) / 86400000 <= 1100;
}

function cairoOffsetMs(instant: number): number {
  // machine-format: en-US parts feed time-zone arithmetic, never shown to people.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CAIRO, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(instant / 1000) * 1000;
}

/** UTC instant of 00:00 Cairo on an ISO date (handles summer time). */
export function cairoMidnightUtc(isoDate: string): Date {
  const [year, month, day] = isoDate.split('-').map(Number);
  const wall = Date.UTC(year, month - 1, day);
  const firstGuess = wall - cairoOffsetMs(wall);
  return new Date(wall - cairoOffsetMs(firstGuess));
}

/** [start, end) of a Cairo calendar day as UTC ISO strings, for timestamp filters. */
export function cairoDayRange(isoDate: string): { start: string; end: string } {
  const [year, month, day] = isoDate.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return { start: cairoMidnightUtc(isoDate).toISOString(), end: cairoMidnightUtc(next.toISOString().slice(0, 10)).toISOString() };
}

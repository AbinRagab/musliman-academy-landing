import { followUpState } from '../admissions/followUp';
import type { AuthRole } from '../../auth/AuthProvider';
import { canAccessAdminArea, type AdminArea } from '../../auth/accessControl';

/**
 * Phase 3: the task model behind the Today workspace.
 *
 * Input: the role-filtered lists from academy_ops_overview() (the database decides which lists a role
 * receives) and the exact list totals from dashboard_kpis(). Output: one task per person, session or
 * teacher, so the same lead, session or issue is never shown twice. Related issues are grouped on one
 * task and every action they need is kept.
 *
 * Pure: no React, no network. Display strings are translation keys.
 */

type Row = Record<string, any>;

export type GroupId = 'admissions' | 'sessions' | 'students' | 'finance' | 'communications';
/** Owner decision 2: default group order. */
export const GROUP_ORDER: GroupId[] = ['admissions', 'sessions', 'students', 'finance', 'communications'];
export const GROUP_LABELS: Record<GroupId, string> = {
  admissions: 'Admissions',
  sessions: 'Sessions',
  students: 'Students',
  finance: 'Finance',
  communications: 'Communications',
};

/** overdue: past its time. urgent: a problem with something starting within 24 hours. due: within 7 days. open: no deadline. */
export type Urgency = 'overdue' | 'urgent' | 'due' | 'open';
const RANK: Record<Urgency, number> = { overdue: 0, urgent: 1, due: 2, open: 3 };

export type IssueAction =
  | { kind: 'link'; label: string; href: string }
  | { kind: 'retry-email'; label: string; eventId: string };

export type IssueDetail =
  | { kind: 'text'; text: string; translate?: boolean; params?: Record<string, string | number>; translateParams?: boolean }
  | { kind: 'list'; prefix: string; items: string[] }
  | { kind: 'time'; startsAt: string; timezone?: string | null; prefix?: string }
  | { kind: 'date'; value: string; prefix?: string }
  | { kind: 'money'; amount: number; currency: string }
  | { kind: 'hours'; minutes: number }
  | { kind: 'country'; value: string };

export type Issue = {
  /** Same kind of issue on the same task is shown once (e.g. a missing link reported by two lists). */
  type: string;
  label: string;
  params?: Record<string, string | number>;
  urgency: Urgency;
  group: GroupId;
  /** Time that makes it urgent (session start, due date); used for ordering. */
  at?: string | null;
  details: IssueDetail[];
  actions: IssueAction[];
};

export type TaskEntity = 'lead' | 'session' | 'student' | 'teacher' | 'notice';

export type Task = {
  id: string;
  entity: TaskEntity;
  title: string;
  /** The record the title opens. */
  href: string | null;
  group: GroupId;
  urgency: Urgency;
  at: string | null;
  /** Details shared by the task's issues (session time, teacher), shown once next to the title. */
  context: IssueDetail[];
  issues: Issue[];
};

/** A source list that reached its row limit: the page says how many exist and where to see them all. */
export type ListNote = { key: keyof ListTotals; group: GroupId; label: string; shown: number; total: number | null; href: string };

export type ListTotals = Partial<Record<'new_leads' | 'follow_ups_due' | 'upcoming_trials' | 'outcomes_missing' | 'reports_overdue' | 'links_missing' | 'payments_due' | 'statements_awaiting' | 'enrollment_incomplete', number>>;

export type TodayModel = {
  /** Urgent and overdue tasks from every group, first (owner decision 2). */
  priority: Task[];
  /** Remaining tasks per group, in GROUP_ORDER. Groups the role does not receive are absent. */
  groups: { id: GroupId; tasks: Task[] }[];
  /** Groups the role receives that have nothing waiting (collapsed to one line). */
  clearGroups: GroupId[];
  /** Upcoming trials with nothing to fix (a schedule, not tasks). */
  upcomingTrials: Row[];
  notes: ListNote[];
  /** Session ids that have at least one open task (Today's sessions marks them instead of repeating issues). */
  sessionsWithTasks: Set<string>;
  total: number;
};

const A = '/dashboard/admin';
const HOUR = 3_600_000;

const leadHref = (id: string) => `${A}/leads?lead=${id}`;
const trainingLeadHref = (id: string) => `${A}/leads/training?lead=${id}`;
const sessionHref = (id: string) => `${A}/sessions/${id}`;
const studentHref = (id: string) => `${A}/students/${id}`;
const studentPaymentsHref = (id: string) => `${A}/students/${id}/payments`;
const teacherHref = (id: string) => `${A}/teachers/${id}`;
const payrollHref = (month: string, teacherId: string) => `${A}/payroll?month=${month}&teacher=${teacherId}`;

/** The admin area a dashboard link belongs to, so links are shown only to roles that may open them. */
export function linkArea(href: string): AdminArea | null {
  const path = href.split('?')[0];
  if (/^\/dashboard\/admin\/students\/[^/]+\/payments$/.test(path)) return 'studentPayments';
  if (path.startsWith(`${A}/students/`)) return 'students';
  if (path.startsWith(`${A}/teachers/`)) return 'teachers';
  if (path.startsWith(`${A}/sessions/`)) return 'sessions';
  if (path === `${A}/leads/training`) return 'leads';
  const base: Record<string, AdminArea> = {
    [`${A}/leads`]: 'leads', [`${A}/payroll`]: 'payroll', [`${A}/payments`]: 'payments', [`${A}/students`]: 'students',
    [`${A}/classes`]: 'classes', [`${A}/free-trials`]: 'freeTrials', [`${A}/attendance`]: 'attendance',
  };
  return base[path] ?? null;
}

export function canOpen(role: AuthRole | null | undefined, href: string | null): boolean {
  if (!href) return false;
  const area = linkArea(href);
  return area ? canAccessAdminArea(role, area) : false;
}

const minutesUntil = (iso: string | null | undefined, now: number) => (iso ? (new Date(iso).getTime() - now) / 60_000 : Number.POSITIVE_INFINITY);
const startsSoon = (iso: string | null | undefined, now: number) => minutesUntil(iso, now) <= 24 * 60;
const pretty = (value: unknown) => String(value ?? '').replace(/_/g, ' ');

type Candidate = { keys: string[]; entity: TaskEntity; title: string; href: string; issue: Issue };

function sessionCandidate(row: Row, issue: Issue, title?: string): Candidate {
  const keys = [`class:${row.class_id}`];
  if (row.lead_id) keys.push(`lead:${row.lead_id}`);
  return { keys, entity: 'session', title: title ?? row.learner ?? '', href: sessionHref(row.class_id), issue };
}

/** Builds the candidates (one per list row and issue) from the overview lists. */
function candidates(data: Row, now: number): { list: Candidate[]; upcomingTrials: Row[] } {
  const list: Candidate[] = [];
  const upcomingTrials: Row[] = [];
  const add = (candidate: Candidate) => list.push(candidate);
  const timeDetail = (row: Row, prefix?: string): IssueDetail => ({ kind: 'time', startsAt: row.starts_at, timezone: row.timezone, prefix });
  const open = (label: string, href: string): IssueAction => ({ kind: 'link', label, href });

  // Admissions
  for (const row of data.new_leads ?? []) {
    const details: IssueDetail[] = [];
    if (row.program) details.push({ kind: 'text', text: row.program, translate: true });
    if (row.country) details.push({ kind: 'country', value: row.country });
    if (row.owner) details.push({ kind: 'text', text: row.owner });
    add({ keys: [`lead:${row.lead_id}`], entity: 'lead', title: row.full_name ?? '', href: leadHref(row.lead_id),
      issue: { type: 'new_lead', label: row.owner ? 'New lead: book a trial' : 'New lead: assign an owner and book a trial', urgency: 'open', group: 'admissions', at: row.created_at, details, actions: [open('Open lead', leadHref(row.lead_id))] } });
  }
  // Phase 4: follow-ups due today (Cairo) or overdue, for both Admissions queues.
  for (const row of data.follow_ups_due ?? []) {
    const training = row.lead_type === 'teacher_training';
    const href = training ? trainingLeadHref(row.id) : leadHref(row.id);
    const overdue = followUpState({ next_follow_up_at: row.next_follow_up_at, status: row.status }, new Date(now)) === 'overdue';
    const details: IssueDetail[] = [{ kind: 'date', value: row.next_follow_up_at, prefix: 'Follow up' }];
    if (training) details.push({ kind: 'text', text: 'Teacher training application', translate: true });
    add({ keys: [`lead:${row.id}`], entity: 'lead', title: row.full_name ?? '', href,
      issue: { type: 'follow_up', label: overdue ? 'Follow-up overdue' : 'Follow-up due today', urgency: overdue ? 'overdue' : 'due', group: 'admissions', at: row.next_follow_up_at, details, actions: [open('Open lead', href)] } });
  }
  for (const row of data.awaiting_decision ?? []) {
    const overdue = Boolean(row.follow_up_at && new Date(row.follow_up_at).getTime() < now);
    const details: IssueDetail[] = [{ kind: 'text', text: 'Teacher recommendation: {{value}}', translate: true, translateParams: true, params: { value: pretty(row.recommendation || 'not submitted yet') } }];
    if (row.follow_up_at) details.push({ kind: 'date', value: row.follow_up_at, prefix: 'Follow up' });
    if (row.owner) details.push({ kind: 'text', text: row.owner });
    const keys = [`lead:${row.lead_id}`];
    if (row.class_id) keys.push(`class:${row.class_id}`);
    add({ keys, entity: 'lead', title: row.learner ?? '', href: leadHref(row.lead_id),
      issue: { type: 'family_decision', label: overdue ? 'Family decision: follow-up overdue' : 'Family decision pending', urgency: overdue ? 'overdue' : 'open', group: 'admissions', at: row.follow_up_at, details, actions: [open('Open lead', leadHref(row.lead_id))] } });
  }
  for (const row of data.no_shows_to_rebook ?? []) {
    const keys = [`lead:${row.lead_id}`];
    if (row.class_id) keys.push(`class:${row.class_id}`);
    add({ keys, entity: 'lead', title: row.learner ?? '', href: leadHref(row.lead_id),
      issue: { type: 'rebook', label: 'Missed the trial: rebook', urgency: 'open', group: 'admissions', at: row.trial_date, details: row.trial_date ? [{ kind: 'date', value: row.trial_date }] : [], actions: [open('Open lead', leadHref(row.lead_id))] } });
  }
  for (const row of data.awaiting_feedback ?? []) {
    const endedLongAgo = minutesUntil(row.starts_at, now) < -24 * 60;
    add(sessionCandidate(row, { type: 'trial_feedback', label: 'Trial feedback missing', urgency: endedLongAgo ? 'overdue' : 'due', group: 'admissions', at: row.starts_at,
      details: [timeDetail(row), ...(row.teacher ? [{ kind: 'text', text: row.teacher } as IssueDetail] : [])], actions: [open('Open session', sessionHref(row.class_id))] }));
    if (row.outcome_recorded === false) {
      add(sessionCandidate(row, { type: 'outcome_missing', label: 'Session outcome missing', urgency: 'overdue', group: 'sessions', at: row.starts_at, details: [timeDetail(row)], actions: [open('Record outcome', sessionHref(row.class_id))] }));
    }
  }

  // Upcoming trials: problems become issues; healthy trials are a schedule.
  for (const row of data.upcoming_trials ?? []) {
    const soon = startsSoon(row.starts_at, now);
    const shared = row.manual_status === 'shared_current';
    const problems: Issue[] = [];
    const base = { group: 'sessions' as GroupId, at: row.starts_at, details: [timeDetail(row), ...(row.teacher ? [{ kind: 'text', text: row.teacher } as IssueDetail] : [])] };
    if (row.link_status && row.link_status !== 'ready') {
      problems.push({ ...base, type: 'link_missing', label: 'No working meeting link', urgency: soon ? 'urgent' : 'due', actions: [open('Open session', sessionHref(row.class_id))] });
    }
    if (row.manual_status === 'needs_update' || row.manual_status === 'cancelled_after_share') {
      problems.push({ ...base, group: 'communications', type: 'whatsapp_update', label: 'Family has an old time: share the update on WhatsApp', urgency: 'urgent', actions: [open('Open session', sessionHref(row.class_id))] });
    } else if (!shared && row.invitation_status !== 'sent') {
      const type = row.invitation_status === 'failed' ? 'invitation_failed' : row.invitation_status === 'no_email' ? 'no_email' : 'invitation_not_sent';
      const label = type === 'invitation_failed' ? 'Invitation email failed' : type === 'no_email' ? 'No email: send the guest link manually' : 'Invitation not delivered yet';
      problems.push({ ...base, group: 'communications', type, label, urgency: soon ? 'urgent' : 'due', actions: [open('Open session', sessionHref(row.class_id))] });
    }
    if (problems.length === 0) upcomingTrials.push(row);
    for (const issue of problems) add(sessionCandidate(row, issue));
  }

  // Communications
  for (const row of data.failed_invitations ?? []) {
    add({ keys: [`class:${row.class_id}`], entity: 'session', title: row.learner ?? '', href: sessionHref(row.class_id),
      issue: { type: 'invitation_failed', label: 'Invitation email failed', urgency: 'urgent', group: 'communications', at: row.failed_at,
        details: row.last_error ? [{ kind: 'text', text: row.last_error }] : [],
        actions: [{ kind: 'retry-email', label: 'Retry', eventId: row.event_id }, open('Open session', sessionHref(row.class_id))] } });
  }
  for (const row of data.trials_missing_email ?? []) {
    if (row.manual_status === 'shared_current') continue; // shared on WhatsApp: nothing left to do
    add(sessionCandidate(row, { type: 'no_email', label: 'No email: send the guest link manually', urgency: startsSoon(row.starts_at, now) ? 'urgent' : 'due', group: 'communications', at: row.starts_at,
      details: [timeDetail(row)], actions: [open('Open session', sessionHref(row.class_id))] }));
  }
  for (const row of data.whatsapp_updates_needed ?? []) {
    const details: IssueDetail[] = [timeDetail(row, 'now')];
    if (row.last_shared_starts_at) details.push({ kind: 'time', startsAt: row.last_shared_starts_at, timezone: row.timezone, prefix: 'was' });
    add(sessionCandidate(row, { type: 'whatsapp_update', label: row.manual_status === 'cancelled_after_share' ? 'Session cancelled after sharing: tell the family on WhatsApp' : 'Family has an old time: share the update on WhatsApp',
      urgency: 'urgent', group: 'communications', at: row.starts_at, details, actions: [open('Open session', sessionHref(row.class_id))] }));
  }

  // Students
  for (const row of data.enrollment_incomplete ?? []) {
    const missing = (row.missing as string[] | undefined) ?? [];
    add({ keys: [`student:${row.student_id}`], entity: 'student', title: row.student_name ?? '', href: studentHref(row.student_id),
      issue: { type: 'enrollment_setup', label: 'Enrollment setup incomplete', urgency: 'open', group: 'students', at: null,
        details: [{ kind: 'list', prefix: 'Missing', items: missing.map(pretty) }],
        actions: [open('Open student', studentHref(row.student_id))] } });
  }

  // Sessions (academic)
  for (const row of data.outcomes_missing ?? []) {
    add(sessionCandidate(row, { type: 'outcome_missing', label: 'Session outcome missing', urgency: 'overdue', group: 'sessions', at: row.starts_at,
      details: [timeDetail(row), ...(row.teacher ? [{ kind: 'text', text: row.teacher } as IssueDetail] : [])], actions: [open('Record outcome', sessionHref(row.class_id))] }, row.learner || 'Session'));
  }
  for (const row of data.reports_overdue ?? []) {
    add(sessionCandidate(row, { type: 'report_overdue', label: 'Class report overdue', urgency: 'overdue', group: 'sessions', at: row.starts_at,
      details: [timeDetail(row), ...(row.teacher ? [{ kind: 'text', text: row.teacher } as IssueDetail] : [])], actions: [open('Open session', sessionHref(row.class_id))] }, row.learner || 'Session'));
  }
  for (const row of data.links_missing ?? []) {
    add(sessionCandidate(row, { type: 'link_missing', label: 'No working meeting link', urgency: startsSoon(row.starts_at, now) ? 'urgent' : 'due', group: 'sessions', at: row.starts_at,
      details: [timeDetail(row)], actions: [open('Open session', sessionHref(row.class_id))] }, row.learner || 'Session'));
  }

  // Finance
  const today = new Date(now).toISOString().slice(0, 10);
  for (const row of data.payments_due ?? []) {
    const overdue = row.status === 'overdue' || Boolean(row.next_due_date && row.next_due_date < today);
    const details: IssueDetail[] = [{ kind: 'money', amount: Number(row.amount), currency: row.currency }];
    details.push(row.next_due_date ? { kind: 'date', value: row.next_due_date, prefix: 'Due' } : { kind: 'text', text: 'no due date', translate: true });
    add({ keys: [`student:${row.student_id}`], entity: 'student', title: row.student_name ?? '', href: studentPaymentsHref(row.student_id),
      issue: { type: `payment:${row.payment_id}`, label: overdue ? 'Payment overdue' : 'Payment due this week', urgency: overdue ? 'overdue' : 'due', group: 'finance', at: row.next_due_date,
        details, actions: [open('Open payments', studentPaymentsHref(row.student_id))] } });
  }
  for (const row of data.low_balances ?? []) {
    add({ keys: [`student:${row.student_id}`], entity: 'student', title: row.student_name ?? '', href: studentPaymentsHref(row.student_id),
      issue: { type: 'low_balance', label: 'Low package balance', urgency: 'open', group: 'finance', at: null,
        details: [{ kind: 'text', text: '{{count}} sessions left', translate: true, params: { count: Number(row.remaining) } }], actions: [open('Open payments', studentPaymentsHref(row.student_id))] } });
  }
  for (const row of data.sessions_without_package ?? []) {
    add(sessionCandidate(row, { type: 'package_decision', label: 'Package decision needed', urgency: 'open', group: 'finance', at: row.starts_at,
      details: [{ kind: 'text', text: pretty(row.package_status), translate: true }], actions: [open('Open session', sessionHref(row.class_id))] }, row.student_name ?? ''));
  }
  for (const row of data.missing_rates ?? []) {
    add({ keys: [`teacher:${row.teacher_id}`], entity: 'teacher', title: row.teacher ?? '', href: teacherHref(row.teacher_id),
      issue: { type: 'missing_rate', label: 'Pay rate missing', urgency: 'open', group: 'finance', at: row.earliest,
        details: [{ kind: 'text', text: '{{count}} sessions since {{date}}', translate: true, params: { count: Number(row.rows), date: String(row.earliest ?? '') } }],
        actions: [open('Open teacher', teacherHref(row.teacher_id))] } });
  }
  for (const row of data.hours_awaiting_review ?? []) {
    const month = String(row.period_month ?? '');
    add({ keys: [`teacher:${row.teacher_id}`], entity: 'teacher', title: row.teacher ?? '', href: teacherHref(row.teacher_id),
      issue: { type: `hours:${month}`, label: 'Teacher hours to review', urgency: 'open', group: 'finance', at: month,
        details: [{ kind: 'text', text: month.slice(0, 7) }, { kind: 'hours', minutes: Number(row.payable_minutes) }],
        actions: [open('Review hours', payrollHref(month, row.teacher_id))] } });
  }
  for (const row of data.statements_awaiting ?? []) {
    const month = String(row.period_month ?? '');
    const totals = (row.totals as Array<{ total_due: number; currency: string }> | undefined) ?? [];
    add({ keys: [`teacher:${row.teacher_id}`], entity: 'teacher', title: row.teacher ?? '', href: teacherHref(row.teacher_id),
      issue: { type: `statement:${row.statement_id}`, label: row.status === 'approved' ? 'Statement approved: record payment' : 'Statement awaiting approval', urgency: 'open', group: 'finance', at: month,
        details: [{ kind: 'text', text: month.slice(0, 7) }, ...totals.map((total): IssueDetail => ({ kind: 'money', amount: Number(total.total_due), currency: total.currency }))],
        actions: [open('Open statement', payrollHref(month, row.teacher_id))] } });
  }
  if (Number(data.policy_required_rows) > 0) {
    add({ keys: ['notice:pay-policy'], entity: 'notice', title: 'Pay policy needed', href: `${A}/payroll?tab=policies`,
      issue: { type: 'pay_policy', label: '{{count}} sessions cannot be priced until the academy chooses a pay policy', params: { count: Number(data.policy_required_rows) }, urgency: 'open', group: 'finance', at: null,
        details: [], actions: [open('Open policies', `${A}/payroll?tab=policies`)] } });
  }

  return { list, upcomingTrials };
}

/** Union-find over the record keys, so issues about the same lead, session, student or teacher meet on one task. */
function mergeCandidates(list: Candidate[]): Candidate[][] {
  const parent = list.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const owner = new Map<string, number>();
  list.forEach((candidate, index) => {
    for (const key of candidate.keys) {
      const seen = owner.get(key);
      if (seen === undefined) owner.set(key, index);
      else parent[find(index)] = find(seen);
    }
  });
  const buckets = new Map<number, Candidate[]>();
  list.forEach((candidate, index) => {
    const root = find(index);
    buckets.set(root, [...(buckets.get(root) ?? []), candidate]);
  });
  return [...buckets.values()];
}

const compareIssue = (a: Issue, b: Issue) => RANK[a.urgency] - RANK[b.urgency] || String(a.at ?? '9').localeCompare(String(b.at ?? '9'));
const ENTITY_PREFERENCE: TaskEntity[] = ['session', 'lead', 'student', 'teacher', 'notice'];

function toTask(bucket: Candidate[]): Task {
  // One issue per type; keep the most urgent copy and every distinct action (e.g. Retry from the failed-email list).
  const byType = new Map<string, Issue>();
  for (const { issue } of bucket) {
    const existing = byType.get(issue.type);
    if (!existing) { byType.set(issue.type, { ...issue, actions: [...issue.actions], details: [...issue.details] }); continue; }
    const keep = compareIssue(issue, existing) < 0 ? { ...issue, actions: [...issue.actions] } : existing;
    const other = keep === existing ? issue : existing;
    for (const action of other.actions) {
      const same = keep.actions.some((a) => a.kind === action.kind && (a.kind === 'link' ? a.href === (action as { href: string }).href : true));
      if (!same) keep.actions.push(action);
    }
    if (keep.details.length === 0) keep.details = other.details;
    byType.set(issue.type, keep);
  }
  const sorted = [...byType.values()].sort(compareIssue);
  // Details that more than one issue repeats (the session time, the teacher), and a session's own time,
  // are shown once next to the title instead of on every line.
  const keyOf = (detail: IssueDetail) => JSON.stringify(detail);
  const seen = new Map<string, number>();
  for (const issue of sorted) for (const key of new Set(issue.details.map(keyOf))) seen.set(key, (seen.get(key) ?? 0) + 1);
  const shared = new Set([...seen].filter(([, count]) => count > 1).map(([key]) => key));
  const context: IssueDetail[] = [];
  const contextKeys = new Set<string>();
  for (const issue of sorted) {
    for (const detail of issue.details) {
      const key = keyOf(detail);
      const sessionTime = detail.kind === 'time' && !detail.prefix && bucket.some((c) => c.entity === 'session');
      if ((shared.has(key) || sessionTime) && !contextKeys.has(key)) { contextKeys.add(key); context.push(detail); }
    }
  }
  const issues = sorted.map((issue) => ({ ...issue, details: issue.details.filter((detail) => !contextKeys.has(keyOf(detail))) }));
  const lead = issues[0];
  // The title opens the record behind the most urgent issue; sessions win ties (they carry the time).
  const primary = [...bucket].sort((a, b) => compareIssue(a.issue, b.issue) || ENTITY_PREFERENCE.indexOf(a.entity) - ENTITY_PREFERENCE.indexOf(b.entity))[0];
  const title = bucket.map((c) => c.title).find((t) => t && t !== 'Session') ?? primary.title;
  return { id: primary.keys[0], entity: primary.entity, title, href: primary.href, group: lead.group, urgency: lead.urgency, at: lead.at ?? null, context, issues };
}

const LIST_LABELS: Record<keyof ListTotals, { group: GroupId; label: string; href: string }> = {
  new_leads: { group: 'admissions', label: 'New leads', href: `${A}/leads` },
  follow_ups_due: { group: 'admissions', label: 'Follow-ups due', href: `${A}/leads?followUp=due` },
  upcoming_trials: { group: 'sessions', label: 'Upcoming trials', href: `${A}/free-trials` },
  outcomes_missing: { group: 'sessions', label: 'Past sessions without an outcome', href: `${A}/classes` },
  reports_overdue: { group: 'sessions', label: 'Class reports overdue', href: `${A}/classes` },
  links_missing: { group: 'sessions', label: 'Upcoming sessions without a working link', href: `${A}/classes` },
  payments_due: { group: 'finance', label: 'Payments due', href: `${A}/payments` },
  statements_awaiting: { group: 'finance', label: 'Statements awaiting approval or payment', href: `${A}/payroll` },
  enrollment_incomplete: { group: 'students', label: 'Enrollment setup still incomplete', href: `${A}/students` },
};
/** Row limits of academy_ops_overview(); a list at its limit without an exact total may have more rows. */
const LIST_CAPS: Partial<Record<keyof ListTotals, number>> = { new_leads: 25, follow_ups_due: 25, enrollment_incomplete: 100 };
const DEFAULT_CAP = 50;

/** Which groups a role receives, from the keys present in the overview (the database filters by role). */
function receivedGroups(data: Row): GroupId[] {
  const groups = new Set<GroupId>();
  if ('new_leads' in data) { groups.add('admissions'); groups.add('sessions'); groups.add('communications'); }
  if ('enrollment_incomplete' in data) groups.add('students');
  if ('outcomes_missing' in data) groups.add('sessions');
  if ('payments_due' in data) groups.add('finance');
  return GROUP_ORDER.filter((id) => groups.has(id));
}

export function buildTodayModel(data: Row, totals: ListTotals = {}, now: number = Date.now()): TodayModel {
  const { list, upcomingTrials } = candidates(data, now);
  const tasks = mergeCandidates(list).map(toTask);
  const compareTask = (a: Task, b: Task) => RANK[a.urgency] - RANK[b.urgency] || String(a.at ?? '9').localeCompare(String(b.at ?? '9')) || a.title.localeCompare(b.title);

  const priority = tasks.filter((task) => task.urgency === 'overdue' || task.urgency === 'urgent').sort(compareTask);
  const rest = tasks.filter((task) => task.urgency === 'due' || task.urgency === 'open');
  const received = receivedGroups(data);
  const groups = received.map((id) => ({ id, tasks: rest.filter((task) => task.group === id).sort(compareTask) }));
  const busy = new Set([...priority.map((task) => task.group), ...rest.map((task) => task.group)]);
  const clearGroups = received.filter((id) => !busy.has(id));

  const notes: ListNote[] = [];
  for (const key of Object.keys(LIST_LABELS) as Array<keyof ListTotals>) {
    const rows = data[key] as Row[] | undefined;
    if (!rows) continue;
    // Exact totals come from dashboard_kpis(), or from the overview itself (enrollment_incomplete_total).
    const own = data[`${key}_total`];
    const total = typeof totals[key] === 'number' ? (totals[key] as number) : typeof own === 'number' ? own : null;
    const cap = LIST_CAPS[key] ?? DEFAULT_CAP;
    if ((total !== null && total > rows.length) || (total === null && rows.length >= cap)) {
      notes.push({ key, ...LIST_LABELS[key], shown: rows.length, total });
    }
  }

  const sessionsWithTasks = new Set<string>();
  for (const candidate of list) for (const key of candidate.keys) if (key.startsWith('class:')) sessionsWithTasks.add(key.slice(6));

  return { priority, groups: groups.filter((group) => group.tasks.length > 0), clearGroups, upcomingTrials, notes, sessionsWithTasks, total: tasks.length };
}

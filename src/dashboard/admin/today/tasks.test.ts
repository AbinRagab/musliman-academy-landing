import { describe, expect, it } from 'vitest';
import { buildTodayModel, canOpen, GROUP_ORDER, linkArea } from './tasks';

const NOW = Date.parse('2026-12-23T10:00:00Z');
const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const emptyAdmin = {
  new_leads: [], upcoming_trials: [], failed_invitations: [], trials_missing_email: [], whatsapp_updates_needed: [],
  awaiting_feedback: [], awaiting_decision: [], no_shows_to_rebook: [], enrollment_incomplete: [],
  outcomes_missing: [], reports_overdue: [], links_missing: [],
  payments_due: [], low_balances: [], sessions_without_package: [], missing_rates: [], hours_awaiting_review: [], statements_awaiting: [], policy_required_rows: 0,
};

const allTasks = (model: ReturnType<typeof buildTodayModel>) => [...model.priority, ...model.groups.flatMap((g) => g.tasks)];

describe('Today task model', () => {
  it('collapses every group when nothing is waiting', () => {
    const model = buildTodayModel(emptyAdmin, {}, NOW);
    expect(model.total).toBe(0);
    expect(model.priority).toEqual([]);
    expect(model.groups).toEqual([]);
    expect(model.clearGroups).toEqual(GROUP_ORDER);
  });

  it('shows one task per session: a trial with a missing link, a failed email and a links-missing row', () => {
    const trial = { class_id: 'c1', lead_id: 'l1', learner: 'Learner A', starts_at: inHours(3), timezone: 'Africa/Cairo', teacher: 'T', link_status: 'missing', invitation_status: 'failed', manual_status: 'not_shared' };
    const model = buildTodayModel({
      ...emptyAdmin,
      upcoming_trials: [trial],
      failed_invitations: [{ event_id: 'e1', class_id: 'c1', learner: 'Learner A', last_error: 'bounce', failed_at: inHours(-1) }],
      links_missing: [{ class_id: 'c1', starts_at: trial.starts_at, learner: 'Learner A', link_status: 'missing' }],
    }, {}, NOW);
    const tasks = allTasks(model);
    expect(tasks).toHaveLength(1);
    const [task] = tasks;
    expect(task.href).toBe('/dashboard/admin/sessions/c1');
    // Each issue once, every action kept (Retry comes from the failed-email list).
    expect(task.issues.map((i) => i.type).sort()).toEqual(['invitation_failed', 'link_missing']);
    const failed = task.issues.find((i) => i.type === 'invitation_failed')!;
    expect(failed.actions.map((a) => a.kind)).toContain('retry-email');
    expect(model.upcomingTrials).toEqual([]);
    expect(model.sessionsWithTasks.has('c1')).toBe(true);
  });

  it('groups a lead and its completed trial: feedback and family decision on one task', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      awaiting_feedback: [{ class_id: 'c2', lead_id: 'l2', learner: 'Learner B', starts_at: inHours(-48), teacher: 'T', outcome_recorded: true }],
      awaiting_decision: [{ class_id: 'c2', lead_id: 'l2', learner: 'Learner B', recommendation: 'enroll', follow_up_at: null }],
    }, {}, NOW);
    const tasks = allTasks(model);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].issues.map((i) => i.type).sort()).toEqual(['family_decision', 'trial_feedback']);
    expect(tasks[0].urgency).toBe('overdue');
  });

  it('does not repeat an outcome reported by two lists', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      awaiting_feedback: [{ class_id: 'c3', lead_id: 'l3', learner: 'C', starts_at: inHours(-3), outcome_recorded: false }],
      outcomes_missing: [{ class_id: 'c3', starts_at: inHours(-3), learner: 'C' }],
    }, {}, NOW);
    const [task] = allTasks(model);
    expect(task.issues.filter((i) => i.type === 'outcome_missing')).toHaveLength(1);
  });

  it('puts urgent and overdue tasks first, regardless of group', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      new_leads: [{ lead_id: 'l4', full_name: 'New Lead', created_at: inHours(-2) }],
      payments_due: [{ payment_id: 'p1', student_id: 's1', student_name: 'Payer', amount: 50, currency: 'USD', status: 'overdue', next_due_date: '2026-12-20' }],
      links_missing: [{ class_id: 'c5', starts_at: inHours(2), learner: 'Soon' }],
    }, {}, NOW);
    expect(model.priority.map((t) => t.title)).toEqual(['Payer', 'Soon']); // overdue before urgent
    expect(model.groups.map((g) => g.id)).toEqual(['admissions']);
    expect(model.clearGroups).toEqual(['students', 'communications']);
  });

  it('keeps the default group order for the remaining tasks', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      low_balances: [{ student_id: 's9', student_name: 'Low', remaining: 1 }],
      enrollment_incomplete: [{ student_id: 's8', student_name: 'Setup', missing: ['teacher'] }],
      new_leads: [{ lead_id: 'l9', full_name: 'Lead', created_at: inHours(-1) }],
    }, {}, NOW);
    expect(model.groups.map((g) => g.id)).toEqual(['admissions', 'students', 'finance']);
  });

  it('merges a student’s payment and setup issues, keeping both actions', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      enrollment_incomplete: [{ student_id: 's1', student_name: 'Student', missing: ['payment'] }],
      low_balances: [{ student_id: 's1', student_name: 'Student', remaining: 0 }],
    }, {}, NOW);
    const [task] = allTasks(model);
    expect(task.issues).toHaveLength(2);
    const hrefs = task.issues.flatMap((i) => i.actions).map((a) => (a.kind === 'link' ? a.href : ''));
    expect(hrefs).toEqual(expect.arrayContaining(['/dashboard/admin/students/s1', '/dashboard/admin/students/s1/payments']));
  });

  it('keeps a healthy upcoming trial in the schedule, not in tasks', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      upcoming_trials: [{ class_id: 'c6', lead_id: 'l6', learner: 'OK', starts_at: inHours(30), link_status: 'ready', invitation_status: 'sent', manual_status: 'not_shared' }],
      trials_missing_email: [{ class_id: 'c7', lead_id: 'l7', learner: 'Shared', starts_at: inHours(5), manual_status: 'shared_current' }],
    }, {}, NOW);
    expect(model.total).toBe(0);
    expect(model.upcomingTrials.map((r) => r.class_id)).toEqual(['c6']);
  });

  it('receives only the groups the database returned for the role', () => {
    const finance = buildTodayModel({ payments_due: [], low_balances: [], sessions_without_package: [], missing_rates: [], hours_awaiting_review: [], statements_awaiting: [], policy_required_rows: 0 }, {}, NOW);
    expect(finance.clearGroups).toEqual(['finance']);
    const admissions = buildTodayModel({ new_leads: [], upcoming_trials: [], failed_invitations: [], trials_missing_email: [], whatsapp_updates_needed: [], awaiting_feedback: [], awaiting_decision: [], no_shows_to_rebook: [] }, {}, NOW);
    expect(admissions.clearGroups).toEqual(['admissions', 'sessions', 'communications']);
  });

  it('notes lists cut by their row limit, with exact totals when known', () => {
    const leads = Array.from({ length: 25 }, (_, i) => ({ lead_id: `l${i}`, full_name: `L${i}`, created_at: inHours(-i) }));
    const withTotal = buildTodayModel({ ...emptyAdmin, new_leads: leads }, { new_leads: 40 }, NOW);
    expect(withTotal.notes).toEqual([{ key: 'new_leads', group: 'admissions', label: 'New leads', shown: 25, total: 40, href: '/dashboard/admin/leads' }]);
    const exact = buildTodayModel({ ...emptyAdmin, new_leads: leads }, { new_leads: 25 }, NOW);
    expect(exact.notes).toEqual([]);
    const setup = Array.from({ length: 100 }, (_, i) => ({ student_id: `s${i}`, student_name: `S${i}`, missing: ['teacher'] }));
    const capped = buildTodayModel({ ...emptyAdmin, enrollment_incomplete: setup }, {}, NOW);
    expect(capped.notes[0]).toMatchObject({ label: 'Enrollment setup still incomplete', shown: 100, total: null });
  });

  it('uses the exact enrollment total from the overview (Phase 3B), and drops the note when all rows are loaded', () => {
    const setup = Array.from({ length: 100 }, (_, i) => ({ student_id: `s${i}`, student_name: `S${i}`, missing: ['teacher'] }));
    const exact = buildTodayModel({ ...emptyAdmin, enrollment_incomplete: setup, enrollment_incomplete_total: 157 }, {}, NOW);
    expect(exact.notes).toEqual([{ key: 'enrollment_incomplete', group: 'students', label: 'Enrollment setup still incomplete', shown: 100, total: 157, href: '/dashboard/admin/students' }]);
    const more = Array.from({ length: 57 }, (_, i) => ({ student_id: `t${i}`, student_name: `T${i}`, missing: ['teacher'] }));
    const all = buildTodayModel({ ...emptyAdmin, enrollment_incomplete: [...setup, ...more], enrollment_incomplete_total: 157 }, {}, NOW);
    expect(all.notes).toEqual([]);
    expect(all.groups.find((group) => group.id === 'students')?.tasks).toHaveLength(157);
  });

  it('never lists a task both under urgent/overdue and in its group; counts add up to the total', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ payment_id: `p${i}`, student_id: `s${i}`, student_name: `S${i}`, amount: 10, currency: 'EGP',
      due_date: new Date(NOW + (i % 2 ? -3 : 3) * 86400000).toISOString().slice(0, 10), status: i % 2 ? 'overdue' : 'pending' }));
    const model = buildTodayModel({ ...emptyAdmin, payments_due: rows, enrollment_incomplete: [{ student_id: 's0', student_name: 'S0', missing: ['teacher'] }] }, {}, NOW);
    const priorityIds = model.priority.map((task) => task.id);
    const groupIds = model.groups.flatMap((group) => group.tasks.map((task) => task.id));
    expect(priorityIds.length).toBeGreaterThan(0);
    expect(groupIds.length).toBeGreaterThan(0);
    expect(priorityIds.filter((id) => groupIds.includes(id))).toEqual([]);
    expect(new Set([...priorityIds, ...groupIds]).size).toBe(model.total);
    expect(priorityIds.length + groupIds.length).toBe(model.total);
  });

  it('Phase 4: lists follow-ups due today or overdue (Cairo), linking to the right queue', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      follow_ups_due: [
        { id: 'l1', full_name: 'Learner Late', lead_type: 'student', status: 'contacted', next_follow_up_at: '2026-12-21T08:00:00Z' },
        { id: 'l2', full_name: 'Applicant Today', lead_type: 'teacher_training', status: 'new', next_follow_up_at: '2026-12-23T20:00:00Z' },
      ],
    }, { follow_ups_due: 2 }, NOW);
    const tasks = allTasks(model);
    const late = tasks.find((task) => task.title === 'Learner Late');
    const today = tasks.find((task) => task.title === 'Applicant Today');
    expect(late?.href).toBe('/dashboard/admin/leads?lead=l1');
    expect(late?.issues[0]).toMatchObject({ type: 'follow_up', urgency: 'overdue', group: 'admissions' });
    expect(today?.href).toBe('/dashboard/admin/leads/training?lead=l2');
    expect(today?.issues[0]).toMatchObject({ type: 'follow_up', urgency: 'due', label: 'Follow-up due today' });
    expect(model.notes.some((note) => note.key === 'follow_ups_due')).toBe(false);
  });

  it('Phase 4: one task per lead when a new lead also has a follow-up due', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      new_leads: [{ lead_id: 'l1', full_name: 'Learner A', created_at: inHours(-30), owner: null }],
      follow_ups_due: [{ id: 'l1', full_name: 'Learner A', lead_type: 'student', status: 'new', next_follow_up_at: inHours(-2) }],
    }, {}, NOW);
    const tasks = allTasks(model).filter((task) => task.title === 'Learner A');
    expect(tasks).toHaveLength(1);
    expect(tasks[0].issues.map((issue) => issue.type).sort()).toEqual(['follow_up', 'new_lead']);
  });

  it('links only to pages the role may open', () => {
    expect(linkArea('/dashboard/admin/students/s1/payments')).toBe('studentPayments');
    expect(linkArea('/dashboard/admin/leads?lead=x')).toBe('leads');
    expect(canOpen('finance', '/dashboard/admin/students/s1/payments')).toBe(true);
    expect(canOpen('finance', '/dashboard/admin/students/s1')).toBe(false);
    expect(canOpen('admissions', '/dashboard/admin/sessions/c1')).toBe(true);
    expect(canOpen('academic_manager', '/dashboard/admin/leads?lead=x')).toBe(false);
    expect(canOpen('admin', null)).toBe(false);
  });
});

describe('Today task details', () => {
  it('shows a session’s time and teacher once, next to the title', () => {
    const model = buildTodayModel({
      ...emptyAdmin,
      upcoming_trials: [{ class_id: 'c1', lead_id: 'l1', learner: 'A', starts_at: inHours(40), timezone: 'Africa/Cairo', teacher: 'Teacher T', link_status: 'missing', invitation_status: 'not_queued', manual_status: 'not_shared' }],
    }, {}, NOW);
    const [task] = [...model.priority, ...model.groups.flatMap((g) => g.tasks)];
    expect(task.issues).toHaveLength(2);
    expect(task.context.map((d) => d.kind)).toEqual(['time', 'text']);
    for (const issue of task.issues) expect(issue.details).toEqual([]);
  });
});

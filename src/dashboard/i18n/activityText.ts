import { STATUS_LABELS } from '../admin/admissions/queues';
import type { LeadStatus } from '../services/leadsService';

type Translate = (message: string, params?: Record<string, string | number>) => string;

/**
 * Lead activity in the page language (Phase 4C, P2-F2). Activity rows are stored as English sentences written
 * by the database, the website form and the dashboard; they are never rewritten. Known sentences are rebuilt
 * from their parts in the page language; staff-written text (notes, reasons, next steps) is shown as typed;
 * anything unrecognised is shown exactly as stored.
 */
export const ACTIVITY_TITLES: Record<string, string> = {
  created: 'Lead created',
  updated: 'Details updated',
  status_changed: 'Status changed',
  lost: 'Marked lost',
  assigned_owner: 'Owner assigned',
  assigned_teacher: 'Teacher assigned',
  note_added: 'Note added',
  follow_up_added: 'Follow-up scheduled',
  trial_scheduled: 'Trial booked',
  trial_rescheduled: 'Trial rescheduled',
  trial_cancelled: 'Trial cancelled',
  trial_teacher_assigned: 'Trial teacher changed',
  trial_status_changed: 'Trial status changed',
  converted_to_student: 'Enrolled as a student',
  classification_changed: 'Classification changed',
};

const TRIAL_STATUS: Record<string, string> = {
  scheduled: 'Scheduled', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show', rescheduled: 'Rescheduled',
};

const FIXED: Record<string, string> = {
  'Lead created from dashboard.': 'Lead created from dashboard.',
  'Lead details updated.': 'Lead details updated.',
  'Admissions owner updated.': 'Admissions owner updated.',
  'Teacher assignment updated.': 'Teacher assignment updated.',
  'Lead converted to student from free trial.': 'Lead converted to student from free trial.',
  'Free trial lead submitted from public website form.': 'Free trial lead submitted from public website form.',
  'Teacher training application submitted from public website form.': 'Teacher training application submitted from public website form.',
  'Trial took place.': 'Trial took place.',
};

const statusLabel = (status: string, t: Translate) => (status in STATUS_LABELS ? t(STATUS_LABELS[status as LeadStatus]) : status);

type Pattern = { re: RegExp; render: (m: RegExpMatchArray, t: Translate) => string };
const PATTERNS: Pattern[] = [
  { re: /^Free trial booked for (\S+) (\S+) \(([^)]+)\), (\d+) minutes\.$/,
    render: (m, t) => t('Free trial booked for {{date}} {{time}} ({{zone}}), {{count}} minutes.', { date: m[1], time: m[2], zone: m[3], count: Number(m[4]) }) },
  { re: /^Trial moved from (\S+) (\S+) to (\S+) (\S+) \(([^)]+)\)\. Reason: ([\s\S]*)$/,
    render: (m, t) => t('Trial moved from {{fromDate}} {{fromTime}} to {{toDate}} {{toTime}} ({{zone}}). Reason: {{reason}}', { fromDate: m[1], fromTime: m[2], toDate: m[3], toTime: m[4], zone: m[5], reason: m[6] }) },
  { re: /^Trial moved from (\S+) (\S+) to (\S+) (\S+) \(([^)]+)\)\.$/,
    render: (m, t) => t('Trial moved from {{fromDate}} {{fromTime}} to {{toDate}} {{toTime}} ({{zone}}).', { fromDate: m[1], fromTime: m[2], toDate: m[3], toTime: m[4], zone: m[5] }) },
  { re: /^Trial cancelled: ([\s\S]*)$/, render: (m, t) => t('Trial cancelled: {{reason}}', { reason: m[1] }) },
  { re: /^Trial teacher changed: ([\s\S]*)$/, render: (m, t) => t('Trial teacher changed: {{reason}}', { reason: m[1] }) },
  { re: /^Classified as Internal\/Test: ([\s\S]*)$/, render: (m, t) => t('Classified as Internal/Test: {{reason}}', { reason: m[1] }) },
  { re: /^Classified as a regular lead: ([\s\S]*)$/, render: (m, t) => t('Classified as a regular lead: {{reason}}', { reason: m[1] }) },
  { re: /^Lead moved from (\w+) to (\w+)\.$/, render: (m, t) => t('Lead moved from {{from}} to {{to}}.', { from: statusLabel(m[1], t), to: statusLabel(m[2], t) }) },
  { re: /^Trial marked (\w+)\.$/, render: (m, t) => t('Trial marked {{status}}.', { status: t(TRIAL_STATUS[m[1]] ?? m[1]) }) },
];

// Staff-written text: shown as typed, never matched against sentences.
const FREE_TEXT = new Set(['note_added', 'follow_up_added']);

export function activityTitle(actionType: string, t: Translate): string {
  return t(ACTIVITY_TITLES[actionType] ?? actionType.replace(/_/g, ' '));
}

/** The activity sentence in the page language, or the stored text when it is not a known sentence. */
export function activityText(actionType: string, description: string | null | undefined, t: Translate): string {
  if (!description) return t('Lead activity recorded.');
  if (FREE_TEXT.has(actionType)) return description;
  if (FIXED[description]) return t(FIXED[description]);
  for (const pattern of PATTERNS) {
    const match = description.match(pattern.re);
    if (match) return pattern.render(match, t);
  }
  return description;
}

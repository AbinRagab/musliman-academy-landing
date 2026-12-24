// Phase 4 (owner decision D1): Admissions has two queues with their own workflow, statuses, filters and
// metrics. Both read the same `leads` table; the queue is decided by `lead_type` (no data is moved).
import type { KpiId } from '../../kpi/definitions';
import { ADMISSIONS_STUDENT_KPIS, ADMISSIONS_TRAINING_KPIS } from '../../kpi/definitions';
import type { LeadRecord, LeadStatus, LeadType } from '../../services/leadsService';

export type QueueId = 'student' | 'training';

export type QueueConfig = {
  id: QueueId;
  leadType: LeadType;
  /** Tab and page title. */
  label: string;
  path: string;
  /** Statuses a person may choose for this queue (the order is the workflow order). */
  statuses: LeadStatus[];
  /** Pipeline columns. Student leads also show Enrolled, which is reached only through enrolment. */
  pipeline: LeadStatus[];
  kpis: KpiId[];
  /** "Lead" or "Applicant" in column headings and dialogs. */
  noun: string;
  /** The person who owns the record: an admissions owner or an application reviewer. */
  ownerLabel: string;
  /** Student leads can have a preferred teacher, trials and enrolment; applications cannot. */
  conversion: boolean;
};

const A = '/dashboard/admin';

export const STUDENT_STATUSES: LeadStatus[] = ['new', 'contacted', 'no_response', 'follow_up_later', 'trial_scheduled', 'trial_completed', 'lost'];
export const TRAINING_STATUSES: LeadStatus[] = ['new', 'contacted', 'follow_up_later', 'lost'];

export const QUEUES: Record<QueueId, QueueConfig> = {
  student: {
    id: 'student',
    leadType: 'student',
    label: 'Student Admissions',
    path: `${A}/leads`,
    statuses: STUDENT_STATUSES,
    pipeline: [...STUDENT_STATUSES.slice(0, -1), 'enrolled', 'lost'],
    kpis: ADMISSIONS_STUDENT_KPIS,
    noun: 'Lead',
    ownerLabel: 'Admissions owner',
    conversion: true,
  },
  training: {
    id: 'training',
    leadType: 'teacher_training',
    label: 'Teacher Training Applications',
    path: `${A}/leads/training`,
    statuses: TRAINING_STATUSES,
    pipeline: TRAINING_STATUSES,
    kpis: ADMISSIONS_TRAINING_KPIS,
    noun: 'Applicant',
    ownerLabel: 'Reviewer',
    conversion: false,
  },
};

export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  no_response: 'No Response',
  follow_up_later: 'Follow-up Later',
  trial_scheduled: 'Trial Scheduled',
  trial_completed: 'Trial Completed',
  enrolled: 'Enrolled',
  lost: 'Lost',
};

/** A lead still being worked on (it needs a next step). */
export const isOpenStatus = (status: LeadStatus) => status !== 'enrolled' && status !== 'lost';

export function queueOfLead(lead: Pick<LeadRecord, 'lead_type'>): QueueId {
  return lead.lead_type === 'teacher_training' ? 'training' : 'student';
}

export function leadPath(lead: Pick<LeadRecord, 'id' | 'lead_type'>) {
  return `${QUEUES[queueOfLead(lead)].path}?lead=${lead.id}`;
}

/**
 * Whether a person may move a lead to `status` by hand (pipeline drag, stage menu, edit form).
 * Enrolled is reached only by enrolling (it needs a student record); trial statuses by booking a trial.
 * Returns the reason when it is not allowed.
 */
export function manualStatusChange(lead: Pick<LeadRecord, 'lead_type' | 'status' | 'converted_student_id'>, status: LeadStatus): { ok: true } | { ok: false; reason: string } {
  if (lead.status === status) return { ok: false, reason: 'The lead already has this status.' };
  if (status === 'enrolled') {
    return lead.converted_student_id ? { ok: true } : { ok: false, reason: 'Convert this lead to a student before marking it as enrolled.' };
  }
  const queue = QUEUES[queueOfLead(lead)];
  if (!queue.statuses.includes(status)) {
    return { ok: false, reason: queue.id === 'training' ? 'Teacher training leads follow a separate review flow.' : 'This status is not available for student leads.' };
  }
  return { ok: true };
}

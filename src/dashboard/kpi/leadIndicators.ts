// Lead indicators shown in the Admissions list. They use the same rules as the KPI catalogue
// (dashboard_kpis A4) and only flag records; they never change stored statuses.
import type { LeadRecord } from '../services/leadsService';
import { getAcademyTodayDate } from '../services/dateUtils';

export const cairoDate = (value: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));

/** Same rule as KPI A4: an open lead whose follow-up falls on or before today's Cairo date. */
export function isFollowUpDue(lead: Pick<LeadRecord, 'next_follow_up_at' | 'status'>, today = getAcademyTodayDate()) {
  if (!lead.next_follow_up_at || lead.status === 'enrolled' || lead.status === 'lost') return false;
  return cairoDate(lead.next_follow_up_at) <= today;
}

export function isFollowUpOverdue(lead: Pick<LeadRecord, 'next_follow_up_at' | 'status'>, today = getAcademyTodayDate()) {
  if (!lead.next_follow_up_at || lead.status === 'enrolled' || lead.status === 'lost') return false;
  return cairoDate(lead.next_follow_up_at) < today;
}


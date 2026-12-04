// Labels for what a booking could not confirm. Keys are translated with t().
import type { SetupGap, UnconfirmedCode } from '../../services/timetableService';

export const setupGapLabels: Record<SetupGap, string> = {
  timezone: 'No time zone recorded',
  hours: 'No teaching hours recorded',
  qualification: 'Not recorded for this program and language',
};

export const unconfirmedLabels: Record<UnconfirmedCode, string> = {
  TEACHER_TIMEZONE_MISSING: 'Teacher time zone not recorded',
  TEACHER_HOURS_MISSING: 'Teacher hours not recorded',
  TEACHER_NOT_QUALIFIED: 'Teacher not recorded for this program and language',
  OUTSIDE_TEACHER_HOURS: 'Outside the teacher\'s recorded hours',
  TEACHER_TIME_OFF: 'Teacher has recorded time off then',
  LEARNER_AVAILABILITY_UNKNOWN: 'Learner availability not recorded',
  OUTSIDE_LEARNER_AVAILABILITY: 'Outside the learner\'s recorded availability',
};

// The same gaps, as the codes a manual time reports.
export function gapsAsUnconfirmed(gaps: SetupGap[]): UnconfirmedCode[] {
  return gaps.map((gap) => (gap === 'timezone' ? 'TEACHER_TIMEZONE_MISSING' : gap === 'hours' ? 'TEACHER_HOURS_MISSING' : 'TEACHER_NOT_QUALIFIED'));
}

export const readinessProblemLabels: Record<string, string> = {
  AVAILABILITY_NOT_CONFIGURED: 'Teacher hours not recorded',
  OUTSIDE_TEACHER_HOURS: 'Outside the teacher\'s recorded hours',
  TEACHER_TIME_OFF: 'Teacher has recorded time off then',
  TEACHER_NOT_QUALIFIED: 'Teacher not recorded for this program and language',
  PROGRAM_MISSING: 'No program on the appointment',
};

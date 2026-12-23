/** Readable English labels for notification log codes; the UI translates them with t(). */
const templateLabels: Record<string, string> = {
  teacher_class_reminder_10_min: 'Class reminder',
  student_class_reminder_1_hour: 'Class reminder',
  class_reminder: 'Class reminder',
  teacher_no_checkin_urgent: 'Urgent class check-in',
  teacher_no_checkin_alert: 'Class check-in alert',
  admin_teacher_missing_alert: 'Teacher missing alert',
  teacher_warning_created: 'Teacher warning recorded',
  teacher_attendance_missing: 'Attendance required',
  teacher_report_missing: 'Class report required',
  'academy.trial_invitation': 'Trial invitation',
  'academy.session_reminder': 'Reminder',
  'academy.session_rescheduled': 'Change notice',
};

const channelLabels: Record<string, string> = { in_app: 'In-app', email: 'Email', whatsapp: 'WhatsApp' };

const statusLabels: Record<string, string> = {
  sent: 'Sent', delivered: 'Delivered', failed: 'Failed', pending: 'Pending', queued: 'Queued',
  skipped: 'Skipped', dismissed: 'Dismissed', recorded: 'Recorded', read: 'Read',
};

/** Turns an unknown code such as `teacher_warning_created` into "Teacher warning created". */
export function humanizeCode(code: string) {
  const words = code.replace(/^[a-z]+\./, '').replace(/[._]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

export function activityTitle(templateKey?: string | null) {
  if (!templateKey) return 'Notification event';
  return templateLabels[templateKey] || humanizeCode(templateKey);
}

export function activityChannel(channel?: string | null) {
  return channelLabels[channel || 'in_app'] || humanizeCode(channel || '');
}

export function activityStatus(status?: string | null) {
  return statusLabels[status || 'recorded'] || humanizeCode(status || '');
}

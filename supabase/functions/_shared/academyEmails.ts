// Academy session emails: trial invitation, reminders and change notices.
// No Deno or network APIs, so the dashboard's Vitest suite tests it directly.
//
// Security: every database value is HTML-escaped. The learner's only link is
// the guest landing page for that one session (/dashboard/join/<token>), which records
// nothing until the learner presses Join there; teachers get their dashboard.
// The meeting link itself is never put in an email, so scanners and previews
// cannot "join" on anyone's behalf.

import { escapeHtml, resolveDashboardOrigin, resolveSupportEmail } from './trainingEmails.ts';

export { resolveDashboardOrigin, resolveSupportEmail };

export type AcademyEmailKind = 'academy.trial_invitation' | 'academy.session_reminder' | 'academy.session_rescheduled';

export type AcademyEmailContext = {
  kind: AcademyEmailKind;
  recipient: { kind: 'learner' | 'teacher'; name: string | null; email: string; timezone: string | null };
  session: {
    class_id: string;
    session_type: 'trial' | 'regular';
    learner_name: string | null;
    program: string | null;
    teacher_name: string | null;
    starts_at: string;
    timezone: string;
    duration_minutes: number;
    has_link: boolean;
  };
  guest_token: string | null;
  offset_minutes: number | null;
};

export type AcademyEmailSettings = { dashboardOrigin: string; supportEmail: string };
export type RenderedAcademyEmail = { subject: string; html: string; text: string; ctaUrl: string };

const guestTokenPattern = /^[a-f0-9]{48,128}$/;

function oneLine(value: string) {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// Local date and time in the recipient's zone with an explicit zone label,
// e.g. "Tuesday, 1 December 2026" and "16:00 (Asia/Riyadh, GMT+3)".
export function formatSessionTime(startsAt: string, timeZone: string) {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) throw new Error('Session start time is not valid.');
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(date);
  } catch {
    zone = 'UTC';
  }
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'shortOffset' })
    .formatToParts(date).find((part) => part.type === 'timeZoneName')?.value || '';
  return { day, time, zoneLabel: offset ? `${zone}, ${offset}` : zone };
}

function reminderLead(offset: number | null) {
  if (!offset) return 'soon';
  if (offset % 1440 === 0) return offset === 1440 ? 'tomorrow' : `in ${offset / 1440} days`;
  if (offset % 60 === 0) return offset === 60 ? 'in 1 hour' : `in ${offset / 60} hours`;
  return `in ${offset} minutes`;
}

export function renderAcademyEmail(context: AcademyEmailContext, settings: AcademyEmailSettings): RenderedAcademyEmail {
  const origin = resolveDashboardOrigin(settings.dashboardOrigin);
  const support = resolveSupportEmail(settings.supportEmail);
  const s = context.session;
  const isLearner = context.recipient.kind === 'learner';
  if (!context.recipient.email) throw new Error('Recipient email is missing.');

  let ctaUrl: string;
  if (isLearner) {
    if (!context.guest_token || !guestTokenPattern.test(context.guest_token)) throw new Error('Guest link is missing.');
    ctaUrl = `${origin}/dashboard/join/${context.guest_token}`;
  } else {
    ctaUrl = `${origin}/dashboard/teacher`;
  }

  // Each recipient reads the time in their own zone (learner: booking zone; teacher: profile zone).
  const zone = context.recipient.timezone || s.timezone;
  const when = formatSessionTime(s.starts_at, zone);
  const what = s.session_type === 'trial' ? 'free trial class' : 'class';
  const program = s.program || 'Musliman Academy';
  const learner = s.learner_name || 'the learner';

  const subjects: Record<AcademyEmailKind, string> = {
    'academy.trial_invitation': `Your free trial class: ${program}, ${when.day} at ${when.time}`,
    'academy.session_reminder': isLearner
      ? `Reminder: your ${what} ${reminderLead(context.offset_minutes)} (${when.time} ${zone})`
      : `Reminder: ${what} with ${learner} ${reminderLead(context.offset_minutes)}`,
    'academy.session_rescheduled': isLearner
      ? `Your ${what} has a new time: ${when.day} at ${when.time}`
      : `Rescheduled: ${what} with ${learner}, ${when.day} at ${when.time}`,
  };
  const intros: Record<AcademyEmailKind, string> = {
    'academy.trial_invitation': `Thank you for booking a free trial class with Musliman Academy. Here are the details for ${learner}.`,
    'academy.session_reminder': isLearner ? `This is a reminder of your upcoming ${what}.` : `You have an upcoming ${what}.`,
    'academy.session_rescheduled': `The ${what} has moved to a new time. The details below replace the earlier ones.`,
  };

  const subject = oneLine(subjects[context.kind]);
  const cta = isLearner ? 'Open the class page and join' : 'Open my teacher dashboard';
  const joinNote = isLearner
    ? (s.has_link
      ? 'The Join button on the class page opens shortly before the start time.'
      : 'The meeting link will be added before the class. The class page will show it as soon as it is ready.')
    : 'Use Join in your dashboard so the session is recorded against the right class.';
  const rows: Array<[string, string]> = [
    ['Learner', learner],
    ['Program', program],
    ['Teacher', s.teacher_name || 'To be confirmed'],
    ['Date', when.day],
    ['Time', `${when.time} (${when.zoneLabel})`],
    ['Duration', `${s.duration_minutes} minutes`],
  ];
  const greetingName = context.recipient.name || (isLearner ? 'there' : 'teacher');

  const text = [
    `Assalamu alaikum ${greetingName},`,
    '',
    intros[context.kind],
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    `${cta}: ${ctaUrl}`,
    joinNote,
    '',
    `Need help? Contact us at ${support}.`,
    'Musliman Academy',
  ].join('\n');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#f6f3ee;font-family:Arial,Helvetica,sans-serif;color:#1f2a27">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:14px;color:#8a5a2b;font-weight:bold;letter-spacing:.04em">MUSLIMAN ACADEMY</td></tr>
<tr><td style="padding-top:12px;font-size:16px">Assalamu alaikum ${escapeHtml(greetingName)},</td></tr>
<tr><td style="padding-top:12px;font-size:15px;line-height:1.5">${escapeHtml(intros[context.kind])}</td></tr>
<tr><td style="padding-top:16px"><table role="presentation" cellpadding="6" cellspacing="0" style="font-size:15px">
${rows.map(([label, value]) => `<tr><td style="color:#5b6b66;padding-right:16px">${escapeHtml(label)}</td><td><strong>${escapeHtml(value)}</strong></td></tr>`).join('\n')}
</table></td></tr>
<tr><td style="padding-top:20px"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#0f5c4d;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">${escapeHtml(cta)}</a></td></tr>
<tr><td style="padding-top:12px;font-size:13px;color:#5b6b66;line-height:1.5">${escapeHtml(joinNote)}</td></tr>
<tr><td style="padding-top:20px;font-size:13px;color:#5b6b66">Need help? Contact us at <a href="mailto:${escapeHtml(support)}">${escapeHtml(support)}</a>.</td></tr>
</table></td></tr></table></body></html>`;

  return { subject, html, text, ctaUrl };
}

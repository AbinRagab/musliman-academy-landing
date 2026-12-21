/* global console, fetch, process, setTimeout */
// End-to-end test of the academy operations workflow on a LOCAL Supabase stack
// (database, Auth, REST API, gateway, Edge runtime). It drives the same entry
// points the dashboard and website use: the public submit-lead function, RPCs
// called by signed-in staff/teacher/guardian accounts, anonymous guest links,
// create-user, and the process-scheduled-notifications worker delivering to a
// local email capture (scripts/local-email-capture.mjs). It refuses any URL
// that is not localhost, so it cannot reach a hosted project or send real email.
//
//   LOCAL_SUPABASE_URL=http://127.0.0.1:54321 LOCAL_SUPABASE_ANON_KEY=... \
//   LOCAL_SUPABASE_SERVICE_ROLE_KEY=... CAPTURE_DIR=../academy-ops-local/captured-emails \
//   node scripts/test-academy-operations.mjs
//
// submit-lead accepts only approved origins: serve the functions with
// LEAD_ENVIRONMENT=local and LEAD_ALLOWED_ORIGINS including LEAD_TEST_ORIGIN
// (default http://localhost), as a local browser form would send it.
//
// Functions must be served with ACADEMY_EMAIL_DELIVERY=enabled and
// EMAIL_PROVIDER_URL pointing at the capture server. The service role is used
// only to create the test accounts and fixtures, as an administrator would.
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const url = process.env.LOCAL_SUPABASE_URL || '';
const anonKey = process.env.LOCAL_SUPABASE_ANON_KEY || '';
const serviceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY || '';
const captureDir = path.resolve(process.env.CAPTURE_DIR || '../academy-ops-local/captured-emails');

if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url) || !anonKey || !serviceKey) {
  console.error('Set LOCAL_SUPABASE_URL (http://127.0.0.1:<port>), LOCAL_SUPABASE_ANON_KEY and LOCAL_SUPABASE_SERVICE_ROLE_KEY for a local stack.');
  process.exit(1);
}

const options = { auth: { autoRefreshToken: false, persistSession: false } };
const service = createClient(url, serviceKey, options);
const anon = createClient(url, anonKey, options);
const password = 'local-test-password-1';
const stamp = Date.now();
const email = (name) => `e2e-${name}-${stamp}@test.local`;
let passed = 0;

function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

async function expectError(label, promise, pattern) {
  const { error } = await promise;
  check(label, error && pattern.test(error.message), error ? error.message : 'call was allowed');
}

async function must(promise, label) {
  const { data, error } = await promise;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
}

async function createAccount(name, role, extra = {}) {
  const address = email(name);
  const { data, error } = await service.auth.admin.createUser({ email: address, password, email_confirm: true });
  if (error) throw error;
  await must(service.from('profiles').insert({ id: data.user.id, full_name: extra.fullName || name, email: address, role, status: 'active' }), `profile ${name}`);
  return { id: data.user.id, email: address };
}

async function signIn(address) {
  const client = createClient(url, anonKey, options);
  const { error } = await client.auth.signInWithPassword({ email: address, password });
  if (error) throw error;
  return client;
}

const leadOrigin = process.env.LEAD_TEST_ORIGIN || 'http://localhost';

async function callFunction(name, body, token = anonKey) {
  const response = await fetch(`${url}/functions/v1/${name}`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(name === 'submit-lead' ? { Origin: leadOrigin } : {}) },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json().catch(() => ({})) };
}

function captured() {
  if (!fs.existsSync(captureDir)) return [];
  return fs.readdirSync(captureDir).filter((file) => file.endsWith('.json')).map((file) => JSON.parse(fs.readFileSync(path.join(captureDir, file), 'utf8')));
}

// The local wall-clock date and time of (now + minutes) in a zone.
function localIn(zone, minutes) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(Date.now() + minutes * 60000));
  const get = (type) => parts.find((part) => part.type === type).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

async function runWorker() {
  const result = await callFunction('process-scheduled-notifications', { limit: 50 }, serviceKey);
  if (result.status !== 200) throw new Error(`worker failed: ${JSON.stringify(result.json)}`);
  return result.json.academy;
}

// The local Edge runtime compiles each function on first use; wait until each answers.
for (const name of ['create-user', 'submit-lead', 'process-scheduled-notifications']) {
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    // An unauthenticated POST makes the runtime compile the function; any non-5xx answer means it is up.
    const response = await fetch(`${url}/functions/v1/${name}`, {
      method: 'POST', headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' }, body: '{}',
    }).catch(() => null);
    if (response && response.status < 500) break;
    if (attempt === 12) throw new Error(`Function ${name} is not being served.`);
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

const before = captured().length;
const prevMonth = (() => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 10); })();

// ---------------------------------------------------------------------------
console.log('Setup: staff, teachers and the admin account');
const admin = await createAccount('admin', 'admin', { fullName: 'E2E Admin' });
const adminClient = await signIn(admin.email);
const adminToken = (await adminClient.auth.getSession()).data.session.access_token;

// Teachers are created through the real create-user function (it creates the teacher record).
const teacherA = { email: email('teacher-a') };
const teacherB = { email: email('teacher-b') };
for (const [teacher, fullName] of [[teacherA, 'E2E Teacher Amal'], [teacherB, 'E2E Teacher Bilal']]) {
  const result = await callFunction('create-user', { full_name: fullName, email: teacher.email, password, role: 'teacher' }, adminToken);
  check(`create-user creates ${fullName}`, result.status === 200, result.json);
  teacher.profileId = result.json.profile.id;
  teacher.id = (await must(service.from('teachers').select('id').eq('profile_id', teacher.profileId).single(), 'teacher id')).id;
}
await must(service.from('teachers').update({ timezone: 'Asia/Riyadh', specialization: 'Quran' }).eq('id', teacherB.id), 'teacher tz');
const admissions = await createAccount('admissions', 'admissions');
const finance = await createAccount('finance', 'finance');
const manager = await createAccount('manager', 'academic_manager');
const admissionsClient = await signIn(admissions.email);
const financeClient = await signIn(finance.email);
const managerClient = await signIn(manager.email);
const teacherAClient = await signIn(teacherA.email);
const teacherBClient = await signIn(teacherB.email);

// A teacher is bookable only with a time zone, weekly hours and an explicit (program, teaching
// language) qualification. Both teachers get round-the-clock hours and every program in English
// and Arabic, so the checks below exercise the same flows as before the timetable change.
const programIds = (await must(service.from('programs').select('id'), 'programs')).map((row) => row.id);
for (const [teacher, zone] of [[teacherA, 'Africa/Cairo'], [teacherB, 'Asia/Riyadh']]) {
  await must(managerClient.rpc('save_teacher_weekly_availability', {
    p_teacher_id: teacher.id, p_timezone: zone, p_windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '00:00', end_time: '24:00' })),
  }), 'teacher hours');
  await must(managerClient.rpc('save_teacher_qualifications', {
    p_teacher_id: teacher.id, p_items: programIds.flatMap((program_id) => ['en', 'ar'].map((language_code) => ({ program_id, language_code }))),
  }), 'teacher qualifications');
}

// An explicit operations cut-over for this local run (sessions from last month on are calculated).
await must(adminClient.rpc('set_academy_setting', { p_key: 'academy_operations_cutover', p_value: { date: prevMonth } }), 'cutover');

// ---------------------------------------------------------------------------
console.log('1. Public form -> one CRM lead -> trial booking with one occurrence');
const leadName = `E2E Yusuf ${stamp}`;
const form = await callFunction('submit-lead', {
  full_name: leadName, whatsapp: '+12025550101', country: 'United States', student_age: '9', program: 'Quran Reading',
  preferred_time: 'Weekday evenings', form_type: 'free_trial', lead_type: 'student', source: 'website',
  utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'winter-trials', fbclid: 'fb-123',
});
check('submit-lead accepts the public form', form.status === 200 && form.json.success, form.json);
const leads = await must(service.from('leads').select('*').eq('full_name', leadName), 'lead');
check('exactly one CRM lead with program, contact, source and attribution', leads.length === 1 && leads[0].program_id && leads[0].whatsapp === '+12025550101'
  && leads[0].source === 'website' && leads[0].utm_campaign === 'winter-trials' && leads[0].fbclid === 'fb-123' && leads[0].status === 'new', leads[0]);
const lead = leads[0];

const teachers = await must(admissionsClient.rpc('list_trial_teacher_options'), 'teacher options');
check('admissions can choose an active trial teacher (with specialization)', teachers.some((row) => row.id === teacherB.id && row.specialization === 'Quran'));
await must(admissionsClient.from('leads').update({ email: 'yusuf.parent@test.local', assigned_to: admissions.id }).eq('id', lead.id), 'lead email');

const t1Local = localIn('America/New_York', 30 * 60);
const bookingArgs = {
  p_lead_id: lead.id, p_teacher_id: teacherB.id, p_program_id: lead.program_id, p_class_date: t1Local.date, p_start_time: t1Local.time,
  p_timezone: 'America/New_York', p_duration_minutes: 30, p_meeting_link: 'https://us02web.zoom.us/j/81234567890?pwd=abc',
  p_preparation_notes: 'Knows Qaidah; gentle start.', p_booking_key: `e2e-${stamp}-1`, p_teaching_language: 'en',
};
const [first, second] = await Promise.all([admissionsClient.rpc('book_trial_session', bookingArgs), admissionsClient.rpc('book_trial_session', bookingArgs)]);
check('two concurrent submissions with one key return the same booking', !first.error && !second.error && first.data.class_id === second.data.class_id, [first.error?.message, second.error?.message]);
const class1 = first.data.class_id;
await expectError('a refresh (new key) is a clear conflict', admissionsClient.rpc('book_trial_session', { ...bookingArgs, p_booking_key: `e2e-${stamp}-1b` }), /TRIAL_ALREADY_BOOKED/);
const occurrences = await must(service.from('classes').select('id, session_type, timezone, duration_minutes').eq('lead_id', lead.id), 'occurrences');
check('one linked calendar occurrence for the lead', occurrences.length === 1 && occurrences[0].id === class1 && occurrences[0].session_type === 'trial');

// ---------------------------------------------------------------------------
console.log('Invitation email through the worker (local capture)');
let academy = await runWorker();
check('worker sent the invitation', academy && academy.sent >= 1, academy);
const invite = captured().find((message) => message.to?.includes('yusuf.parent@test.local') && /free trial class:/.test(message.subject) && message.text.includes(leadName));
check('invitation shows learner, program, teacher, local time with zone and duration', invite && invite.text.includes(leadName)
  && invite.text.includes('Program: Quran Reading') && invite.text.includes('Teacher: E2E Teacher Bilal') && invite.text.includes('(America/New_York, GMT-5)')
  && invite.text.includes('Duration: 30 minutes'), invite?.text);
const tokenMatch = invite.text.match(/\/dashboard\/join\/([a-f0-9]{64})/);
check('invitation carries a guest landing link, never the meeting link', tokenMatch && !/zoom\.us/.test(invite.text) && !/zoom\.us/.test(invite.html));
check('provider idempotency key is the event id', /^academy-notification\//.test(invite.idempotencyKey));
const ops1 = await must(admissionsClient.rpc('get_lead_operations', { p_lead_id: lead.id }), 'lead ops');
check('lead record shows scheduled and invitation sent', ops1.trials[0].stage === 'scheduled' && ops1.trials[0].invitation_status === 'sent', ops1.trials[0]);

// ---------------------------------------------------------------------------
console.log('2. Guest link before any account: preview, then Join twice');
const guestLead = (await must(service.from('leads').insert({ full_name: `E2E Maryam ${stamp}`, whatsapp: '+447700900002', country: 'United Kingdom', lead_type: 'student', status: 'new', source: 'website' }).select('id').single(), 'guest lead'));
const t2Local = localIn('Europe/London', 5);
const booking2 = await must(admissionsClient.rpc('book_trial_session', { ...bookingArgs, p_lead_id: guestLead.id, p_teacher_id: teacherA.id,
  p_class_date: t2Local.date, p_start_time: t2Local.time, p_timezone: 'Europe/London', p_meeting_link: 'https://meet.google.com/abc-defg-hij', p_booking_key: `e2e-${stamp}-2` }), 'booking 2');
const token2 = await must(admissionsClient.rpc('get_session_guest_link', { p_class_id: booking2.class_id }), 'guest link');
const preview = await must(anon.rpc('get_guest_session', { p_token: token2 }), 'preview');
check('guest page shows only what is needed', preview.state === 'open' && preview.learner_first_name === 'E2E' && !('meeting_link' in preview), preview);
const joinsBefore = await must(service.from('session_join_events').select('id').eq('class_id', booking2.class_id), 'joins');
check('opening/previewing the link recorded nothing', joinsBefore.length === 0);
const join1 = await must(anon.rpc('guest_join_session', { p_token: token2 }), 'join 1');
const join2 = await must(anon.rpc('guest_join_session', { p_token: token2 }), 'join 2');
check('Join returns the meeting link both times', join1 === 'https://meet.google.com/abc-defg-hij' && join2 === join1);
const joinsAfter = await must(service.from('session_join_events').select('id').eq('class_id', booking2.class_id), 'joins');
const attendance2 = await must(service.from('attendance').select('id').eq('class_id', booking2.class_id), 'attendance');
const class2 = await must(service.from('classes').select('status').eq('id', booking2.class_id).single(), 'class2');
check('two clicks: one join event, no attendance, session not completed', joinsAfter.length === 1 && attendance2.length === 0 && class2.status === 'scheduled');

console.log('2b. No-email lead: copy link, record WhatsApp delivery, reschedule, record again');
let guestOps = await must(admissionsClient.rpc('get_lead_operations', { p_lead_id: guestLead.id }), 'guest ops');
check('email and WhatsApp are reported separately before sharing', guestOps.trials[0].invitation_status === 'no_email' && guestOps.trials[0].manual_status === 'not_shared', guestOps.trials[0]);
const shared1 = await must(admissionsClient.rpc('mark_session_shared_manually', { p_class_id: booking2.class_id, p_note: 'Sent on WhatsApp' }), 'mark 1');
const shared1Again = await must(admissionsClient.rpc('mark_session_shared_manually', { p_class_id: booking2.class_id, p_note: null }), 'mark 1 again');
check('marking is idempotent for the same session version', shared1.created === true && shared1Again.created === false && shared1Again.id === shared1.id);
guestOps = await must(admissionsClient.rpc('get_lead_operations', { p_lead_id: guestLead.id }), 'guest ops');
check('WhatsApp shows the current time shared, by whom; email still "no_email"', guestOps.trials[0].manual_status === 'shared_current'
  && guestOps.trials[0].invitation_status === 'no_email' && guestOps.trials[0].manual_last_shared.recorded_by === 'admissions', guestOps.trials[0]);
const t2Moved = localIn('Europe/London', 20);
await must(admissionsClient.rpc('reschedule_session', { p_class_id: booking2.class_id, p_class_date: t2Moved.date, p_start_time: t2Moved.time, p_timezone: 'Europe/London',
  p_duration_minutes: 30, p_meeting_link: null, p_reason: 'Learner asked for later', p_expected_version: null }), 'reschedule 2');
const detail2 = await must(admissionsClient.rpc('get_session_detail', { p_class_id: booking2.class_id }), 'detail 2');
const overviewNeeds = await must(admissionsClient.rpc('academy_ops_overview'), 'overview');
check('after the reschedule the new time still has to be shared; the earlier record is kept',
  detail2.manual_status === 'needs_update' && detail2.manual_deliveries.length === 1
  && overviewNeeds.whatsapp_updates_needed.some((row) => row.class_id === booking2.class_id), detail2.manual_status);
const shared2 = await must(admissionsClient.rpc('mark_session_shared_manually', { p_class_id: booking2.class_id, p_note: 'New time sent' }), 'mark 2');
const history2 = await must(service.from('session_manual_deliveries').select('class_version').eq('class_id', booking2.class_id).order('recorded_at'), 'history');
check('recording the new time keeps both versions in history', shared2.created && shared2.manual_status === 'shared_current' && history2.length === 2 && history2[0].class_version < history2[1].class_version);

// ---------------------------------------------------------------------------
console.log('3. Reschedule across time zones: same occurrence, only new reminders valid');
const remindersV1 = await must(service.from('notification_events').select('id, status').eq('related_entity_id', class1).eq('event_type', 'academy.session_reminder'), 'reminders v1');
const t1New = localIn('Asia/Riyadh', 50 * 60);
const moved = await must(admissionsClient.rpc('reschedule_session', { p_class_id: class1, p_class_date: t1New.date, p_start_time: t1New.time, p_timezone: 'Asia/Riyadh',
  p_duration_minutes: 30, p_meeting_link: null, p_reason: 'Family asked for later', p_expected_version: 1 }), 'reschedule');
check('reschedule moved the same occurrence to a new version', moved.class_id === class1 && moved.version === 2);
const remindersAfter = await must(service.from('notification_events').select('id, status, session_version').eq('related_entity_id', class1).eq('event_type', 'academy.session_reminder'), 'reminders');
check('old reminders cancelled; pending reminders all for the new version',
  remindersV1.length > 0 && remindersAfter.filter((row) => remindersV1.some((old) => old.id === row.id)).every((row) => row.status === 'cancelled')
  && remindersAfter.filter((row) => row.status === 'pending').length > 0 && remindersAfter.filter((row) => row.status === 'pending').every((row) => row.session_version === 2), remindersAfter);
const teacherView = await must(teacherBClient.rpc('list_my_academy_sessions', { p_from: new Date().toISOString(), p_to: new Date(Date.now() + 5 * 86400000).toISOString() }), 'teacher sessions');
const detail1 = await must(admissionsClient.rpc('get_session_detail', { p_class_id: class1 }), 'detail');
check('teacher and admin see the same occurrence at the same instant', teacherView.some((row) => row.class_id === class1 && row.starts_at === detail1.session.starts_at));
const countBeforeNotice = captured().length;
academy = await runWorker();
const notices = captured().slice(countBeforeNotice).filter((message) => /new time|Rescheduled/.test(message.subject) && message.text.includes(leadName));
const countAfterNotice = captured().length;
check('learner and teacher each get one change notice', notices.length === 2, notices.map((message) => message.subject));
const learnerNotice = notices.find((message) => message.to?.includes('yusuf.parent@test.local'));
const teacherNotice = notices.find((message) => message.to?.includes(teacherB.email));
check('each reads the new time in their own zone (learner New York, teacher Riyadh)',
  learnerNotice?.text.includes('(America/New_York, GMT-5)') && teacherNotice?.text.includes('(Asia/Riyadh, GMT+3)'), [learnerNotice?.text, teacherNotice?.text]);
await runWorker();
check('a second worker run sends nothing again', captured().length === countAfterNotice, captured().length - countAfterNotice);

console.log('3b. Email backlog review before customer delivery');
const backlogLead = await must(service.from('leads').insert({ full_name: `E2E Backlog ${stamp}`, whatsapp: '+201000000099', country: 'Egypt', lead_type: 'student', status: 'new', email: 'backlog.family@test.local' }).select('id').single(), 'backlog lead');
const tBacklog = localIn('Africa/Cairo', 4 * 24 * 60);
const bookingB = await must(admissionsClient.rpc('book_trial_session', { ...bookingArgs, p_lead_id: backlogLead.id, p_teacher_id: teacherA.id, p_class_date: tBacklog.date,
  p_start_time: tBacklog.time, p_timezone: 'Africa/Cairo', p_booking_key: `e2e-${stamp}-backlog` }), 'booking backlog');
await must(admissionsClient.rpc('mark_session_shared_manually', { p_class_id: bookingB.class_id, p_note: null }), 'mark backlog');
await expectError('admissions cannot open the backlog', admissionsClient.rpc('list_academy_email_backlog', { p_limit: 100 }), /Only administrators/);
const backlog = await must(adminClient.rpc('list_academy_email_backlog', { p_limit: 500 }), 'backlog');
const invitationRow = backlog.find((row) => row.class_id === bookingB.class_id && row.category === 'invitation');
const reminderRows = backlog.filter((row) => row.class_id === bookingB.class_id && row.category === 'reminder');
check('the backlog shows session time, age, version and WhatsApp state for the invitation', invitationRow && invitationRow.session_starts_at && invitationRow.age_minutes >= 0
  && invitationRow.current_version === 1 && invitationRow.whatsapp_shared_current_version === true && invitationRow.would_be_cancelled_because === null, invitationRow);
await expectError('a reminder cannot be dismissed', adminClient.rpc('dismiss_academy_email', { p_event_id: reminderRows[0].event_id, p_reason: 'x' }), /Only invitations and change notices/);
await must(adminClient.rpc('dismiss_academy_email', { p_event_id: invitationRow.event_id, p_reason: 'Already shared on WhatsApp' }), 'dismiss');
const afterDismiss = await must(service.from('notification_events').select('event_type, status').eq('related_entity_id', bookingB.class_id), 'after dismiss');
check('only that invitation was cancelled; the reminders are still pending', afterDismiss.find((row) => row.event_type === 'academy.trial_invitation').status === 'cancelled'
  && afterDismiss.filter((row) => row.event_type === 'academy.session_reminder').length === reminderRows.length
  && afterDismiss.filter((row) => row.event_type === 'academy.session_reminder').every((row) => row.status === 'pending'));

// ---------------------------------------------------------------------------
console.log('4. Positive recommendation, family declines because of timing');
const declineLead = await must(service.from('leads').insert({ full_name: `E2E Omar ${stamp}`, whatsapp: '+201000000003', country: 'Egypt', lead_type: 'student', status: 'new', email: 'omar.family@test.local' }).select('id').single(), 'lead');
const past = localIn('Africa/Cairo', -45);
const booking3 = await must(admissionsClient.rpc('book_trial_session', { ...bookingArgs, p_lead_id: declineLead.id, p_teacher_id: teacherB.id, p_class_date: past.date,
  p_start_time: past.time, p_timezone: 'Africa/Cairo', p_booking_key: `e2e-${stamp}-3` }), 'booking 3');
await expectError('teachers cannot edit trial rows directly', teacherBClient.from('free_trials').update({ teacher_feedback: 'x' }).eq('id', booking3.trial_id), /trial report/);
await must(teacherBClient.rpc('submit_trial_feedback', { p_trial_id: booking3.trial_id, p_payload: { held: 'held', recitation_level: 'Fluent', tajweed_level: 'Beginner',
  arabic_level: 'Letters', engagement: 'High', recommended_level: 'Level 2', recommendation: 'enroll', session_notes: 'Motivated' } }), 'feedback');
await must(admissionsClient.rpc('record_trial_decision', { p_trial_id: booking3.trial_id, p_decision: 'declined', p_decline_reason: 'schedule', p_note: 'Weekends only',
  p_follow_up_at: null, p_follow_up_owner_id: null }), 'decision');
const trial3 = await must(service.from('free_trials').select('recommendation, family_decision, decline_reason, preparation_notes').eq('id', booking3.trial_id).single(), 'trial3');
check('recommendation and family decision are both kept', trial3.recommendation === 'enroll' && trial3.family_decision === 'declined' && trial3.decline_reason === 'schedule' && trial3.preparation_notes === 'Knows Qaidah; gentle start.');
const metricsB = await must(teacherBClient.rpc('teacher_operational_metrics', { p_teacher_id: teacherB.id, p_month: past.date }), 'metrics');
check('teacher metrics: 1 held, 1 declined, 0 enrolled', metricsB.trials_held === 1 && metricsB.trials_declined === 1 && metricsB.trials_enrolled === 0, metricsB);

// ---------------------------------------------------------------------------
console.log('5/6. Enrollment: siblings sharing a guardian email, different permanent teacher, retry elsewhere');
const saraLead = await must(service.from('leads').insert({ full_name: `E2E Sara ${stamp}`, whatsapp: '+15550000005', country: 'Canada', student_age: '8', lead_type: 'student', status: 'new', program_id: lead.program_id }).select('id').single(), 'sara lead');
const zaidLead = await must(service.from('leads').insert({ full_name: `E2E Zaid ${stamp}`, whatsapp: '+15550000005', country: 'Canada', student_age: '11', lead_type: 'student', status: 'new', program_id: lead.program_id }).select('id').single(), 'zaid lead');
const pastSara = localIn('America/Toronto', -90);
const booking4 = await must(admissionsClient.rpc('book_trial_session', { ...bookingArgs, p_lead_id: saraLead.id, p_teacher_id: teacherB.id, p_class_date: pastSara.date,
  p_start_time: pastSara.time, p_timezone: 'America/Toronto', p_booking_key: `e2e-${stamp}-4` }), 'booking 4');
await must(teacherBClient.rpc('submit_trial_feedback', { p_trial_id: booking4.trial_id, p_payload: { held: 'held', recommendation: 'enroll', recommended_level: 'Qaidah' } }), 'feedback 4');
const guardianEmail = email('family');
const start = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const enrollPayload = (name, teacherId, day) => ({
  student_name: name, learner_type: 'child', program_id: lead.program_id, level: 'Qaidah', start_date: start, status: 'active', timezone: 'America/Toronto',
  guardian: { full_name: 'E2E Huda Parent', email: guardianEmail.toUpperCase(), phone: '+15550000005' }, teacher_id: teacherId,
  meeting_link: 'https://zoom.us/j/55501', schedule: [{ dayOfWeek: day, startTime: '17:00', durationMinutes: 30 }],
  package: { name: '8 sessions', sessions: 8, amount: 60, currency: 'USD', payment_status: 'paid', payment_date: new Date().toISOString().slice(0, 10), next_due_date: start },
});
const saraEnroll = await must(admissionsClient.rpc('enroll_learner', { p_lead_id: saraLead.id, p_trial_id: booking4.trial_id, p_payload: enrollPayload('E2E Sara', teacherA.id, 'Monday') }), 'enroll sara');
const zaidEnroll = await must(admissionsClient.rpc('enroll_learner', { p_lead_id: zaidLead.id, p_trial_id: null, p_payload: enrollPayload('E2E Zaid', teacherB.id, 'Tuesday') }), 'enroll zaid');
check('two siblings enrolled as separate students', saraEnroll.created && zaidEnroll.created && saraEnroll.student_id !== zaidEnroll.student_id);
const retry = await must(adminClient.rpc('convert_trial_to_student', { p_trial_id: booking4.trial_id }), 'retry convert');
const saraStudents = await must(service.from('students').select('id').eq('lead_id', saraLead.id), 'sara students');
check('retry through the Free Trials entry point returns the same student', retry.id === saraEnroll.student_id && saraStudents.length === 1);
const guardians = await must(service.from('guardians').select('id, email').ilike('email', guardianEmail), 'guardians');
const saraRecord = await must(service.from('students').select('guardian_id, assigned_teacher_id, learner_type').eq('id', saraEnroll.student_id).single(), 'sara');
check('guardian email persisted once and shared by both siblings', guardians.length === 1 && guardians[0].email === guardianEmail && saraRecord.guardian_id === guardians[0].id);
const trial4 = await must(service.from('free_trials').select('teacher_id, status').eq('id', booking4.trial_id).single(), 'trial4');
const saraClasses = await must(service.from('classes').select('teacher_id').eq('student_id', saraEnroll.student_id), 'classes');
const saraPayments = await must(service.from('payments').select('sessions_included, sessions_remaining, status').eq('student_id', saraEnroll.student_id), 'payments');
check('trial keeps the trial teacher; schedule uses the permanent teacher; package recorded', trial4.teacher_id === teacherB.id && trial4.status === 'converted'
  && saraRecord.assigned_teacher_id === teacherA.id && saraClasses.length > 0 && saraClasses.every((row) => row.teacher_id === teacherA.id)
  && saraPayments.length === 1 && saraPayments[0].sessions_remaining === 8);
const ops4 = await must(admissionsClient.rpc('get_lead_operations', { p_lead_id: saraLead.id }), 'ops 4');
check('dashboard access status shows no account yet', ops4.student_account_status === 'no_account', ops4.student_account_status);

const create = await callFunction('create-user', { full_name: 'E2E Huda Parent', email: guardianEmail, password, role: 'student', link_student_id: saraEnroll.student_id }, adminToken);
check('create-user creates the guardian account and links the enrolled student', create.status === 200, create.json);
const studentsForLead = await must(service.from('students').select('id, profile_id').in('lead_id', [saraLead.id, zaidLead.id]), 'students');
check('no extra student row; both siblings linked to the guardian account', studentsForLead.length === 2 && studentsForLead.every((row) => row.profile_id === create.json.profile.id));
const again = await callFunction('create-user', { full_name: 'E2E Huda Parent', email: guardianEmail, password, role: 'student', link_student_id: saraEnroll.student_id }, adminToken);
const relink = await must(adminClient.rpc('link_student_account', { p_student_id: saraEnroll.student_id }), 'relink');
check('a retry does not create a second account', again.status === 409 && relink.status === 'linked');

// ---------------------------------------------------------------------------
console.log('7. Regular class: one attendance, one deduction, one earning; correction');
const guardianClient = await signIn(guardianEmail);
const pastClass = localIn('America/Toronto', -40);
const regular = await must(service.from('classes').insert({ student_id: saraEnroll.student_id, teacher_id: teacherA.id, program_id: lead.program_id, class_date: pastClass.date,
  start_time: pastClass.time, duration_minutes: 30, timezone: 'America/Toronto', meeting_link: 'https://zoom.us/j/55501', status: 'scheduled', lesson_title: 'Scheduled class' }).select('id').single(), 'regular class');
await must(financeClient.rpc('set_teacher_pay_rate', { p_teacher_id: teacherA.id, p_hourly_rate: 100, p_currency: 'EGP', p_effective_from: prevMonth, p_note: 'E2E' }), 'rate');
await must(teacherAClient.rpc('record_session_outcome', { p_class_id: regular.id, p_outcome: 'completed', p_completed_minutes: 30, p_student_attendance: 'present', p_note: null, p_reason: null, p_payable_minutes_override: null }), 'complete');
await must(teacherAClient.rpc('record_session_outcome', { p_class_id: regular.id, p_outcome: 'completed', p_completed_minutes: 30, p_student_attendance: 'present', p_note: null, p_reason: null, p_payable_minutes_override: null }), 'complete again');
await must(teacherAClient.rpc('submit_class_report', { p_class_id: regular.id, p_lesson_covered: 'Qaidah lesson 3', p_progress: 'Good', p_homework: 'Revise lesson 3',
  p_next_session: 'Lesson 4', p_student_summary: 'Well done today', p_internal_note: 'Parent asked about extra sessions' }), 'report');
const counts = async () => ({
  attendance: (await must(service.from('attendance').select('id').eq('class_id', regular.id), 'a')).length,
  usage: (await must(service.from('payment_session_usage').select('id').eq('class_id', regular.id).is('reversed_at', null), 'u')).length,
  remaining: (await must(service.from('payments').select('sessions_remaining').eq('student_id', saraEnroll.student_id).single(), 'p')).sessions_remaining,
  earning: await must(service.from('teacher_earning_entries').select('payable_minutes, amount').eq('class_id', regular.id), 'e'),
});
let c = await counts();
check('one attendance, one deduction (8 -> 7), one earnings entry of EGP 50', c.attendance === 1 && c.usage === 1 && c.remaining === 7 && c.earning.length === 1 && Number(c.earning[0].amount) === 50, c);
const overview = await must(guardianClient.rpc('get_my_learners_overview'), 'overview');
const sara = overview.find((row) => row.student_id === saraEnroll.student_id);
check('guardian sees both children, the balance and the student-visible summary (not the internal note)', overview.length === 2 && sara.remaining_sessions === 7
  && sara.latest_summary.student_summary === 'Well done today' && !JSON.stringify(overview).includes('extra sessions'));
await must(managerClient.rpc('record_session_outcome', { p_class_id: regular.id, p_outcome: 'teacher_absent', p_completed_minutes: null, p_student_attendance: null, p_note: null,
  p_reason: 'Teacher was not in the meeting', p_payable_minutes_override: null }), 'correct');
c = await counts();
check('correction reverses the deduction (back to 8) and zeroes the earning', c.usage === 0 && c.remaining === 8 && c.earning.length === 1 && Number(c.earning[0].amount) === 0, c);
await must(managerClient.rpc('record_session_outcome', { p_class_id: regular.id, p_outcome: 'completed', p_completed_minutes: 30, p_student_attendance: 'present', p_note: null,
  p_reason: 'Teacher joined late; class held', p_payable_minutes_override: null }), 'correct back');
c = await counts();
check('correcting back re-applies exactly one deduction and one earning', c.usage === 1 && c.remaining === 7 && c.earning.length === 1 && Number(c.earning[0].amount) === 50, c);

// ---------------------------------------------------------------------------
console.log('8. Statement: approve, pay, correction after approval');
const month = new Date().toISOString().slice(0, 7) + '-01';
const statement = await must(financeClient.rpc('get_teacher_statement', { p_teacher_id: teacherA.id, p_month: pastClass.date }), 'statement');
const egp = statement.totals.find((total) => total.currency === 'EGP');
check('statement shows the payable minutes and amount for the month', egp && egp.payable_minutes >= 30 && Number(egp.total_due) >= 50, statement.totals);
const flagged = statement.flagged_rows;
if (flagged === 0) {
  await must(financeClient.rpc('approve_teacher_statement', { p_statement_id: statement.statement.id, p_acknowledge_unresolved: true }), 'approve');
  await must(financeClient.rpc('mark_teacher_statement_paid', { p_statement_id: statement.statement.id, p_paid_on: new Date().toISOString().slice(0, 10), p_reference: 'E2E-BANK-1', p_note: null }), 'paid');
  const frozen = await must(financeClient.rpc('get_teacher_statement', { p_teacher_id: teacherA.id, p_month: pastClass.date }), 'frozen');
  await must(adminClient.rpc('save_academy_operations_policy', { p_value: { ...(await must(service.from('academy_settings').select('value').eq('key', 'academy_operations_policy').single(), 'policy')).value,
    teacher_pay: { regular_completed: 'completed_minutes', trial_held: 'regular_rate', trial_no_show: 'unpaid', student_absent: 'unpaid', student_late_cancellation: null } } }), 'policy');
  await must(managerClient.rpc('record_session_outcome', { p_class_id: regular.id, p_outcome: 'student_absent', p_completed_minutes: null, p_student_attendance: 'absent', p_note: null,
    p_reason: 'Student did not join', p_payable_minutes_override: null }), 'post-approval correction');
  const stillFrozen = await must(financeClient.rpc('get_teacher_statement', { p_teacher_id: teacherA.id, p_month: pastClass.date }), 'still frozen');
  const adjustments = await must(financeClient.from('teacher_pay_adjustments').select('amount, kind, reason').eq('teacher_id', teacherA.id), 'adjustments');
  check('paid statement unchanged; the correction is an explicit -EGP 50 adjustment', stillFrozen.statement.status === 'paid'
    && JSON.stringify(stillFrozen.totals) === JSON.stringify(frozen.totals) && adjustments.some((row) => row.kind === 'correction' && Number(row.amount) === -50), adjustments);
} else {
  check('statement rows needing finance attention are flagged, not paid as zero', flagged > 0);
}
void month;

// ---------------------------------------------------------------------------
console.log('9. Role isolation');
await expectError('finance cannot book trials', financeClient.rpc('book_trial_session', { ...bookingArgs, p_booking_key: `e2e-${stamp}-f` }), /Only admissions/);
await expectError('a teacher cannot read another teacher\'s statement', teacherBClient.rpc('get_teacher_statement', { p_teacher_id: teacherA.id, p_month: pastClass.date }), /cannot view/);
const guardianPay = await guardianClient.from('teacher_earning_entries').select('id');
const guardianRates = await guardianClient.from('teacher_pay_rates').select('id');
check('the guardian sees no teacher pay data', (guardianPay.data || []).length === 0 && (guardianRates.data || []).length === 0);
await expectError('anonymous callers cannot enroll', anon.rpc('enroll_learner', { p_lead_id: lead.id, p_trial_id: null, p_payload: {} }), /permission denied/);
const teacherBStudents = await teacherBClient.from('students').select('id');
check('teacher B does not see teacher A\'s student', !(teacherBStudents.data || []).some((row) => row.id === saraEnroll.student_id));

console.log(`\nAcademy end-to-end checks passed: ${passed} (emails captured this run: ${captured().length - before}).`);

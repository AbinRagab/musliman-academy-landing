/* global console */
// Booking through the real API on a LOCAL Supabase stack, as signed-in staff:
// simultaneous requests for one teacher and time, for one learner with two
// teachers, a retried request, and the timetable showing each booking once.
//
//   LOCAL_SUPABASE_URL=http://127.0.0.1:<port> LOCAL_SUPABASE_ANON_KEY=... \
//   LOCAL_SUPABASE_SERVICE_ROLE_KEY=... node scripts/test-timetable-booking.mjs
import { addDays, localClients, must, nextSunday, seedTimetableFixtures, signIn, zonedInstant } from './timetable-local-fixtures.mjs';

const env = localClients();
let passed = 0;
function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

const fixtures = await seedTimetableFixtures(env);
const stamp = Date.now().toString(36);
// A Sunday 5-34 weeks out, different on each run, keeps these bookings away from
// the demo week and from earlier runs on the same local database.
const day = addDays(nextSunday(), 7 * (5 + (Math.floor(Date.now() / 1000) % 30)));

async function newLead(name) {
  const row = await must(env.service.from('leads').insert({
    full_name: `${name} ${stamp}`, program_id: fixtures.programs.quran, program_name: 'Quran Reading', source: 'website', form_type: 'free_trial',
    lead_type: 'student', status: 'new', teaching_language: 'en', timezone: 'Africa/Cairo',
  }).select('id').single(), name);
  return row.id;
}

const trialArgs = (leadId, key, time = '19:00', teacherId = fixtures.teachers.amina.id) => ({
  p_lead_id: leadId, p_teacher_id: teacherId, p_program_id: fixtures.programs.quran, p_class_date: day, p_start_time: time,
  p_timezone: 'Africa/Cairo', p_duration_minutes: 30, p_meeting_link: null, p_preparation_notes: null, p_booking_key: key, p_teaching_language: 'en',
});

console.log('Two staff members book the same teacher and time at once');
const [staffA, staffB] = await Promise.all([signIn(env, 'sara.admissions@demo.test'), signIn(env, 'ops.admin@demo.test')]);
const [leadA, leadB] = await Promise.all([newLead('Race Lead A'), newLead('Race Lead B')]);
const race = await Promise.all([
  staffA.rpc('book_trial_session', trialArgs(leadA, `race-a-${stamp}`)),
  staffB.rpc('book_trial_session', trialArgs(leadB, `race-b-${stamp}`)),
]);
const winners = race.filter((item) => !item.error);
const losers = race.filter((item) => item.error);
check('exactly one booking succeeds', winners.length === 1, race.map((item) => item.error?.message || 'ok'));
check('the other gets a clear conflict message', /TEACHER_CONFLICT/.test(losers[0]?.error?.message || ''), losers[0]?.error?.message);
const amina = await must(env.service.from('classes').select('id').eq('teacher_id', fixtures.teachers.amina.id).eq('class_date', day).eq('start_time', '19:00:00').in('status', ['scheduled', 'rescheduled']), 'classes');
check('only one session exists at that time', amina.length === 1, amina.length);

const alternatives = await must(staffB.rpc('find_available_slots', {
  p_teacher_id: fixtures.teachers.amina.id, p_from: `${day}T00:00:00+02:00`, p_to: `${addDays(day, 1)}T00:00:00+02:00`, p_duration_minutes: 30, p_lead_id: leadB,
}), 'alternatives');
const offered = alternatives.slots.map((slot) => new Date(slot.starts_at).toISOString());
check('refreshed alternatives no longer offer the taken time', !offered.includes(new Date(`${day}T19:00:00+02:00`).toISOString()) && offered.length > 0);

console.log('A retried request (same booking key) returns the same booking');
const winnerId = winners[0].data.class_id;
const winnerIsA = winners[0] === race[0];
const retry = await Promise.all([1, 2, 3].map(() => (winnerIsA ? staffA : staffB).rpc('book_trial_session',
  trialArgs(winnerIsA ? leadA : leadB, winnerIsA ? `race-a-${stamp}` : `race-b-${stamp}`))));
check('a retry by the winner returns the same session', retry.every((item) => !item.error && item.data.class_id === winnerId), retry.map((item) => item.error?.message || item.data.class_id));

console.log('One learner, two teachers, the same time');
const manager = await signIn(env, 'omar.manager@demo.test');
const managerB = await signIn(env, 'omar.manager@demo.test');
const student = await must(env.service.from('students').insert({
  student_name: `Two Teachers ${stamp}`, program_id: fixtures.programs.quran, status: 'active', learner_type: 'adult', timezone: 'Africa/Cairo', teaching_language: 'en',
}).select('id').single(), 'student');
const regularArgs = (teacherId, key, time, zone = 'Africa/Cairo') => ({
  p_student_id: student.id, p_teacher_id: teacherId, p_program_id: fixtures.programs.quran, p_teaching_language: 'en', p_class_date: day,
  p_start_time: time, p_timezone: zone, p_duration_minutes: 30, p_meeting_link: null, p_booking_key: key,
});
// One instant, written in each teacher's zone (17:30 Cairo is inside both teachers' hours
// whichever side of a clock change the test week falls on).
const sameInstant = zonedInstant(day, '17:30', 'Africa/Cairo');
const londonTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(sameInstant);
const cairoTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(sameInstant);
const both = await Promise.all([
  manager.rpc('book_regular_session', regularArgs(fixtures.teachers.amina.id, `two-a-${stamp}`, cairoTime)),
  managerB.rpc('book_regular_session', regularArgs(fixtures.teachers.yusuf.id, `two-b-${stamp}`, londonTime, 'Europe/London')),
]);
check('the learner is booked with only one of the two teachers', both.filter((item) => !item.error).length === 1, both.map((item) => item.error?.message || 'ok'));
check('the refused one names the learner conflict', both.some((item) => /STUDENT_CONFLICT/.test(item.error?.message || '')));

console.log('The winning trial is on the timetable once, in each view');
const from = `${addDays(day, -1)}T22:00:00Z`;
const to = `${addDays(day, 6)}T22:00:00Z`;
const count = async (args) => (await must(staffA.rpc('list_timetable', { p_from: from, p_to: to, ...args }), 'timetable')).filter((row) => row.class_id === winnerId).length;
const winnerLead = winners[0] === race[0] ? leadA : leadB;
check('academy view', await count({}) === 1);
check('teacher view', await count({ p_teacher_id: fixtures.teachers.amina.id }) === 1);
check('lead view', await count({ p_lead_id: winnerLead }) === 1);

console.log('Teacher and anonymous access');
const teacherClient = await signIn(env, 'amina.hassan@demo.test');
const own = await must(teacherClient.rpc('list_timetable', { p_from: from, p_to: to }), 'teacher timetable');
check('a teacher sees only their own appointments', own.length > 0 && own.every((row) => row.teacher_id === fixtures.teachers.amina.id));
const denied = await teacherClient.rpc('find_available_slots', { p_teacher_id: fixtures.teachers.yusuf.id, p_from: from, p_to: to, p_duration_minutes: 30 });
check('a teacher cannot search booking slots', Boolean(denied.error));
const { createClient } = await import('@supabase/supabase-js');
const anon = createClient(env.url, env.anonKey, env.options);
const anonymous = await anon.rpc('list_timetable', { p_from: from, p_to: to });
check('anonymous callers cannot read the timetable', Boolean(anonymous.error));

console.log(`Timetable booking checks passed: ${passed}.`);

/* global process */
// Synthetic academy data for the timetable tests on a LOCAL Supabase stack.
// Every person here is fictional (@demo.test addresses). Creating it twice is
// safe: accounts are looked up by email and bookings use fixed booking keys.
// Refuses any URL that is not localhost.
import { createClient } from '@supabase/supabase-js';

export const password = 'local-test-password-1';
export const ACADEMY_ZONE = 'Africa/Cairo';

export function localClients() {
  const url = process.env.LOCAL_SUPABASE_URL || '';
  const anonKey = process.env.LOCAL_SUPABASE_ANON_KEY || '';
  const serviceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY || '';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url) || !anonKey || !serviceKey) {
    throw new Error('Set LOCAL_SUPABASE_URL (http://127.0.0.1:<port>), LOCAL_SUPABASE_ANON_KEY and LOCAL_SUPABASE_SERVICE_ROLE_KEY for a local stack.');
  }
  const options = { auth: { autoRefreshToken: false, persistSession: false } };
  return { url, anonKey, service: createClient(url, serviceKey, options), options };
}

export async function must(promise, label) {
  const { data, error } = await promise;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
}

export async function signIn({ url, anonKey, options }, email) {
  const client = createClient(url, anonKey, options);
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign in ${email}: ${error.message}`);
  return client;
}

async function account(service, email, fullName, role) {
  const { data: existing } = await service.from('profiles').select('id').eq('email', email).maybeSingle();
  if (existing) return existing.id;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`create ${email}: ${error.message}`);
  await must(service.from('profiles').insert({ id: data.user.id, full_name: fullName, email, role, status: 'active' }), `profile ${email}`);
  return data.user.id;
}

// Local wall-clock date (YYYY-MM-DD) of an instant in a zone.
export function localDate(instant, zone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

// The instant at which `zone` shows `date` `time` (two refinements settle any clock change).
export function zonedInstant(date, time, zone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offset = (instant) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(instant).map((part) => [part.type, part.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(instant.getTime() / 60000) * 60000;
  };
  let guess = new Date(wall - offset(new Date(wall)));
  for (let i = 0; i < 2; i += 1) guess = new Date(wall - offset(guess));
  return guess;
}

export function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// The next Sunday at least `minDays` ahead (academy calendar).
export function nextSunday(minDays = 2) {
  const start = addDays(localDate(new Date(), ACADEMY_ZONE), minDays);
  const [y, m, d] = start.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(start, (7 - dow) % 7);
}

export async function seedTimetableFixtures(env) {
  const { service } = env;
  const programs = await must(service.from('programs').select('id, slug, name'), 'programs');
  const program = (slug) => programs.find((row) => row.slug === slug).id;
  const quran = program('quran-reading');
  const islamic = program('islamic-studies');

  const staff = {
    admin: await account(service, 'ops.admin@demo.test', 'Nadia Admin', 'admin'),
    admissions: await account(service, 'sara.admissions@demo.test', 'Sara Admissions', 'admissions'),
    manager: await account(service, 'omar.manager@demo.test', 'Omar Academic Manager', 'academic_manager'),
  };

  const teacherSpecs = [
    { key: 'amina', name: 'Amina Hassan', email: 'amina.hassan@demo.test', zone: 'Africa/Cairo', status: 'active',
      qualifications: [[quran, 'en'], [quran, 'ar'], [islamic, 'ar']],
      hours: [0, 1, 2, 3, 4].flatMap((weekday) => [{ weekday, start_time: '16:00', end_time: '20:00' }]).concat([{ weekday: 0, start_time: '09:00', end_time: '12:00' }]) },
    { key: 'yusuf', name: 'Yusuf Karim', email: 'yusuf.karim@demo.test', zone: 'Europe/London', status: 'active',
      qualifications: [[quran, 'en'], [islamic, 'en']],
      hours: [0, 1, 3].map((weekday) => ({ weekday, start_time: '14:00', end_time: '18:00' })) },
    { key: 'bilal', name: 'Bilal Saeed', email: 'bilal.saeed@demo.test', zone: 'Asia/Riyadh', status: 'active',
      qualifications: [[quran, 'ar']], hours: [0, 1, 2].map((weekday) => ({ weekday, start_time: '15:00', end_time: '21:00' })) },
    { key: 'hana', name: 'Hana Ali', email: 'hana.ali@demo.test', zone: 'America/New_York', status: 'active',
      qualifications: [[quran, 'en']], hours: [] },
    { key: 'zaid', name: 'Zaid Former', email: 'zaid.former@demo.test', zone: 'Africa/Cairo', status: 'inactive',
      qualifications: [[quran, 'en']], hours: [0].map((weekday) => ({ weekday, start_time: '16:00', end_time: '20:00' })) },
  ];

  const teachers = {};
  for (const spec of teacherSpecs) {
    const profileId = await account(service, spec.email, spec.name, 'teacher');
    let { data: row } = await service.from('teachers').select('id').eq('profile_id', profileId).maybeSingle();
    if (!row) {
      row = await must(service.from('teachers').insert({ profile_id: profileId, full_name: spec.name, status: spec.status, timezone: spec.zone,
        specialization: 'Quran', languages: ['English', 'Arabic'] }).select('id').single(), `teacher ${spec.name}`);
    }
    teachers[spec.key] = { id: row.id, profileId, ...spec };
  }

  const manager = await signIn(env, 'omar.manager@demo.test');
  for (const spec of Object.values(teachers)) {
    if (spec.hours.length) await must(manager.rpc('save_teacher_weekly_availability', { p_teacher_id: spec.id, p_timezone: spec.zone, p_windows: spec.hours }), `hours ${spec.name}`);
    await must(manager.rpc('save_teacher_qualifications', { p_teacher_id: spec.id, p_items: spec.qualifications.map(([program_id, language_code]) => ({ program_id, language_code })) }), `qualifications ${spec.name}`);
  }

  async function lead(fullName, extra) {
    const { data: existing } = await service.from('leads').select('id').eq('full_name', fullName).maybeSingle();
    if (existing) return existing.id;
    const row = await must(service.from('leads').insert({ full_name: fullName, whatsapp: '+447700900123', country: 'United Kingdom', program_id: quran,
      program_name: 'Quran Reading', source: 'website', form_type: 'free_trial', lead_type: 'student', status: 'new', ...extra }).select('id').single(), `lead ${fullName}`);
    return row.id;
  }

  const leads = {
    maryam: await lead('Maryam Siddiqui', { email: 'maryam.family@demo.test', teaching_language: 'en', timezone: 'Europe/London', preferred_time: 'Sunday afternoons' }),
    khadija: await lead('Khadija Rahman', { email: 'khadija.family@demo.test', teaching_language: 'en', timezone: 'Africa/Cairo' }),
    idris: await lead('Idris Mensah', { email: 'idris.family@demo.test', teaching_language: 'en', timezone: 'Africa/Cairo' }),
    fatima: await lead('Fatima Zahra', { email: 'fatima.family@demo.test', teaching_language: 'en', timezone: 'Europe/London' }),
    noor: await lead('Noor Haddad', { email: 'noor.family@demo.test', teaching_language: 'en', timezone: 'Europe/London' }),
  };

  // These tests check the enforced rules; the prepare-mode checks switch modes themselves.
  const adminClient = await signIn(env, 'ops.admin@demo.test');
  await must(adminClient.rpc('set_scheduling_mode', { p_mode: 'enforced', p_note: 'Local test fixtures', p_acknowledge_open_items: true }), 'enforce rules');

  let { data: student } = await service.from('students').select('id').eq('student_name', 'Ibrahim Noor').maybeSingle();
  if (!student) {
    student = await must(service.from('students').insert({ student_name: 'Ibrahim Noor', program_id: quran, status: 'active', learner_type: 'adult',
      timezone: 'Africa/Cairo', teaching_language: 'en', email: 'ibrahim@demo.test' }).select('id').single(), 'student');
  }

  // Next Sunday: Amina has a trial 17:00-17:30 and a regular session 18:00-18:30 (Cairo).
  // Booking keys carry the date: once the demo Sunday moves on, the fixtures book it again.
  const sunday = nextSunday();
  const admissions = await signIn(env, 'sara.admissions@demo.test');
  // A fixture lead keeps one upcoming trial: release the one left on an earlier demo Sunday.
  for (const leadId of [leads.khadija, leads.idris]) {
    const stale = await must(service.from('classes').select('id').eq('lead_id', leadId).in('status', ['scheduled', 'rescheduled']).neq('class_date', sunday), 'earlier fixture trials');
    for (const row of stale) await must(manager.rpc('cancel_session', { p_class_id: row.id, p_kind: 'academy', p_reason: 'Fixture moved to the next demo Sunday' }), 'release earlier fixture trial');
  }
  const trial = await must(admissions.rpc('book_trial_session', {
    p_lead_id: leads.khadija, p_teacher_id: teachers.amina.id, p_program_id: quran, p_class_date: sunday, p_start_time: '17:00',
    p_timezone: 'Africa/Cairo', p_duration_minutes: 30, p_meeting_link: 'https://zoom.us/j/1000000001', p_preparation_notes: null,
    p_booking_key: `demo-khadija-trial-${sunday}`, p_teaching_language: 'en',
  }), 'existing trial');
  const regular = await must(manager.rpc('book_regular_session', {
    p_student_id: student.id, p_teacher_id: teachers.amina.id, p_program_id: quran, p_teaching_language: 'en', p_class_date: sunday,
    p_start_time: '18:00', p_timezone: 'Africa/Cairo', p_duration_minutes: 30, p_meeting_link: 'https://zoom.us/j/1000000002', p_booking_key: `demo-ibrahim-regular-${sunday}`,
  }), 'existing regular session');
  // Bilal teaches at the same time as Amina's trial: two teachers, one time.
  await must(manager.rpc('book_regular_session', {
    p_student_id: student.id, p_teacher_id: teachers.bilal.id, p_program_id: quran, p_teaching_language: 'ar', p_class_date: sunday,
    p_start_time: '16:00', p_timezone: 'Africa/Cairo', p_duration_minutes: 30, p_meeting_link: null, p_booking_key: `demo-ibrahim-bilal-${sunday}`,
  }), 'parallel session');
  await must(admissions.rpc('book_trial_session', {
    p_lead_id: leads.idris, p_teacher_id: teachers.yusuf.id, p_program_id: quran, p_class_date: sunday, p_start_time: '15:00',
    p_timezone: 'Europe/London', p_duration_minutes: 30, p_meeting_link: null, p_preparation_notes: null,
    p_booking_key: `demo-idris-trial-${sunday}`, p_teaching_language: 'en',
  }), 'parallel trial');

  return { staff, teachers, leads, studentId: student.id, programs: { quran, islamic }, sunday, trialClassId: trial.class_id, regularClassId: regular.class_id };
}

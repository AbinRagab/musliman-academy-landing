-- Timetable, availability and qualified-teacher booking: the scheduling rules
-- shared by slot search and every booking entry point.
-- Run only against a disposable LOCAL database with `npm run test:db`.
--
-- Dates are placed on the next Sundays/Mondays at least three days ahead, in
-- Cairo time (Africa/Cairo has no clock change in December-March); the
-- daylight-saving checks use fixed dates in March 2027.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

insert into auth.users (id, email) values
  ('e1000000-0000-4000-8000-000000000002', 'tt-admissions@test.local'),
  ('e1000000-0000-4000-8000-000000000004', 'tt-manager@test.local'),
  ('e1000000-0000-4000-8000-000000000011', 'tt-amal@test.local'),
  ('e1000000-0000-4000-8000-000000000012', 'tt-bilal@test.local'),
  ('e1000000-0000-4000-8000-000000000013', 'tt-caro@test.local'),
  ('e1000000-0000-4000-8000-000000000014', 'tt-dina@test.local'),
  ('e1000000-0000-4000-8000-000000000015', 'tt-ehsan@test.local'),
  ('e1000000-0000-4000-8000-000000000016', 'tt-nyla@test.local'),
  ('e1000000-0000-4000-8000-000000000017', 'tt-layla@test.local'),
  ('e1000000-0000-4000-8000-000000000031', 'tt-student@test.local');

insert into public.profiles (id, full_name, email, role, status) values
  ('e1000000-0000-4000-8000-000000000002', 'TT Admissions', 'tt-admissions@test.local', 'admissions', 'active'),
  ('e1000000-0000-4000-8000-000000000004', 'TT Manager', 'tt-manager@test.local', 'academic_manager', 'active'),
  ('e1000000-0000-4000-8000-000000000011', 'Amal Teacher', 'tt-amal@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000012', 'Bilal Teacher', 'tt-bilal@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000013', 'Caro Teacher', 'tt-caro@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000014', 'Dina Teacher', 'tt-dina@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000015', 'Ehsan Teacher', 'tt-ehsan@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000016', 'Nyla Teacher', 'tt-nyla@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000017', 'Layla Teacher', 'tt-layla@test.local', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000031', 'TT Student One', 'tt-student@test.local', 'student', 'active');

-- Amal: Quran in English and Arabic, Islamic Studies in Arabic only (Cairo).
-- Bilal: Quran in Arabic (Riyadh). Caro: inactive. Dina: Quran in English,
-- hours never configured. Ehsan: Islamic Studies in English.
-- Nyla (New York) and Layla (Los Angeles): daylight-saving checks.
insert into public.teachers (id, profile_id, full_name, status, timezone, specialization, languages) values
  ('e2000000-0000-4000-8000-000000000011', 'e1000000-0000-4000-8000-000000000011', 'Amal Teacher', 'active', null, 'Quran', array['English', 'Arabic']),
  ('e2000000-0000-4000-8000-000000000012', 'e1000000-0000-4000-8000-000000000012', 'Bilal Teacher', 'active', null, 'Quran', array['Arabic']),
  ('e2000000-0000-4000-8000-000000000013', 'e1000000-0000-4000-8000-000000000013', 'Caro Teacher', 'inactive', 'Europe/London', 'Quran', array['English']),
  ('e2000000-0000-4000-8000-000000000014', 'e1000000-0000-4000-8000-000000000014', 'Dina Teacher', 'active', 'America/New_York', 'Quran', array['English']),
  ('e2000000-0000-4000-8000-000000000015', 'e1000000-0000-4000-8000-000000000015', 'Ehsan Teacher', 'active', 'Africa/Cairo', 'Islamic Studies', array['English']),
  ('e2000000-0000-4000-8000-000000000016', 'e1000000-0000-4000-8000-000000000016', 'Nyla Teacher', 'active', null, 'Quran', array['English']),
  ('e2000000-0000-4000-8000-000000000017', 'e1000000-0000-4000-8000-000000000017', 'Layla Teacher', 'active', null, 'Quran', array['English']),
  -- Free text says "English" but no qualification row: never matched.
  ('e2000000-0000-4000-8000-000000000018', null, 'Free Text Only', 'active', 'Africa/Cairo', 'Quran Reading', array['English']);

insert into public.programs (id, name, slug, program_type) values
  ('e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'tt-quran-reading', 'quran'),
  ('e3000000-0000-4000-8000-000000000002', 'TT Islamic Studies', 'tt-islamic-studies', 'islamic_studies');

insert into public.teacher_program_languages (teacher_id, program_id, language_code) values
  ('e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001', 'en'),
  ('e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001', 'ar'),
  ('e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000002', 'ar'),
  ('e2000000-0000-4000-8000-000000000012', 'e3000000-0000-4000-8000-000000000001', 'ar'),
  ('e2000000-0000-4000-8000-000000000013', 'e3000000-0000-4000-8000-000000000001', 'en'),
  ('e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001', 'en'),
  ('e2000000-0000-4000-8000-000000000015', 'e3000000-0000-4000-8000-000000000002', 'en'),
  ('e2000000-0000-4000-8000-000000000016', 'e3000000-0000-4000-8000-000000000001', 'en'),
  ('e2000000-0000-4000-8000-000000000017', 'e3000000-0000-4000-8000-000000000001', 'en');

insert into public.leads (id, full_name, whatsapp, country, program_id, program_name, source, form_type, lead_type, status, email, teaching_language, timezone) values
  ('e4000000-0000-4000-8000-000000000001', 'Lead One', '+201000001001', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'lead1@test.local', 'en', 'Africa/Cairo'),
  ('e4000000-0000-4000-8000-000000000002', 'Lead Two', '+201000001002', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'lead2@test.local', 'en', 'Africa/Cairo'),
  ('e4000000-0000-4000-8000-000000000003', 'Lead Three', '+201000001003', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'lead3@test.local', 'en', 'Africa/Cairo'),
  ('e4000000-0000-4000-8000-000000000004', 'Lead Four', '+201000001004', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'lead4@test.local', 'en', 'Africa/Cairo'),
  ('e4000000-0000-4000-8000-000000000005', 'Lead Five', '+201000001005', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'lead5@test.local', 'en', 'Africa/Cairo'),
  ('e4000000-0000-4000-8000-000000000006', 'Legacy Lead', '+201000001006', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', null, null, null),
  ('e4000000-0000-4000-8000-000000000007', 'London Lead', '+447700901007', 'United Kingdom', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'london@test.local', 'en', 'Europe/London'),
  ('e4000000-0000-4000-8000-000000000008', 'Islamic Lead', '+201000001008', 'Egypt', 'e3000000-0000-4000-8000-000000000002', 'TT Islamic Studies', 'website', 'free_trial', 'student', 'new', 'islamic@test.local', 'en', 'Africa/Cairo');

insert into public.students (id, profile_id, student_name, program_id, status, learner_type, timezone, teaching_language) values
  ('e5000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000031', 'Student One', 'e3000000-0000-4000-8000-000000000001', 'active', 'adult', 'Africa/Cairo', 'en'),
  ('e5000000-0000-4000-8000-000000000002', null, 'Student Two', 'e3000000-0000-4000-8000-000000000001', 'active', 'adult', 'Africa/Cairo', 'ar'),
  ('e5000000-0000-4000-8000-000000000003', null, 'Student Three', 'e3000000-0000-4000-8000-000000000001', 'active', 'adult', 'Africa/Cairo', 'en');

-- Sections 1-12 check the enforced rules; section 13 switches modes itself.
update public.academy_scheduling_mode set mode = 'enforced', note = 'test' where id;

-- The next Sunday at least three days ahead, and the weeks after it (Cairo dates).
select set_config('t.sunA', to_char((current_date + 3) + ((7 - extract(dow from current_date + 3)::integer) % 7), 'YYYY-MM-DD'), true);
select set_config('t.monA', to_char(current_setting('t.sunA')::date + 1, 'YYYY-MM-DD'), true);
select set_config('t.satA', to_char(current_setting('t.sunA')::date + 6, 'YYYY-MM-DD'), true);
select set_config('t.sunB', to_char(current_setting('t.sunA')::date + 7, 'YYYY-MM-DD'), true);
select set_config('t.monB', to_char(current_setting('t.sunA')::date + 8, 'YYYY-MM-DD'), true);
select set_config('t.sunC', to_char(current_setting('t.sunA')::date + 14, 'YYYY-MM-DD'), true);
select set_config('t.monC', to_char(current_setting('t.sunA')::date + 15, 'YYYY-MM-DD'), true);
select set_config('t.monE', to_char(current_setting('t.sunA')::date + 29, 'YYYY-MM-DD'), true);

-- Slot starts for a teacher (and learner) on one Cairo date, as HH:MM list.
create function tests.slots(p_teacher uuid, p_date text, p_student uuid default null, p_lead uuid default null, p_duration integer default 30, p_zone text default 'Africa/Cairo')
returns text language sql as $$
  select coalesce(string_agg(to_char((s ->> 'starts_at')::timestamptz at time zone p_zone, 'HH24:MI'), ',' order by (s ->> 'starts_at')::timestamptz), '')
  from jsonb_array_elements(public.find_available_slots(p_teacher, p_date::date::timestamp at time zone p_zone, (p_date::date + 1)::timestamp at time zone p_zone,
    p_duration, p_student, p_lead) -> 'slots') s;
$$;
create function tests.week(p_from text) returns timestamptz language sql as $$ select p_from::date::timestamp at time zone 'Africa/Cairo' $$;
create function tests.timetable_count(p_class text, p_teacher uuid default null, p_student uuid default null, p_lead uuid default null)
returns text language sql as $$
  select count(*)::text from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')) - interval '1 day', tests.week(current_setting('t.sunA')) + interval '13 days',
    p_teacher, p_student, p_lead)) a where a ->> 'class_id' = p_class;
$$;
grant execute on all functions in schema tests to anon, authenticated, service_role;

-- ===========================================================================
-- 1. Teacher setup (academic administrators only)
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot change teacher hours', 'academic administrators',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000011', 'Africa/Cairo', '[]'::jsonb)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_denied('overlapping windows on one day are refused', 'overlap',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000011', 'Africa/Cairo',
      '[{"weekday":0,"start_time":"09:00","end_time":"12:00"},{"weekday":0,"start_time":"11:00","end_time":"13:00"}]'::jsonb)$$, array['22023']);
select tests.expect_ok('Amal works Sunday 09:00-12:00 and 16:00-20:00 and Monday 16:00-20:00 (Cairo)',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000011', 'Africa/Cairo',
      '[{"weekday":0,"start_time":"09:00","end_time":"12:00"},{"weekday":0,"start_time":"16:00","end_time":"20:00"},{"weekday":1,"start_time":"16:00","end_time":"20:00"}]'::jsonb)$$);
select tests.expect_ok('Bilal works Sunday and Monday 15:00-21:00 Riyadh time',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000012', 'Asia/Riyadh',
      '[{"weekday":0,"start_time":"15:00","end_time":"21:00"},{"weekday":1,"start_time":"15:00","end_time":"21:00"}]'::jsonb)$$);
select tests.expect_ok('Ehsan works Sunday 16:00-20:00',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000015', 'Africa/Cairo', '[{"weekday":0,"start_time":"16:00","end_time":"20:00"}]'::jsonb)$$);
select tests.expect_ok('Nyla works Sunday 09:00-12:00 New York time, plus a window inside the March clock change',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000016', 'America/New_York',
      '[{"weekday":0,"start_time":"02:00","end_time":"03:00"},{"weekday":0,"start_time":"09:00","end_time":"12:00"}]'::jsonb)$$);
select tests.expect_ok('Layla works Sunday 20:00-24:00 Los Angeles time',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000017', 'America/Los_Angeles', '[{"weekday":0,"start_time":"20:00","end_time":"24:00"}]'::jsonb)$$);
select tests.expect_value('the teacher record shows both Sunday windows and its zone',
  $$select (p ->> 'timezone') || ' ' || (p ->> 'configured') || ' ' || jsonb_array_length(p -> 'weekly') from public.get_teacher_scheduling_profile('e2000000-0000-4000-8000-000000000011') p$$,
  'Africa/Cairo true 3');
select tests.expect_value('a teacher whose hours were never set is "not configured"',
  $$select public.get_teacher_scheduling_profile('e2000000-0000-4000-8000-000000000014') ->> 'configured'$$, 'false');
reset role; select tests.logout();

-- ===========================================================================
-- 2. Matching by program and language of instruction
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('Quran Reading in English: only active teachers qualified for that pair (not the inactive one, not Arabic-only, not free text)',
  $$select string_agg(t ->> 'full_name', ',' order by t ->> 'full_name') from jsonb_array_elements(public.find_eligible_teachers('e3000000-0000-4000-8000-000000000001', 'en',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '7 days', 30, null, 'e4000000-0000-4000-8000-000000000001') -> 'teachers') t$$,
  'Amal Teacher,Dina Teacher,Layla Teacher,Nyla Teacher');
select tests.expect_value('the counts tell qualified teachers from teachers with hours',
  $$select (r ->> 'qualified_count') || '/' || (r ->> 'configured_count') from public.find_eligible_teachers('e3000000-0000-4000-8000-000000000001', 'en',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '7 days', 30, null, 'e4000000-0000-4000-8000-000000000001') r$$, '4/3');
select tests.expect_value('Amal teaches Quran in English but Islamic Studies only in Arabic: not offered for Islamic Studies in English',
  $$select string_agg(t ->> 'full_name', ',') from jsonb_array_elements(public.find_eligible_teachers('e3000000-0000-4000-8000-000000000002', 'en',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '7 days', 30) -> 'teachers') t$$, 'Ehsan Teacher');
select tests.expect_value('and offered for Islamic Studies in Arabic',
  $$select string_agg(t ->> 'full_name', ',') from jsonb_array_elements(public.find_eligible_teachers('e3000000-0000-4000-8000-000000000002', 'ar',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '7 days', 30) -> 'teachers') t$$, 'Amal Teacher');
select tests.expect_value('no qualified teacher is reported as zero qualified',
  $$select r ->> 'qualified_count' from public.find_eligible_teachers('e3000000-0000-4000-8000-000000000002', 'fr',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '7 days', 30) r$$, '0');
select tests.expect_denied('booking Islamic Studies in English with Amal is refused on the server', 'TEACHER_NOT_QUALIFIED',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000008', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000002',
      current_setting('t.sunA')::date, '16:00', 'Africa/Cairo', 30, null, null, 'tt-islamic-en-amal', 'en')$$, array['P0001']);
select tests.expect_denied('a teacher whose hours are not configured cannot be booked', 'AVAILABILITY_NOT_CONFIGURED',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000003', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '10:00', 'America/New_York', 30, null, null, 'tt-dina-unconfigured', 'en')$$, array['P0001']);
select tests.expect_denied('a booking without a teaching language is refused', 'LANGUAGE_REQUIRED',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000006', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '16:00', 'Africa/Cairo', 30, null, null, 'tt-no-language', null)$$, array['22023']);
reset role; select tests.logout();

-- ===========================================================================
-- 3. Sunday 16:00-20:00 with a trial at 17:00 and a regular session at 18:00
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_ok('a free trial is booked at 17:00-17:30',
  $$select set_config('t.trial1', public.book_trial_session('e4000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '17:00', 'Africa/Cairo', 30, 'https://zoom.us/j/7001', null, 'tt-trial-1', 'en') ->> 'class_id', true)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('a regular session is booked at 18:00-18:30',
  $$select set_config('t.reg1', public.book_regular_session('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunA')::date, '18:00', 'Africa/Cairo', 30, 'https://zoom.us/j/7002', 'tt-reg-1') ->> 'class_id', true)$$);
select tests.expect_value('booking again with the same key returns the same session',
  $$select (public.book_regular_session('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunA')::date, '18:00', 'Africa/Cairo', 30, null, 'tt-reg-1') ->> 'class_id') = current_setting('t.reg1')$$, 'true');
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('30-minute slots: both occupied intervals excluded, adjacent slots kept, nothing past 19:30',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), null, 'e4000000-0000-4000-8000-000000000002')$$,
  '09:00,09:15,09:30,09:45,10:00,10:15,10:30,10:45,11:00,11:15,11:30,16:00,16:15,16:30,17:30,18:30,18:45,19:00,19:15,19:30');
select tests.expect_value('without learner availability every slot is labelled unconfirmed',
  $$select bool_or((s ->> 'learner_confirmed')::boolean)::text || ' ' || (r ->> 'learner_known')
    from (select public.find_available_slots('e2000000-0000-4000-8000-000000000011', tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day',
      30, null, 'e4000000-0000-4000-8000-000000000002') r) x, jsonb_array_elements(r -> 'slots') s group by r$$, 'false false');
select tests.expect_value('occupied times carry no other learner details',
  $$select jsonb_path_exists(public.find_available_slots('e2000000-0000-4000-8000-000000000011', tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day',
      30, null, 'e4000000-0000-4000-8000-000000000002') -> 'busy', '$[*].learner_name')::text
    || ' ' || jsonb_array_length(public.find_available_slots('e2000000-0000-4000-8000-000000000011', tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day',
      30, null, 'e4000000-0000-4000-8000-000000000002') -> 'busy')$$, 'false 2');
select tests.expect_value('a 60-minute session needs a full free hour',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), null, 'e4000000-0000-4000-8000-000000000002', 60)$$,
  '09:00,09:15,09:30,09:45,10:00,10:15,10:30,10:45,11:00,16:00,18:30,18:45,19:00');
select tests.expect_denied('available until 20:00: a 30-minute session at 19:45 is refused', 'OUTSIDE_TEACHER_HOURS',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '19:45', 'Africa/Cairo', 30, null, null, 'tt-trial-1945', 'en')$$, array['P0001']);
select tests.expect_denied('a time that overlaps the trial is refused', 'TEACHER_CONFLICT',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '17:15', 'Africa/Cairo', 30, null, null, 'tt-trial-1715', 'en')$$, array['P0001']);
select tests.expect_ok('and 19:30 is accepted (ends exactly at 20:00)',
  $$select set_config('t.trial2', public.book_trial_session('e4000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '19:30', 'Africa/Cairo', 30, null, null, 'tt-trial-1930', 'en') ->> 'class_id', true)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('back-to-back: 17:30-18:00 between the trial and the regular session is accepted',
  $$select set_config('t.reg_b2b', public.book_regular_session('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunA')::date, '17:30', 'Africa/Cairo', 30, null, 'tt-reg-b2b') ->> 'class_id', true)$$);
select tests.expect_ok('(cancelled again, so the slot is free for the checks below)',
  $$select public.cancel_session(current_setting('t.reg_b2b')::uuid, 'academy', 'Test cleanup')$$);
reset role; select tests.logout();

-- ===========================================================================
-- 4. The learner's own bookings and availability
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('Student Two has a session with Bilal at 16:00-16:30 Cairo time',
  $$select public.book_regular_session('e5000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000012', 'e3000000-0000-4000-8000-000000000001',
      'ar', current_setting('t.sunA')::date, '17:00', 'Asia/Riyadh', 30, null, 'tt-reg-s2-bilal')$$);
select tests.expect_value('that booking with another teacher removes the overlapping slots for Student Two with Amal',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), 'e5000000-0000-4000-8000-000000000002')$$,
  '09:00,09:15,09:30,09:45,10:00,10:15,10:30,10:45,11:00,11:15,11:30,16:30,17:30,18:30,18:45,19:00');
select tests.expect_denied('booking Student Two with Amal at 16:15 is refused for the learner', 'STUDENT_CONFLICT',
  $$select public.book_regular_session('e5000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'ar', current_setting('t.sunA')::date, '16:15', 'Africa/Cairo', 30, null, 'tt-reg-s2-1615')$$, array['P0001']);
select tests.expect_ok('Student Two is available on Sundays 18:00-20:00 (Cairo)',
  $$select public.save_learner_availability('e5000000-0000-4000-8000-000000000002', null, 'Africa/Cairo', '[{"weekday":0,"start_time":"18:00","end_time":"20:00"}]'::jsonb)$$);
select tests.expect_value('known learner availability narrows the choice to the overlap',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), 'e5000000-0000-4000-8000-000000000002')$$, '18:30,18:45,19:00');
select tests.expect_value('and those slots are confirmed for the learner',
  $$select bool_and((s ->> 'learner_confirmed')::boolean)::text from jsonb_array_elements(public.find_available_slots('e2000000-0000-4000-8000-000000000011',
      tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day', 30, 'e5000000-0000-4000-8000-000000000002') -> 'slots') s$$, 'true');
reset role; select tests.logout();

-- ===========================================================================
-- 5. Weekly timetable: once in each view, reschedule, cancel
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('the new trial appears exactly once in the academy-wide view',
  $$select tests.timetable_count(current_setting('t.trial1'))$$, '1');
select tests.expect_value('once in Amal''s view',
  $$select tests.timetable_count(current_setting('t.trial1'), 'e2000000-0000-4000-8000-000000000011')$$, '1');
select tests.expect_value('once in the lead''s view',
  $$select tests.timetable_count(current_setting('t.trial1'), null, null, 'e4000000-0000-4000-8000-000000000001')$$, '1');
select tests.expect_value('with its type, status, teacher, learner, program and language',
  $$select concat_ws('|', a ->> 'session_type', a ->> 'status', a ->> 'teacher_name', a ->> 'learner_name', a ->> 'program_name', a ->> 'teaching_language')
    from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day')) a
    where a ->> 'class_id' = current_setting('t.trial1')$$, 'trial|scheduled|Amal Teacher|Lead One|TT Quran Reading|en');
select tests.expect_ok('the trial is rescheduled to 16:00 with the same picker rules',
  $$select public.reschedule_session(current_setting('t.trial1')::uuid, current_setting('t.sunA')::date, '16:00', 'Africa/Cairo', 30, null, 'Family asked for earlier', null)$$);
select tests.expect_value('all three views show the new time',
  $$select string_agg(to_char((a ->> 'starts_at')::timestamptz at time zone 'Africa/Cairo', 'HH24:MI'), ',')
    from (select jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day')) a
          union all select jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day', 'e2000000-0000-4000-8000-000000000011'))
          union all select jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day', null, null, 'e4000000-0000-4000-8000-000000000001'))) x
    where a ->> 'class_id' = current_setting('t.trial1')$$, '16:00,16:00,16:00');
select tests.expect_value('after the move 17:00 is free and 16:00 is taken',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), null, 'e4000000-0000-4000-8000-000000000004')$$,
  '09:00,09:15,09:30,09:45,10:00,10:15,10:30,10:45,11:00,11:15,11:30,16:30,16:45,17:00,17:15,17:30,18:30,18:45,19:00');
select tests.expect_value('rescheduling excludes the session itself from its own conflict check (moving it by 15 minutes)',
  $$select (public.reschedule_session(current_setting('t.trial1')::uuid, current_setting('t.sunA')::date, '16:15', 'Africa/Cairo', 30, null, 'Small shift', null) ->> 'changed')$$, 'true');
select tests.expect_ok('the trial is cancelled',
  $$select public.cancel_session(current_setting('t.trial1')::uuid, 'academy', 'Family cancelled')$$);
select tests.expect_value('cancelling releases the slot under the existing status rules',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.sunA'), null, 'e4000000-0000-4000-8000-000000000004')$$,
  '09:00,09:15,09:30,09:45,10:00,10:15,10:30,10:45,11:00,11:15,11:30,16:00,16:15,16:30,16:45,17:00,17:15,17:30,18:30,18:45,19:00');
select tests.expect_value('and the cancelled trial is still shown once, as cancelled',
  $$select string_agg(a ->> 'status', ',') from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day')) a
    where a ->> 'class_id' = current_setting('t.trial1')$$, 'cancelled');
select tests.expect_value('the status filter shows only active appointments when asked',
  $$select count(*)::text from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day',
      null, null, null, null, null, 'active')) a where a ->> 'class_id' = current_setting('t.trial1')$$, '0');
select tests.expect_value('the type filter separates trials from regular sessions',
  $$select string_agg(distinct a ->> 'session_type', ',') from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')), tests.week(current_setting('t.sunA')) + interval '1 day',
      null, null, null, null, 'regular')) a$$, 'regular');
reset role; select tests.logout();

-- ===========================================================================
-- 6. Legacy trials and the guard on direct writes
-- ===========================================================================
-- A trial booked before Academy Operations (no classes row) for Amal, Monday 19:00.
insert into public.free_trials (id, lead_id, teacher_id, program_id, trial_date, trial_time, timezone, duration_minutes, status)
values ('e6000000-0000-4000-8000-000000000001', 'e4000000-0000-4000-8000-000000000006', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
  current_setting('t.monA')::date, '19:00', 'Africa/Cairo', 30, 'scheduled');

select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('a legacy trial appears once in the timetable',
  $$select count(*)::text || ' ' || min(a ->> 'source') from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.monA')), tests.week(current_setting('t.monA')) + interval '1 day')) a
    where a ->> 'trial_id' = 'e6000000-0000-4000-8000-000000000001'$$, '1 legacy_trial');
select tests.expect_value('and blocks its slot',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.monA'), null, 'e4000000-0000-4000-8000-000000000004')$$,
  '16:00,16:15,16:30,16:45,17:00,17:15,17:30,17:45,18:00,18:15,18:30,19:30');
select tests.expect_value('appointments stay visible for a teacher with no hours configured',
  $$select count(*)::text from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.monA')), tests.week(current_setting('t.monA')) + interval '1 day',
      'e2000000-0000-4000-8000-000000000011')) a$$, '1');
reset role; select tests.logout();

select tests.expect_denied('a direct insert that overlaps another session is refused (any screen)', 'TEACHER_CONFLICT',
  $$insert into public.classes (teacher_id, student_id, program_id, class_date, start_time, duration_minutes, timezone, status)
    values ('e2000000-0000-4000-8000-000000000011', 'e5000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '18:15', 30, 'Africa/Cairo', 'scheduled')$$, array['P0001']);
select tests.expect_denied('a direct insert over the learner''s session with another teacher is refused', 'STUDENT_CONFLICT',
  $$insert into public.classes (teacher_id, student_id, program_id, class_date, start_time, duration_minutes, timezone, status)
    values ('e2000000-0000-4000-8000-000000000015', 'e5000000-0000-4000-8000-000000000002', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunA')::date, '16:15', 30, 'Africa/Cairo', 'scheduled')$$, array['P0001']);
select tests.expect_ok('unrelated updates of an existing session are not blocked',
  $$update public.classes set lesson_title = 'Renamed' where id = current_setting('t.reg1')::uuid$$);

-- ===========================================================================
-- 7. Lead -> student: an existing trial still blocks after enrollment
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_ok('Lead Three prefers Mondays 16:00-18:00 (recorded at intake)',
  $$select public.save_learner_availability(null, 'e4000000-0000-4000-8000-000000000003', 'Africa/Cairo', '[{"weekday":1,"start_time":"16:00","end_time":"18:00"}]'::jsonb)$$);
select tests.expect_ok('Lead Three books a trial with Amal on Monday 16:00',
  $$select set_config('t.trial3', public.book_trial_session('e4000000-0000-4000-8000-000000000003', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.monA')::date, '16:00', 'Africa/Cairo', 30, null, null, 'tt-trial-3', 'en') ->> 'class_id', true)$$);
select tests.expect_ok('Lead Three enrolls',
  $$select set_config('t.s4', public.enroll_learner('e4000000-0000-4000-8000-000000000003', null,
      jsonb_build_object('student_name', 'Lead Three', 'learner_type', 'adult', 'student_email', 'lead3@test.local', 'program_id', 'e3000000-0000-4000-8000-000000000001')) ->> 'student_id', true)$$);
select tests.expect_value('the student keeps the lead''s teaching language and availability',
  $$select s.teaching_language || ' ' || (select count(*) from public.learner_availability la where la.student_id = s.id)
    from public.students s where s.id = current_setting('t.s4')::uuid$$, 'en 1');
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_denied('the student cannot be booked with Bilal over the trial booked as a lead', 'STUDENT_CONFLICT',
  $$select public.book_regular_session(current_setting('t.s4')::uuid, 'e2000000-0000-4000-8000-000000000012', 'e3000000-0000-4000-8000-000000000001',
      'ar', current_setting('t.monA')::date, '16:00', 'Africa/Cairo', 30, null, 'tt-s4-bilal-1600')$$, array['P0001']);
select tests.expect_value('the lead''s trial shows in the student''s timetable',
  $$select tests.timetable_count(current_setting('t.trial3'), null, current_setting('t.s4')::uuid)$$, '1');
select tests.expect_ok('the slot right after the trial is fine',
  $$select public.book_regular_session(current_setting('t.s4')::uuid, 'e2000000-0000-4000-8000-000000000012', 'e3000000-0000-4000-8000-000000000001',
      'ar', current_setting('t.monA')::date, '16:30', 'Africa/Cairo', 30, null, 'tt-s4-bilal-1630')$$);
reset role; select tests.logout();

-- ===========================================================================
-- 8. Recurring schedules: every occurrence checked, no partial schedule
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('Amal has another learner on the third Sunday at 19:00',
  $$select public.book_regular_session('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunC')::date, '19:00', 'Africa/Cairo', 30, null, 'tt-reg-sunC')$$);
select tests.expect_value('the preview names only the later date and the reason',
  $$select string_agg((i ->> 'class_date') || ' ' || (i ->> 'problem'), ',') from jsonb_array_elements(public.preview_recurring_schedule('e5000000-0000-4000-8000-000000000003',
      'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001', 'en', 'Africa/Cairo',
      '[{"dayOfWeek":"Sunday","startTime":"19:00","durationMinutes":30}]'::jsonb, current_setting('t.sunA')::date, current_setting('t.sunA')::date + 21) -> 'issues') i$$,
  current_setting('t.sunC') || ' TEACHER_CONFLICT');
select tests.expect_denied('saving that schedule reports the date and saves nothing', 'RECURRING_CONFLICT: ' || current_setting('t.sunC') || ' 19:00',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000011',
      'Africa/Cairo', '[{"dayOfWeek":"Sunday","startTime":"19:00","durationMinutes":30}]'::jsonb, current_setting('t.sunA')::date, current_setting('t.sunA')::date + 21, 'en')$$, array['P0001']);
select tests.expect_value('no schedule row and no class were created',
  $$select (select count(*) from public.class_schedules where student_id = 'e5000000-0000-4000-8000-000000000003') || ' ' ||
           (select count(*) from public.classes where student_id = 'e5000000-0000-4000-8000-000000000003')$$, '0 0');
select tests.expect_denied('a schedule outside the teacher''s hours is refused with its date', 'RECURRING_CONFLICT: ' || current_setting('t.monA') || ' 20:00',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000011',
      'Africa/Cairo', '[{"dayOfWeek":"Monday","startTime":"20:00","durationMinutes":30}]'::jsonb, current_setting('t.monA')::date, current_setting('t.monA')::date + 21, 'en')$$, array['P0001']);
select tests.expect_denied('a teacher not qualified in the language is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000012',
      'Asia/Riyadh', '[{"dayOfWeek":"Monday","startTime":"18:00","durationMinutes":30}]'::jsonb, current_setting('t.monA')::date, current_setting('t.monA')::date + 21, 'en')$$, array['P0001']);
select tests.expect_ok('a schedule that fits is saved',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000011',
      'Africa/Cairo', '[{"dayOfWeek":"Monday","startTime":"19:30","durationMinutes":30}]'::jsonb, current_setting('t.monA')::date, current_setting('t.monA')::date + 21, 'en')$$);
reset role; select tests.logout();
select tests.expect_value('and creates every occurrence in its range',
  $$select count(*)::text from public.classes where student_id = 'e5000000-0000-4000-8000-000000000003' and status = 'scheduled'
    and class_date between current_setting('t.monA')::date and current_setting('t.monA')::date + 21$$, '4');

-- ===========================================================================
-- 9. Date-specific exceptions
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('Student One has a session with Amal on the second Monday at 17:00',
  $$select set_config('t.monB_class', public.book_regular_session('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.monB')::date, '17:00', 'Africa/Cairo', 30, null, 'tt-reg-monB') ->> 'class_id', true)$$);
select tests.expect_value('a day off on that Monday lists the bookings that need attention',
  $$select (select count(*) from jsonb_array_elements(r -> 'attention'))::text
    from public.add_teacher_availability_exception('e2000000-0000-4000-8000-000000000011', current_setting('t.monB')::date, 'time_off', null, null, 'Family event') r$$, '2');
select tests.expect_value('no slots remain on that date',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.monB'), null, 'e4000000-0000-4000-8000-000000000004')$$, '');
select tests.expect_value('the following Monday is unchanged (Monday 19:30 is Student Three''s weekly class)',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.monC'), null, 'e4000000-0000-4000-8000-000000000004')$$,
  '16:00,16:15,16:30,16:45,17:00,17:15,17:30,17:45,18:00,18:15,18:30,18:45,19:00');
select tests.expect_value('the existing booking on the day off was not cancelled',
  $$select status::text from public.classes where id = current_setting('t.monB_class')::uuid$$, 'scheduled');
select tests.expect_value('the teacher record lists it as needing attention (time off)',
  $$select a ->> 'problem' from jsonb_array_elements(public.get_teacher_scheduling_profile('e2000000-0000-4000-8000-000000000011') -> 'attention') a
    where a ->> 'class_id' = current_setting('t.monB_class')$$, 'TEACHER_TIME_OFF');
select tests.expect_ok('a shortened day on the third Monday: off from 18:00',
  $$select public.add_teacher_availability_exception('e2000000-0000-4000-8000-000000000011', current_setting('t.monC')::date, 'time_off', '18:00', '24:00', 'Leaves early')$$);
select tests.expect_value('only the morning part of that day stays bookable',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.monC'), null, 'e4000000-0000-4000-8000-000000000004')$$,
  '16:00,16:15,16:30,16:45,17:00,17:15,17:30');
select tests.expect_ok('an extra window on Saturday 10:00-11:00',
  $$select public.add_teacher_availability_exception('e2000000-0000-4000-8000-000000000011', current_setting('t.satA')::date, 'extra', '10:00', '11:00', null)$$);
select tests.expect_value('makes that Saturday bookable',
  $$select tests.slots('e2000000-0000-4000-8000-000000000011', current_setting('t.satA'), null, 'e4000000-0000-4000-8000-000000000004')$$, '10:00,10:15,10:30');
select tests.expect_denied('a reschedule into the day off is refused', 'TEACHER_TIME_OFF',
  $$select public.reschedule_session(current_setting('t.reg1')::uuid, current_setting('t.monB')::date, '18:00', 'Africa/Cairo', 30, null, 'Try the day off', null)$$, array['P0001']);
reset role; select tests.logout();

-- ===========================================================================
-- 10. Rolling horizon extension never double-books or fails a page load
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_ok('a trial is booked with Amal on a later Monday at 19:30, beyond the weekly class''s generated range',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000005', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.monE')::date, '19:30', 'Africa/Cairo', 30, null, null, 'tt-trial-monE', 'en')$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000031');
select tests.expect_ok('a dashboard page load extends the horizon without failing',
  $$select public.materialize_scheduled_classes(current_date, current_setting('t.monE')::date + 7)$$);
reset role; select tests.logout();
select tests.expect_value('the taken occurrence was skipped and recorded, not double-booked',
  $$select (select count(*) from public.classes where student_id = 'e5000000-0000-4000-8000-000000000003' and class_date = current_setting('t.monE')::date) || ' ' ||
           (select reason from public.schedule_occurrence_skips where class_date = current_setting('t.monE')::date)$$, '0 TEACHER_CONFLICT');
select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_value('academic staff see it in the attention list',
  $$select count(*)::text from jsonb_array_elements(public.list_schedule_attention()) a where a ->> 'class_date' = current_setting('t.monE')$$, '1');
reset role; select tests.logout();

-- ===========================================================================
-- 11. Time zones and daylight saving (US clocks change on 2027-03-14)
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000002');
reset role; select tests.logout();
create function tests.utc_of_local(p_teacher uuid, p_day text, p_local text, p_zone text) returns text language sql as $$
  select coalesce(string_agg(to_char((s ->> 'starts_at')::timestamptz at time zone 'UTC', 'YYYY-MM-DD HH24:MI'), ','), 'none')
  from jsonb_array_elements(public.find_available_slots(p_teacher, p_day::date::timestamp at time zone p_zone, (p_day::date + 1)::timestamp at time zone p_zone, 30, null, null) -> 'slots') s
  where to_char((s ->> 'starts_at')::timestamptz at time zone p_zone, 'HH24:MI') = p_local;
$$;
grant execute on function tests.utc_of_local(uuid, text, text, text) to authenticated;
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('09:00 New York is 14:00 UTC the week before the change',
  $$select tests.utc_of_local('e2000000-0000-4000-8000-000000000016', '2027-03-07', '09:00', 'America/New_York')$$, '2027-03-07 14:00');
select tests.expect_value('and 13:00 UTC on the change day: the teacher''s hours stay 09:00 local',
  $$select tests.utc_of_local('e2000000-0000-4000-8000-000000000016', '2027-03-14', '09:00', 'America/New_York')$$, '2027-03-14 13:00');
select tests.expect_value('the 02:00-03:00 window exists the week before',
  $$select tests.utc_of_local('e2000000-0000-4000-8000-000000000016', '2027-03-07', '02:30', 'America/New_York')$$, '2027-03-07 07:30');
select tests.expect_value('a window that does not exist on the change day (02:00-03:00) offers nothing and raises nothing',
  $$select count(*)::text from jsonb_array_elements(public.find_available_slots('e2000000-0000-4000-8000-000000000016',
      '2027-03-14 05:00+00', '2027-03-14 09:00+00', 30, null, 'e4000000-0000-4000-8000-000000000007') -> 'slots') s$$, '0');
select tests.expect_ok('a London learner books Nyla on 2027-03-14 at 09:00 New York time',
  $$select set_config('t.dst_class', public.book_trial_session('e4000000-0000-4000-8000-000000000007', 'e2000000-0000-4000-8000-000000000016', 'e3000000-0000-4000-8000-000000000001',
      '2027-03-14', '09:00', 'America/New_York', 30, null, null, 'tt-dst-1', 'en') ->> 'class_id', true)$$);
select tests.expect_value('stored as one instant: 13:00 UTC, 13:00 in London (UK changes later), 09:00 in New York',
  $$select to_char(starts_at at time zone 'UTC', 'HH24:MI') || ' ' || to_char(starts_at at time zone 'Europe/London', 'HH24:MI') || ' ' || to_char(starts_at at time zone 'America/New_York', 'HH24:MI')
    from public.classes where id = current_setting('t.dst_class')::uuid$$, '13:00 13:00 09:00');
select tests.expect_value('Sunday 21:00 in Los Angeles is Monday 04:00 in London (US already on summer time, UK not yet)',
  $$select to_char(min((s ->> 'starts_at')::timestamptz) filter (where to_char((s ->> 'starts_at')::timestamptz at time zone 'America/Los_Angeles', 'HH24:MI') = '21:00') at time zone 'Europe/London', 'Dy HH24:MI')
    from jsonb_array_elements(public.find_available_slots('e2000000-0000-4000-8000-000000000017', '2027-03-21 07:00+00', '2027-03-22 08:00+00', 30, null, null) -> 'slots') s$$, 'Mon 04:00');
select tests.expect_value('a window ending at 24:00 offers its last 30-minute slot at 23:30',
  $$select max(to_char((s ->> 'starts_at')::timestamptz at time zone 'America/Los_Angeles', 'HH24:MI'))
    from jsonb_array_elements(public.find_available_slots('e2000000-0000-4000-8000-000000000017', '2027-03-21 07:00+00', '2027-03-22 08:00+00', 30, null, null) -> 'slots') s$$, '23:30');
reset role; select tests.logout();

-- ===========================================================================
-- 13. Prepare and enforced modes
-- ===========================================================================
insert into auth.users (id, email) values ('e1000000-0000-4000-8000-000000000001', 'tt-admin@test.local');
insert into public.profiles (id, full_name, email, role, status) values ('e1000000-0000-4000-8000-000000000001', 'TT Admin', 'tt-admin@test.local', 'admin', 'active');
insert into public.leads (id, full_name, whatsapp, country, program_id, program_name, source, form_type, lead_type, status, email, teaching_language, timezone) values
  ('e4000000-0000-4000-8000-000000000011', 'Prepare Lead One', '+201000001011', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'p1@test.local', 'en', 'America/New_York'),
  ('e4000000-0000-4000-8000-000000000012', 'Prepare Lead Two', '+201000001012', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', 'p2@test.local', 'en', 'America/New_York'),
  ('e4000000-0000-4000-8000-000000000013', 'Prepare Lead No Language', '+201000001013', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', null, null, null),
  ('e4000000-0000-4000-8000-000000000014', 'Enforced Lead No Language', '+201000001014', 'Egypt', 'e3000000-0000-4000-8000-000000000001', 'TT Quran Reading', 'website', 'free_trial', 'student', 'new', null, null, null);
insert into public.students (id, profile_id, student_name, program_id, status, learner_type, timezone, teaching_language) values
  ('e5000000-0000-4000-8000-000000000011', null, 'Prepare Student', 'e3000000-0000-4000-8000-000000000001', 'active', 'adult', 'Africa/Cairo', 'en'),
  ('e5000000-0000-4000-8000-000000000012', null, 'Prepare Student Two', 'e3000000-0000-4000-8000-000000000001', 'active', 'adult', 'Africa/Cairo', 'en');
select set_config('t.sunP', to_char(current_setting('t.sunA')::date + 35, 'YYYY-MM-DD'), true);
select set_config('t.monP', to_char(current_setting('t.sunA')::date + 36, 'YYYY-MM-DD'), true);

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_denied('an academic manager cannot change the scheduling mode', 'Only administrators',
  $$select public.set_scheduling_mode('prepare', null, false)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot change the scheduling mode', 'Only administrators',
  $$select public.set_scheduling_mode('prepare', null, false)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000012');
select tests.expect_denied('a teacher cannot change the scheduling mode', 'Only administrators',
  $$select public.set_scheduling_mode('prepare', null, false)$$);
select tests.expect_denied('a teacher cannot read the readiness report', 'Not allowed',
  $$select public.get_scheduling_readiness(12)$$);
reset role; select tests.logout();
select tests.login_as('anon');
select tests.expect_denied('anonymous callers cannot change the scheduling mode', 'permission denied',
  $$select public.set_scheduling_mode('prepare', null, false)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000001');
select tests.expect_value('an administrator switches back to prepare',
  $$select public.set_scheduling_mode('prepare', 'Preparing teacher data', false) ->> 'mode'$$, 'prepare');
select tests.expect_value('readiness names what each incomplete active teacher lacks',
  $$select string_agg((t ->> 'full_name') || ':' || (t -> 'missing')::text, '; ' order by t ->> 'full_name') from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'teachers') t
    where t ->> 'full_name' in ('Dina Teacher', 'Free Text Only')$$,
  'Dina Teacher:["hours"]; Free Text Only:["hours", "qualification"]');
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_value('prepare: slot search never invents free times for a teacher without hours',
  $$select (r ->> 'mode') || ' ' || (r ->> 'teacher_configured') || ' ' || jsonb_array_length(r -> 'slots') || ' ' || (r -> 'teacher_missing')::text
    from public.find_available_slots('e2000000-0000-4000-8000-000000000014', tests.week(current_setting('t.sunP')), tests.week(current_setting('t.sunP')) + interval '7 days', 30) r$$,
  'prepare false 0 ["hours"]');
select tests.expect_value('prepare: matching lists confirmed teachers, and incomplete ones with what is missing',
  $$select (r ->> 'mode') || ' | ' || (select string_agg((t ->> 'full_name') || '=' || (t ->> 'configured'), ',' order by t ->> 'full_name') from jsonb_array_elements(r -> 'teachers') t
      where t ->> 'full_name' in ('Amal Teacher', 'Dina Teacher')) || ' | ' ||
    (select string_agg((t ->> 'full_name') || ':' || (t -> 'missing')::text, ',') from jsonb_array_elements(r -> 'unqualified') t where t ->> 'full_name' = 'Free Text Only')
    from public.find_eligible_teachers('e3000000-0000-4000-8000-000000000001', 'en', tests.week(current_setting('t.sunP')), tests.week(current_setting('t.sunP')) + interval '7 days', 30) r$$,
  'prepare | Amal Teacher=true,Dina Teacher=false | Free Text Only:["hours", "qualification"]');
select tests.expect_value('prepare: a manual time lists exactly what is unconfirmed and does not block',
  $$select (r -> 'unconfirmed')::text || ' ' || (r ->> 'blocking') from public.assess_manual_slot('e2000000-0000-4000-8000-000000000018',
      (current_setting('t.sunP') || ' 12:00')::timestamp at time zone 'Africa/Cairo', 30, 'e3000000-0000-4000-8000-000000000001', 'en', null, 'e4000000-0000-4000-8000-000000000011') r$$,
  '["TEACHER_HOURS_MISSING", "TEACHER_NOT_QUALIFIED", "LEARNER_AVAILABILITY_UNKNOWN"] false');
select tests.expect_ok('prepare: a trial with a teacher whose hours are not set up is booked',
  $$select set_config('t.prepTrial', public.book_trial_session('e4000000-0000-4000-8000-000000000011', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunP')::date, '10:00', 'America/New_York', 30, null, null, 'tt-prep-trial-1', 'en') ->> 'class_id', true)$$);
select tests.expect_ok('prepare: a lead with no teaching language on record can still be booked (as with the current dashboard)',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000013', 'e2000000-0000-4000-8000-000000000018', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.monP')::date, '15:00', 'Africa/Cairo', 30, null, null, 'tt-prep-nolang', null)$$);
select tests.expect_value('prepare: the manual check reports the teacher conflict and blocks',
  $$select (r -> 'conflict' ->> 'kind') || ' ' || (r ->> 'blocking') from public.assess_manual_slot('e2000000-0000-4000-8000-000000000014',
      (current_setting('t.sunP') || ' 10:15')::timestamp at time zone 'America/New_York', 30, 'e3000000-0000-4000-8000-000000000001', 'en', null, 'e4000000-0000-4000-8000-000000000012') r$$,
  'teacher true');
select tests.expect_denied('prepare: teacher double-booking is still refused', 'TEACHER_CONFLICT',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000012', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunP')::date, '10:15', 'America/New_York', 30, null, null, 'tt-prep-trial-2', 'en')$$, array['P0001']);
select tests.expect_ok('prepare: a trial can be rescheduled with a teacher whose hours are not set up',
  $$select public.reschedule_session(current_setting('t.prepTrial')::uuid, current_setting('t.sunP')::date, '11:00', 'America/New_York', 30, null, 'family asked', null)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('prepare: a regular session with an unqualified teacher without hours is booked',
  $$select set_config('t.prepReg', public.book_regular_session('e5000000-0000-4000-8000-000000000011', 'e2000000-0000-4000-8000-000000000018', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunP')::date, '12:00', 'Africa/Cairo', 30, null, 'tt-prep-reg-1') ->> 'class_id', true)$$);
select tests.expect_denied('prepare: learner double-booking is still refused', 'STUDENT_CONFLICT',
  $$select public.book_regular_session('e5000000-0000-4000-8000-000000000011', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      'en', current_setting('t.sunP')::date, '12:15', 'Africa/Cairo', 30, null, 'tt-prep-reg-2')$$, array['P0001']);
select tests.expect_ok('prepare: the teacher can be changed to one whose hours are not set up',
  $$select public.reassign_session_teacher(current_setting('t.prepReg')::uuid, 'e2000000-0000-4000-8000-000000000014', 'cover')$$);
select tests.expect_value('prepare: the weekly preview lists the unconfirmed dates as non-blocking',
  $$select string_agg(distinct (i ->> 'problem') || '/' || (i ->> 'blocking'), ',') from jsonb_array_elements(public.preview_recurring_schedule('e5000000-0000-4000-8000-000000000011',
      'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001', 'en', 'America/New_York',
      '[{"dayOfWeek":"Monday","startTime":"09:00","durationMinutes":30}]'::jsonb, current_setting('t.monP')::date, current_setting('t.monP')::date + 20) -> 'issues') i$$,
  'AVAILABILITY_NOT_CONFIGURED/false');
select tests.expect_ok('prepare: a weekly schedule with a teacher whose hours are not set up is saved',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000014',
      'America/New_York', '[{"dayOfWeek":"Monday","startTime":"09:00","durationMinutes":30}]'::jsonb, current_setting('t.monP')::date, current_setting('t.monP')::date + 20, 'en')$$);
select tests.expect_denied('prepare: a weekly schedule that collides on a date is still refused with that date', 'RECURRING_CONFLICT: ' || current_setting('t.monP') || ' 09:00',
  $$select public.replace_student_class_schedules('e5000000-0000-4000-8000-000000000012', 'e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000014',
      'America/New_York', '[{"dayOfWeek":"Monday","startTime":"09:00","durationMinutes":30}]'::jsonb, current_setting('t.monP')::date, current_setting('t.monP')::date + 20, 'en')$$, array['P0001']);
reset role; select tests.logout();
select tests.expect_value('prepare: enrollment schedule generation accepts a teacher whose hours are not set up',
  $$select (public.academy_materialize_student_schedule('e5000000-0000-4000-8000-000000000011', current_setting('t.monP')::date, current_setting('t.monP')::date + 20) >= 0)::text$$, 'true');

select tests.login('e1000000-0000-4000-8000-000000000001');
select tests.expect_value('readiness lists the upcoming appointments that need review, with the reason',
  $$select string_agg(distinct (a ->> 'learner_name') || ':' || (a -> 'problems')::text, '; ' order by (a ->> 'learner_name') || ':' || (a -> 'problems')::text) from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'appointments') a
    where a ->> 'learner_name' in ('Prepare Lead One', 'Prepare Lead No Language')$$,
  'Prepare Lead No Language:["AVAILABILITY_NOT_CONFIGURED", "TEACHER_NOT_QUALIFIED"]; Prepare Lead One:["AVAILABILITY_NOT_CONFIGURED"]');
select tests.expect_denied('enforcing with open items needs an explicit confirmation', 'READINESS_OPEN_ITEMS',
  $$select public.set_scheduling_mode('enforced', null, false)$$, array['P0001']);
select tests.expect_value('with the confirmation the administrator enforces the rules',
  $$select public.set_scheduling_mode('enforced', 'Owner approved', true) ->> 'mode'$$, 'enforced');
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_denied('enforced: the same teacher without hours is refused', 'AVAILABILITY_NOT_CONFIGURED',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000012', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunP')::date, '13:00', 'America/New_York', 30, null, null, 'tt-enf-trial', 'en')$$, array['P0001']);
select tests.expect_denied('enforced: a lead without a teaching language is refused', 'LANGUAGE_REQUIRED',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000014', 'e2000000-0000-4000-8000-000000000011', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunP')::date, '17:00', 'Africa/Cairo', 30, null, null, 'tt-enf-nolang', null)$$, array['22023']);
select tests.expect_value('enforced: the manual check blocks on the missing hours',
  $$select (r ->> 'blocking') || ' ' || coalesce(r ->> 'conflict', 'no-conflict') from public.assess_manual_slot('e2000000-0000-4000-8000-000000000014',
      (current_setting('t.sunP') || ' 13:00')::timestamp at time zone 'America/New_York', 30, 'e3000000-0000-4000-8000-000000000001', 'en', null, 'e4000000-0000-4000-8000-000000000012') r$$,
  'true no-conflict');
select tests.expect_denied('enforced: rescheduling with a teacher without hours is refused', 'AVAILABILITY_NOT_CONFIGURED',
  $$select public.reschedule_session(current_setting('t.prepTrial')::uuid, current_setting('t.sunP')::date, '11:30', 'America/New_York', 30, null, 'again', null)$$, array['P0001']);
reset role; select tests.logout();
select tests.expect_denied('enforced: enrollment schedule generation is refused for a teacher without hours', 'RECURRING_CONFLICT',
  $$select public.academy_materialize_student_schedule('e5000000-0000-4000-8000-000000000011', current_setting('t.monP')::date, current_setting('t.monP')::date + 20)$$, array['P0001']);

select set_config('t.beforeSwitch', (select count(*) || '/' || (select count(*) from public.teacher_weekly_availability) || '/' || (select count(*) from public.teacher_program_languages)
  from public.classes), true);
select tests.login('e1000000-0000-4000-8000-000000000001');
select tests.expect_value('switching back to prepare is always allowed',
  $$select public.set_scheduling_mode('prepare', 'Back to preparation', false) ->> 'mode'$$, 'prepare');
select tests.expect_value('every change is logged with who and the open items',
  $$select string_agg(h ->> 'mode', ',') || ' ' || (public.get_scheduling_readiness(12) -> 'history' -> 1 -> 'open_items' ->> 'teachers' is not null)::text
    from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'history') h$$, 'prepare,enforced,prepare true');
reset role; select tests.logout();
select tests.expect_value('switching modes changed no appointment, teacher hours or qualification',
  $$select (select count(*) || '/' || (select count(*) from public.teacher_weekly_availability) || '/' || (select count(*) from public.teacher_program_languages) from public.classes)$$,
  current_setting('t.beforeSwitch'));
select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_ok('back in prepare: the same booking goes through again',
  $$select public.book_trial_session('e4000000-0000-4000-8000-000000000012', 'e2000000-0000-4000-8000-000000000014', 'e3000000-0000-4000-8000-000000000001',
      current_setting('t.sunP')::date, '13:00', 'America/New_York', 30, null, null, 'tt-enf-trial', 'en')$$);
reset role; select tests.logout();
update public.academy_scheduling_mode set mode = 'enforced' where id;

-- ===========================================================================
-- 12. Who sees what
-- ===========================================================================
select tests.login('e1000000-0000-4000-8000-000000000012');
select tests.expect_value('a teacher''s timetable contains only their own appointments',
  $$select string_agg(distinct a ->> 'teacher_name', ',') from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')) - interval '1 day', tests.week(current_setting('t.sunA')) + interval '13 days')) a$$,
  'Bilal Teacher');
select tests.expect_denied('a teacher cannot search booking slots', 'Not allowed',
  $$select public.find_available_slots('e2000000-0000-4000-8000-000000000011', now(), now() + interval '1 day', 30)$$);
select tests.expect_denied('a teacher cannot change their own hours here', 'academic administrators',
  $$select public.save_teacher_weekly_availability('e2000000-0000-4000-8000-000000000012', 'Asia/Riyadh', '[]'::jsonb)$$);
select tests.expect_denied('a teacher cannot read another teacher''s scheduling profile', 'Not allowed',
  $$select public.get_teacher_scheduling_profile('e2000000-0000-4000-8000-000000000011')$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000031');
select tests.expect_value('a student account sees only its own appointments',
  $$select string_agg(distinct a ->> 'learner_name', ',') from jsonb_array_elements(public.list_timetable(tests.week(current_setting('t.sunA')) - interval '1 day', tests.week(current_setting('t.sunA')) + interval '13 days')) a$$,
  'Student One');
select tests.expect_value('a student account cannot read learner availability rows directly',
  $$select count(*)::text from public.learner_availability$$, '0');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous callers cannot read the timetable', 'permission denied',
  $$select public.list_timetable(now(), now() + interval '1 day')$$);
select tests.expect_denied('anonymous callers cannot search slots', 'permission denied',
  $$select public.find_available_slots('e2000000-0000-4000-8000-000000000011', now(), now() + interval '1 day', 30)$$);
reset role; select tests.logout();

rollback;

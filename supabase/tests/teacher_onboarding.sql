-- Teacher onboarding: save_teacher_setup (one transactional save of time zone,
-- weekly hours and program–language qualifications) and the matching results a
-- newly set-up teacher produces. Run only against a disposable LOCAL database
-- with `npm run test:db`.
--
-- Acceptance scenario: Teacher A teaches Quran Reading in Arabic and English and
-- Islamic Studies in Arabic only, Sundays 16:00-18:00 and 19:00-21:00 Cairo time.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

insert into auth.users (id, email) values
  ('f1000000-0000-4000-8000-000000000002', 'ob-admissions@test.local'),
  ('f1000000-0000-4000-8000-000000000004', 'ob-manager@test.local'),
  ('f1000000-0000-4000-8000-000000000005', 'ob-finance@test.local'),
  ('f1000000-0000-4000-8000-000000000011', 'ob-teacher-a@test.local'),
  ('f1000000-0000-4000-8000-000000000012', 'ob-teacher-b@test.local');

insert into public.profiles (id, full_name, email, role, status) values
  ('f1000000-0000-4000-8000-000000000002', 'OB Admissions', 'ob-admissions@test.local', 'admissions', 'active'),
  ('f1000000-0000-4000-8000-000000000004', 'OB Manager', 'ob-manager@test.local', 'academic_manager', 'active'),
  ('f1000000-0000-4000-8000-000000000005', 'OB Finance', 'ob-finance@test.local', 'finance', 'active'),
  ('f1000000-0000-4000-8000-000000000011', 'OB Teacher A', 'ob-teacher-a@test.local', 'teacher', 'active'),
  ('f1000000-0000-4000-8000-000000000012', 'OB Teacher B', 'ob-teacher-b@test.local', 'teacher', 'active');

-- Exactly what create-user inserts for a new teacher: no time zone, hours or qualifications.
insert into public.teachers (id, profile_id, full_name, status, languages) values
  ('f2000000-0000-4000-8000-000000000011', 'f1000000-0000-4000-8000-000000000011', 'OB Teacher A', 'active', array['English', 'Arabic', 'French']),
  ('f2000000-0000-4000-8000-000000000012', 'f1000000-0000-4000-8000-000000000012', 'OB Teacher B', 'active', null);

insert into public.programs (id, name, slug, program_type) values
  ('f3000000-0000-4000-8000-000000000001', 'OB Quran Reading', 'ob-quran-reading', 'quran'),
  ('f3000000-0000-4000-8000-000000000002', 'OB Islamic Studies', 'ob-islamic-studies', 'islamic_studies');

insert into public.leads (id, full_name, whatsapp, country, program_id, program_name, source, form_type, lead_type, status, email, teaching_language, timezone) values
  ('f4000000-0000-4000-8000-000000000001', 'OB Lead Available', '+201000002001', 'Egypt', 'f3000000-0000-4000-8000-000000000001', 'OB Quran Reading', 'website', 'free_trial', 'student', 'new', 'ob-lead1@test.local', 'en', 'Africa/Cairo'),
  ('f4000000-0000-4000-8000-000000000002', 'OB Lead Unknown', '+201000002002', 'Egypt', 'f3000000-0000-4000-8000-000000000001', 'OB Quran Reading', 'website', 'free_trial', 'student', 'new', 'ob-lead2@test.local', 'en', 'Africa/Cairo'),
  ('f4000000-0000-4000-8000-000000000003', 'OB Lead Islamic', '+201000002003', 'Egypt', 'f3000000-0000-4000-8000-000000000002', 'OB Islamic Studies', 'website', 'free_trial', 'student', 'new', 'ob-lead3@test.local', 'en', 'Africa/Cairo');

-- The next Sunday at least three days ahead (Cairo date).
select set_config('t.sun', to_char((current_date + 3) + ((7 - extract(dow from current_date + 3)::integer) % 7), 'YYYY-MM-DD'), true);

create function tests.week() returns timestamptz language sql as $$ select current_setting('t.sun')::date::timestamp at time zone 'Africa/Cairo' $$;
-- Slot starts for a teacher (and lead) on the test Sunday, as an HH:MM list in Cairo time.
create function tests.slots(p_teacher uuid, p_lead uuid default null, p_duration integer default 30)
returns text language sql as $$
  select coalesce(string_agg(to_char((s ->> 'starts_at')::timestamptz at time zone 'Africa/Cairo', 'HH24:MI'), ',' order by (s ->> 'starts_at')::timestamptz), '')
  from jsonb_array_elements(public.find_available_slots(p_teacher, tests.week(), tests.week() + interval '1 day', p_duration, null, p_lead) -> 'slots') s;
$$;
-- Ids of confirmed matches, and of the other active teachers, for a program and language.
create function tests.matches(p_program uuid, p_language text, p_list text default 'teachers')
returns text language sql as $$
  select coalesce(string_agg(x ->> 'full_name', ',' order by x ->> 'full_name'), '')
  from jsonb_array_elements(public.find_eligible_teachers(p_program, p_language, tests.week() - interval '1 day', tests.week() + interval '6 days', 30) -> p_list) x
  where x ->> 'full_name' like 'OB %';
$$;
create function tests.unqualified_entry(p_program uuid, p_language text, p_name text)
returns jsonb language sql as $$
  select x from jsonb_array_elements(public.find_eligible_teachers(p_program, p_language, tests.week() - interval '1 day', tests.week() + interval '6 days', 30) -> 'unqualified') x
  where x ->> 'full_name' = p_name;
$$;
grant execute on all functions in schema tests to anon, authenticated, service_role;

-- The acceptance setup, as the onboarding form sends it.
select set_config('t.windows', '[{"weekday":0,"start_time":"16:00","end_time":"18:00"},{"weekday":0,"start_time":"19:00","end_time":"21:00"}]', true);
select set_config('t.quals', '[{"program_id":"f3000000-0000-4000-8000-000000000001","language_code":"ar"},{"program_id":"f3000000-0000-4000-8000-000000000001","language_code":"en"},{"program_id":"f3000000-0000-4000-8000-000000000002","language_code":"ar"}]', true);

-- ===========================================================================
-- 1. Who may save teacher setup
-- ===========================================================================
select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot save teacher setup', 'academic administrators',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb)$$);
reset role;
select tests.login('f1000000-0000-4000-8000-000000000005');
select tests.expect_denied('finance cannot save teacher setup', 'academic administrators',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb)$$);
reset role;
select tests.login('f1000000-0000-4000-8000-000000000011');
select tests.expect_denied('a teacher cannot save their own setup', 'academic administrators',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb)$$);
reset role;
select tests.login_as('anon');
select tests.expect_denied('anonymous callers cannot save teacher setup', 'permission denied',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', '[]', '[]')$$);
reset role;
select tests.logout();

-- ===========================================================================
-- 2. Validation, and all-or-nothing saving
-- ===========================================================================
select tests.login('f1000000-0000-4000-8000-000000000004');
select tests.expect_denied('overlapping windows are refused', 'overlap',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo',
    '[{"weekday":0,"start_time":"16:00","end_time":"18:00"},{"weekday":0,"start_time":"17:30","end_time":"19:00"}]', current_setting('t.quals')::jsonb)$$, array['22023']);
select tests.expect_denied('a window ending before it starts is refused', 'start before its end',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo',
    '[{"weekday":0,"start_time":"18:00","end_time":"16:00"}]', current_setting('t.quals')::jsonb)$$, array['22023']);
select tests.expect_denied('hours without a time zone are refused', 'time zone',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', null, current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb)$$, array['22023']);
select tests.expect_denied('an unknown time zone is refused', 'Unknown time zone',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Mars/Olympus', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb)$$, array['22023']);
select tests.expect_denied('an unknown teaching language is refused', 'existing program and teaching language',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb,
    '[{"program_id":"f3000000-0000-4000-8000-000000000001","language_code":"xx"}]')$$, array['22023']);
-- Qualifications were valid in the refused calls above; none of them was kept.
select tests.expect_value('a refused save leaves no partial qualifications, hours or time zone',
  $$select (select count(*) from public.teacher_program_languages where teacher_id = 'f2000000-0000-4000-8000-000000000011')
    || '/' || (select count(*) from public.teacher_weekly_availability where teacher_id = 'f2000000-0000-4000-8000-000000000011')
    || '/' || coalesce((select timezone from public.teachers where id = 'f2000000-0000-4000-8000-000000000011'), 'none')$$, '0/0/none');
select tests.expect_value('a new teacher starts with every setup item missing',
  $$select (public.get_teacher_setup_status('f2000000-0000-4000-8000-000000000011') -> 'missing')::text$$, '["timezone", "hours", "qualification"]');

-- ===========================================================================
-- 3. One save completes the teacher; a retry changes nothing
-- ===========================================================================
select tests.expect_value('the complete setup saves in one call with nothing missing',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb) -> 'missing'$$, '[]');
select tests.expect_value('a retry of the same save keeps exactly the same rows',
  $$select (public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', current_setting('t.windows')::jsonb, current_setting('t.quals')::jsonb) -> 'profile' -> 'qualifications')::text <> ''
    and (select count(*) from public.teacher_program_languages where teacher_id = 'f2000000-0000-4000-8000-000000000011') = 3
    and (select count(*) from public.teacher_weekly_availability where teacher_id = 'f2000000-0000-4000-8000-000000000011') = 2
    and (select count(*) from public.teachers where profile_id = 'f1000000-0000-4000-8000-000000000011') = 1$$, 'true');
select tests.expect_value('the saved profile shows the program–language pairs, zone and both Sunday windows',
  $$select p ->> 'timezone' || ' | ' || (select string_agg(q ->> 'program_name' || ':' || (q ->> 'language_code'), ',' order by q ->> 'program_name', q ->> 'language_code') from jsonb_array_elements(p -> 'qualifications') q)
    || ' | ' || (select string_agg((w ->> 'weekday') || ' ' || (w ->> 'start_time') || '-' || (w ->> 'end_time'), ',' order by w ->> 'start_time') from jsonb_array_elements(p -> 'weekly') w)
    from public.get_teacher_scheduling_profile('f2000000-0000-4000-8000-000000000011') p$$,
  'Africa/Cairo | OB Islamic Studies:ar,OB Quran Reading:ar,OB Quran Reading:en | 0 16:00-18:00,0 19:00-21:00');
select tests.expect_value('Scheduling rules lists the teacher as ready without a second step',
  $$select not exists (select 1 from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'teachers') x where x ->> 'id' = 'f2000000-0000-4000-8000-000000000011')
    and exists (select 1 from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'teachers') x where x ->> 'id' = 'f2000000-0000-4000-8000-000000000012')$$, 'true');
select tests.expect_value('spoken languages on the profile never become qualifications (French)',
  $$select count(*)::text from public.teacher_program_languages where teacher_id = 'f2000000-0000-4000-8000-000000000011' and language_code = 'fr'$$, '0');
reset role;
select tests.logout();

-- ===========================================================================
-- 4. Matching from a learner's request (staff with booking access)
-- ===========================================================================
select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_value('Quran Reading in English: Teacher A is a confirmed match',
  $$select tests.matches('f3000000-0000-4000-8000-000000000001', 'en')$$, 'OB Teacher A');
select tests.expect_value('Islamic Studies in English: Teacher A is not a confirmed match',
  $$select tests.matches('f3000000-0000-4000-8000-000000000002', 'en')$$, '');
select tests.expect_value('Islamic Studies in English: Teacher A is reported as not qualified for this request, with complete setup',
  $$select (e -> 'missing')::text || ' ' || (e -> 'setup_missing')::text || ' ' ||
      (select string_agg(q ->> 'program_name' || ':' || (q ->> 'language_code'), ',' order by q ->> 'program_name', q ->> 'language_code') from jsonb_array_elements(e -> 'qualified_for') q)
    from tests.unqualified_entry('f3000000-0000-4000-8000-000000000002', 'en', 'OB Teacher A') e$$,
  '["qualification"] [] OB Islamic Studies:ar,OB Quran Reading:ar,OB Quran Reading:en');
select tests.expect_value('a teacher without any setup is reported as setup incomplete, with nothing qualified',
  $$select (e -> 'setup_missing')::text || ' ' || (e -> 'qualified_for')::text
    from tests.unqualified_entry('f3000000-0000-4000-8000-000000000002', 'en', 'OB Teacher B') e$$,
  '["timezone", "hours", "qualification"] []');

-- Learner availability Sunday 17:00-19:00 Cairo: only starts whose whole 30 minutes fit in 17:00-18:00.
select tests.expect_ok('staff record the learner''s Sunday 17:00-19:00 availability',
  $$select public.save_learner_availability(null, 'f4000000-0000-4000-8000-000000000001', 'Africa/Cairo', '[{"weekday":0,"start_time":"17:00","end_time":"19:00"}]')$$);
select tests.expect_value('30-minute starts offered with the learner fit fully inside 17:00-18:00',
  $$select tests.slots('f2000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000001')$$, '17:00,17:15,17:30');
select tests.expect_value('a 60-minute session fits only at 17:00',
  $$select tests.slots('f2000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000001', 60)$$, '17:00');
select tests.expect_value('without learner availability every start inside both windows is offered, marked unconfirmed',
  $$select tests.slots('f2000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000002') || ' ' ||
    (select bool_or((s ->> 'learner_confirmed')::boolean)::text from jsonb_array_elements(public.find_available_slots('f2000000-0000-4000-8000-000000000011', tests.week(), tests.week() + interval '1 day', 30, null, 'f4000000-0000-4000-8000-000000000002') -> 'slots') s)$$,
  '16:00,16:15,16:30,16:45,17:00,17:15,17:30,19:00,19:15,19:30,19:45,20:00,20:15,20:30 false');

-- Book 17:15 for the available learner.
select tests.expect_ok('a trial is booked at 17:15 Cairo',
  $$select set_config('t.class', public.book_trial_session('f4000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000001',
      current_setting('t.sun')::date, '17:15', 'Africa/Cairo', 30, null, null, 'ob-trial-1', null) ->> 'class_id', true)$$);
select tests.expect_value('the occupied 17:15-17:45 interval disappears for the next learner (starts 17:00-17:30 overlap it)',
  $$select tests.slots('f2000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000002')$$,
  '16:00,16:15,16:30,16:45,19:00,19:15,19:30,19:45,20:00,20:15,20:30');
select tests.expect_value('the booking appears exactly once on the timetable',
  $$select count(*)::text from jsonb_array_elements(public.list_timetable(tests.week(), tests.week() + interval '1 day', 'f2000000-0000-4000-8000-000000000011')) a
    where a ->> 'class_id' = current_setting('t.class')$$, '1');
reset role;
select tests.logout();

-- ===========================================================================
-- 5. Editing the teacher later: hours and one qualification
-- ===========================================================================
select tests.login('f1000000-0000-4000-8000-000000000004');
select tests.expect_ok('the manager removes the evening window and Quran Reading in English',
  $$select public.save_teacher_setup('f2000000-0000-4000-8000-000000000011', 'Africa/Cairo', '[{"weekday":0,"start_time":"16:00","end_time":"18:00"}]',
    '[{"program_id":"f3000000-0000-4000-8000-000000000001","language_code":"ar"},{"program_id":"f3000000-0000-4000-8000-000000000002","language_code":"ar"}]')$$);
reset role;
select tests.logout();
select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_value('after the edit, Quran Reading in English no longer matches Teacher A',
  $$select tests.matches('f3000000-0000-4000-8000-000000000001', 'en')$$, '');
select tests.expect_value('after the edit, Quran Reading in Arabic still matches Teacher A',
  $$select tests.matches('f3000000-0000-4000-8000-000000000001', 'ar')$$, 'OB Teacher A');
select tests.expect_value('after the edit, no evening starts are offered',
  $$select tests.slots('f2000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000002')$$, '16:00,16:15,16:30,16:45');
select tests.expect_value('the existing booking is unchanged by the edit',
  $$select status::text || ' ' || to_char(starts_at at time zone 'Africa/Cairo', 'HH24:MI') || ' ' || teacher_id::text from public.classes where id = current_setting('t.class')::uuid$$,
  'scheduled 17:15 f2000000-0000-4000-8000-000000000011');
reset role;
select tests.logout();

-- ===========================================================================
-- 6. Saving with incomplete setup
-- ===========================================================================
select tests.login('f1000000-0000-4000-8000-000000000004');
select tests.expect_value('qualifications without hours save and report exactly what is missing',
  $$select (public.save_teacher_setup('f2000000-0000-4000-8000-000000000012', null, '[]',
    '[{"program_id":"f3000000-0000-4000-8000-000000000001","language_code":"ar"}]') -> 'missing')::text$$, '["timezone", "hours"]');
select tests.expect_value('a time zone without hours reports hours missing',
  $$select (public.save_teacher_setup('f2000000-0000-4000-8000-000000000012', 'Asia/Riyadh', '[]', null) -> 'missing')::text$$, '["hours"]');
select tests.expect_value('an incomplete teacher stays on the Scheduling rules list',
  $$select (select x -> 'missing' from jsonb_array_elements(public.get_scheduling_readiness(12) -> 'teachers') x where x ->> 'id' = 'f2000000-0000-4000-8000-000000000012')::text$$, '["hours"]');
reset role;
select tests.logout();
select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_value('an incomplete teacher qualified for the pair is not offered as a configured match',
  $$select (select x ->> 'configured' from jsonb_array_elements(public.find_eligible_teachers('f3000000-0000-4000-8000-000000000001', 'ar', tests.week() - interval '1 day', tests.week() + interval '6 days', 30) -> 'teachers') x
    where x ->> 'full_name' = 'OB Teacher B')$$, 'false');
reset role;
select tests.logout();

-- ===========================================================================
-- 7. Enforced mode keeps refusing a teacher outside their qualification
-- ===========================================================================
update public.academy_scheduling_mode set mode = 'enforced', note = 'test' where id;
select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_denied('enforced: Teacher A cannot be booked for Islamic Studies in English', 'TEACHER_NOT_QUALIFIED',
  $$select public.book_trial_session('f4000000-0000-4000-8000-000000000003', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000002',
      current_setting('t.sun')::date, '16:00', 'Africa/Cairo', 30, null, null, 'ob-trial-enforced', null)$$, array['22023', 'P0001', '23514', '42501']);
reset role;
select tests.logout();

-- ===========================================================================
-- 8. Time zone check: same answers, from a private copy of pg_timezone_names
-- ===========================================================================
select tests.expect_value('the copy holds every name in pg_timezone_names',
  $$select ((select count(*) from public.academy_timezone_names) = (select count(*) from pg_timezone_names))::text$$, 'true');
select tests.expect_value('known, unknown and missing zones keep their answers',
  $$select concat_ws(',', public.academy_valid_timezone('Africa/Cairo')::text, public.academy_valid_timezone('America/New_York')::text,
    public.academy_valid_timezone('Mars/Olympus')::text, public.academy_valid_timezone('')::text, coalesce(public.academy_valid_timezone(null)::text, 'null'))$$, 'true,true,false,false,false');
delete from public.academy_timezone_names where name = 'Asia/Riyadh';
select tests.expect_value('a zone not in the copy (e.g. from a later tzdata update) is still accepted',
  $$select public.academy_valid_timezone('Asia/Riyadh')::text$$, 'true');
select tests.login('f1000000-0000-4000-8000-000000000004');
select tests.expect_denied('signed-in users cannot read the copy directly', 'permission denied',
  $$select count(*) from public.academy_timezone_names$$);
select tests.expect_value('signed-in users still get the time zone answer', $$select public.academy_valid_timezone('Africa/Cairo')::text$$, 'true');
reset role;
select tests.logout();

-- ===========================================================================
-- 9. One matching rule on every path that gives a learner a teacher
--    (preparation mode). Teacher A is fully set up: Quran Reading and Islamic
--    Studies in Arabic only (after section 5). Teacher B has no hours: setup
--    incomplete, so the labelled manual choice still applies to B.
-- ===========================================================================
update public.academy_scheduling_mode set mode = 'prepare', note = 'test' where id;
insert into public.programs (id, name, slug, program_type) values
  ('f3000000-0000-4000-8000-000000000003', 'OB Tajweed', 'ob-tajweed', 'quran');
insert into public.leads (id, full_name, whatsapp, country, program_id, program_name, source, form_type, lead_type, status, email, teaching_language, timezone) values
  ('f4000000-0000-4000-8000-000000000004', 'OB Lead Quran Arabic', '+201000002004', 'Egypt', 'f3000000-0000-4000-8000-000000000001', 'OB Quran Reading', 'website', 'free_trial', 'student', 'new', 'ob-lead4@test.local', 'ar', 'Africa/Cairo'),
  ('f4000000-0000-4000-8000-000000000005', 'OB Lead Enroll Islamic', '+201000002005', 'Egypt', 'f3000000-0000-4000-8000-000000000002', 'OB Islamic Studies', 'website', 'free_trial', 'student', 'new', 'ob-lead5@test.local', 'en', 'Africa/Cairo'),
  ('f4000000-0000-4000-8000-000000000006', 'OB Lead Enroll Manual', '+201000002006', 'Egypt', 'f3000000-0000-4000-8000-000000000002', 'OB Islamic Studies', 'website', 'free_trial', 'student', 'new', 'ob-lead6@test.local', 'en', 'Africa/Cairo'),
  ('f4000000-0000-4000-8000-000000000007', 'OB Lead Legacy Trial', '+201000002007', 'Egypt', 'f3000000-0000-4000-8000-000000000002', 'OB Islamic Studies', 'website', 'free_trial', 'student', 'new', 'ob-lead7@test.local', 'en', 'Africa/Cairo');
insert into public.students (id, student_name, program_id, status, learner_type, timezone, teaching_language) values
  ('f5000000-0000-4000-8000-000000000001', 'OB Student Islamic English', 'f3000000-0000-4000-8000-000000000002', 'active', 'adult', 'Africa/Cairo', 'en');
-- Rows from before this release are kept as they are, even where they would not match today.
set local session_replication_role = replica;
insert into public.students (id, student_name, program_id, status, learner_type, timezone, teaching_language, assigned_teacher_id) values
  ('f5000000-0000-4000-8000-000000000002', 'OB Student Legacy', 'f3000000-0000-4000-8000-000000000003', 'active', 'adult', 'Africa/Cairo', 'en', 'f2000000-0000-4000-8000-000000000011');
insert into public.free_trials (id, lead_id, program_id, trial_date, trial_time, status, timezone, duration_minutes) values
  ('f6000000-0000-4000-8000-000000000001', 'f4000000-0000-4000-8000-000000000007', 'f3000000-0000-4000-8000-000000000002', current_setting('t.sun')::date + 14, '10:00', 'scheduled', 'Africa/Cairo', 30);
insert into public.classes (id, session_type, student_id, teacher_id, program_id, teaching_language, class_date, start_time, end_time, duration_minutes, timezone, status, starts_at) values
  ('f7000000-0000-4000-8000-000000000001', 'regular', 'f5000000-0000-4000-8000-000000000002', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000003', null,
   current_setting('t.sun')::date + 7, '16:00', '16:30', 30, 'Africa/Cairo', 'scheduled', ((current_setting('t.sun')::date + 7)::text || ' 16:00')::timestamp at time zone 'Africa/Cairo');
set local session_replication_role = origin;

select tests.login('f1000000-0000-4000-8000-000000000002');
select tests.expect_value('the pickers get the same answer: A is not qualified for Islamic Studies in English, B is incomplete, A matches Quran Reading in Arabic',
  $$select concat_ws(',',
    public.get_teacher_setup_status('f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000002', 'en') ->> 'not_qualified',
    public.get_teacher_setup_status('f2000000-0000-4000-8000-000000000012', 'f3000000-0000-4000-8000-000000000002', 'en') ->> 'not_qualified',
    public.get_teacher_setup_status('f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000001', 'ar') ->> 'not_qualified')$$, 'true,false,false');
select tests.expect_denied('trial booking: a configured teacher with the wrong program–language pair is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.book_trial_session('f4000000-0000-4000-8000-000000000003', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000002',
      current_setting('t.sun')::date, '16:00', 'Africa/Cairo', 30, null, null, 'ob-mismatch-trial', 'en')$$, array['P0001']);
select tests.expect_value('...and nothing was saved',
  $$select (select count(*) from public.classes where booking_key = 'ob-mismatch-trial') + (select count(*) from public.free_trials where lead_id = 'f4000000-0000-4000-8000-000000000003' and teacher_id = 'f2000000-0000-4000-8000-000000000011')$$, '0');
select tests.expect_ok('trial booking: a configured teacher with the matching pair is booked',
  $$select public.book_trial_session('f4000000-0000-4000-8000-000000000004', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000001',
      current_setting('t.sun')::date, '16:00', 'Africa/Cairo', 30, null, null, 'ob-match-trial', 'ar')$$);
select tests.expect_ok('trial booking: an incompletely set-up teacher is still booked through the preparation workflow',
  $$select set_config('t.btrial', public.book_trial_session('f4000000-0000-4000-8000-000000000003', 'f2000000-0000-4000-8000-000000000012', 'f3000000-0000-4000-8000-000000000002',
      current_setting('t.sun')::date, '19:00', 'Africa/Cairo', 30, null, null, 'ob-incomplete-trial', 'en') ->> 'class_id', true)$$);
select tests.expect_denied('teacher change: reassigning that session to the configured, unqualified teacher is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.reassign_session_teacher(current_setting('t.btrial')::uuid, 'f2000000-0000-4000-8000-000000000011', 'cover')$$, array['P0001']);
select tests.expect_value('...and the session and its trial keep their teacher',
  $$select (select teacher_id::text from public.classes where id = current_setting('t.btrial')::uuid) || ' ' ||
    (select teacher_id::text from public.free_trials where class_id = current_setting('t.btrial')::uuid)$$,
  'f2000000-0000-4000-8000-000000000012 f2000000-0000-4000-8000-000000000012');
select tests.expect_denied('enrollment: enrolling with a configured, unqualified teacher is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.enroll_learner('f4000000-0000-4000-8000-000000000005', null, jsonb_build_object('student_name', 'OB Enrolled Islamic', 'learner_type', 'adult', 'student_email', 'ob-enrolled-islamic@test.local',
      'program_id', 'f3000000-0000-4000-8000-000000000002', 'start_date', current_setting('t.sun')::date, 'timezone', 'Africa/Cairo', 'teacher_id', 'f2000000-0000-4000-8000-000000000011',
      'schedule', jsonb_build_array(jsonb_build_object('dayOfWeek', 'Sunday', 'startTime', '16:30', 'durationMinutes', 30))))$$, array['P0001']);
select tests.expect_value('...and no student, schedule or class was saved',
  $$select (select count(*) from public.students where lead_id = 'f4000000-0000-4000-8000-000000000005')::text$$, '0');
select tests.expect_ok('enrollment: an incompletely set-up teacher is still accepted in preparation mode',
  $$select public.enroll_learner('f4000000-0000-4000-8000-000000000006', null, jsonb_build_object('student_name', 'OB Enrolled Manual', 'learner_type', 'adult', 'student_email', 'ob-enrolled-manual@test.local',
      'program_id', 'f3000000-0000-4000-8000-000000000002', 'start_date', current_setting('t.sun')::date, 'timezone', 'Africa/Cairo', 'teacher_id', 'f2000000-0000-4000-8000-000000000012'))$$);
reset role;
select tests.logout();

select tests.login('f1000000-0000-4000-8000-000000000004');
select tests.expect_denied('regular booking: a configured teacher with the wrong pair is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.book_regular_session('f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000011', 'f3000000-0000-4000-8000-000000000002', 'en',
      current_setting('t.sun')::date, '17:45', 'Africa/Cairo', 30, null, 'ob-mismatch-regular')$$, array['P0001']);
select tests.expect_denied('recurring schedule: a configured teacher with the wrong pair is refused', 'TEACHER_NOT_QUALIFIED',
  $$select public.replace_student_class_schedules('f5000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000011',
      'Africa/Cairo', '[{"dayOfWeek":"Sunday","startTime":"17:45","durationMinutes":15}]'::jsonb, current_setting('t.sun')::date, current_setting('t.sun')::date + 14, 'en')$$, array['P0001']);
select tests.expect_value('...and neither saved a class or a weekly schedule',
  $$select (select count(*) from public.classes where student_id = 'f5000000-0000-4000-8000-000000000001') || ' ' ||
    (select count(*) from public.class_schedules where student_id = 'f5000000-0000-4000-8000-000000000001')$$, '0 0');
select tests.expect_ok('reschedule: an existing session whose language was never recorded can still be moved',
  $$select public.reschedule_session('f7000000-0000-4000-8000-000000000001', current_setting('t.sun')::date + 7, '16:30', 'Africa/Cairo', 30, null, 'Family asked for later', null)$$);
reset role;
select tests.logout();

-- Direct writes (any writer) are held to the same rule when the teacher changes.
select tests.expect_denied('student assignment: setting the configured, unqualified teacher is refused', 'TEACHER_NOT_QUALIFIED',
  $$update public.students set assigned_teacher_id = 'f2000000-0000-4000-8000-000000000011' where id = 'f5000000-0000-4000-8000-000000000001'$$, array['P0001']);
select tests.expect_denied('lead assignment: setting the configured, unqualified teacher is refused', 'TEACHER_NOT_QUALIFIED',
  $$update public.leads set assigned_teacher_id = 'f2000000-0000-4000-8000-000000000011' where id = 'f4000000-0000-4000-8000-000000000003'$$, array['P0001']);
select tests.expect_ok('lead assignment: a matching configured teacher is accepted',
  $$update public.leads set assigned_teacher_id = 'f2000000-0000-4000-8000-000000000011' where id = 'f4000000-0000-4000-8000-000000000004'$$);
select tests.expect_denied('older trial without a session: setting the configured, unqualified teacher is refused', 'TEACHER_NOT_QUALIFIED',
  $$update public.free_trials set teacher_id = 'f2000000-0000-4000-8000-000000000011' where id = 'f6000000-0000-4000-8000-000000000001'$$, array['P0001']);
select tests.expect_ok('existing rows stay editable when their teacher does not change',
  $$update public.students set status = 'paused', assigned_teacher_id = assigned_teacher_id where id = 'f5000000-0000-4000-8000-000000000002'$$);
select tests.expect_value('existing appointments are kept: the legacy session moved, the earlier trial is unchanged',
  $$select (select to_char(starts_at at time zone 'Africa/Cairo', 'HH24:MI') || ' ' || teacher_id::text from public.classes where id = 'f7000000-0000-4000-8000-000000000001') || ' | ' ||
    (select status::text || ' ' || to_char(starts_at at time zone 'Africa/Cairo', 'HH24:MI') from public.classes where id = current_setting('t.class')::uuid)$$,
  '16:30 f2000000-0000-4000-8000-000000000011 | scheduled 17:15');

rollback;

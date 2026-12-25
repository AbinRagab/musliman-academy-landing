-- Phase 5F: "Assign later" never assigns the trial teacher (migration 20261226130000_enrollment_assign_later).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Everything is rolled back.
--
-- Checks: an empty teacher choice leaves the student without a teacher (no trial or lead fallback); the trial
-- teacher is used when chosen explicitly; another teacher can be chosen; weekly classes need a chosen teacher,
-- with a clear message; the legacy caller that sends no teacher_id keeps its default; scheduling mode unchanged.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

grant execute on all functions in schema tests to authenticated, service_role;

insert into auth.users (id, email) values
  ('f6000000-0000-4000-8000-000000000001', 'super@later.test'),
  ('f6000000-0000-4000-8000-000000000002', 'trial-teacher@later.test'),
  ('f6000000-0000-4000-8000-000000000003', 'other-teacher@later.test');
insert into public.profiles (id, full_name, email, role, status) values
  ('f6000000-0000-4000-8000-000000000001', 'Later Super', 'super@later.test', 'super_admin', 'active'),
  ('f6000000-0000-4000-8000-000000000002', 'Later Trial Teacher', 'trial-teacher@later.test', 'teacher', 'active'),
  ('f6000000-0000-4000-8000-000000000003', 'Later Other Teacher', 'other-teacher@later.test', 'teacher', 'active');
insert into public.teachers (id, profile_id, full_name, status) values
  ('f6100000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000002', 'Later Trial Teacher', 'active'),
  ('f6100000-0000-4000-8000-000000000003', 'f6000000-0000-4000-8000-000000000003', 'Later Other Teacher', 'active');
insert into public.programs (id, name, slug, program_type) values
  ('f6200000-0000-4000-8000-000000000001', 'Later Arabic', 'later-arabic', 'arabic');
insert into public.leads (id, full_name, whatsapp, country, program_id, program_name, source, form_type, lead_type, status, email, assigned_teacher_id)
select ('f6300000-0000-4000-8000-00000000000' || g)::uuid, 'Later Lead ' || g, '+2010000060' || g, 'Egypt', 'f6200000-0000-4000-8000-000000000001',
  'Later Arabic', 'website', 'free_trial', 'student', 'new', 'later' || g || '@later.test',
  case when g = 3 then 'f6100000-0000-4000-8000-000000000003'::uuid end
from generate_series(1, 7) g;
insert into public.free_trials (id, lead_id, teacher_id, program_id, trial_date, trial_time, status)
select ('f6400000-0000-4000-8000-00000000000' || g)::uuid, ('f6300000-0000-4000-8000-00000000000' || g)::uuid,
  'f6100000-0000-4000-8000-000000000002', 'f6200000-0000-4000-8000-000000000001', current_date - 2, '10:00', 'completed'
from generate_series(1, 7) g;
-- The teacher fallback is the same in both modes; run in preparation mode (the clean default and staging's mode)
-- so Phase 5D's enforced-mode enrolment checks do not mask it. Nothing in this suite changes the mode.
update public.academy_scheduling_mode set mode = 'prepare' where id;
select set_config('t.mode_before', (select mode from public.academy_scheduling_mode limit 1), true);

create function pg_temp.enrol(p_n int, p_extra jsonb) returns uuid language sql as $$
  select (public.enroll_learner(('f6300000-0000-4000-8000-00000000000' || p_n)::uuid, ('f6400000-0000-4000-8000-00000000000' || p_n)::uuid,
    jsonb_build_object('student_name', 'Later Learner ' || p_n, 'learner_type', 'adult', 'student_email', 'later' || p_n || '@later.test',
      'program_id', 'f6200000-0000-4000-8000-000000000001', 'level', 'A1', 'start_date', current_date + 1, 'timezone', 'Africa/Cairo') || p_extra) ->> 'student_id')::uuid
$$;
create function pg_temp.teacher_of(p_n int) returns text language sql as $$
  select coalesce(assigned_teacher_id::text, 'none') from public.students where lead_id = ('f6300000-0000-4000-8000-00000000000' || p_n)::uuid
$$;
grant execute on all functions in schema pg_temp to authenticated;

select tests.login('f6000000-0000-4000-8000-000000000001');
select tests.expect_ok('Assign later (teacher_id null) enrols the learner',
  $$select pg_temp.enrol(1, '{"teacher_id": null}'::jsonb)$$);
select tests.expect_ok('Assign later (teacher_id empty) enrols the learner',
  $$select pg_temp.enrol(2, '{"teacher_id": ""}'::jsonb)$$);
select tests.expect_ok('Assign later on a lead that has a preferred teacher enrols the learner',
  $$select pg_temp.enrol(3, '{"teacher_id": null}'::jsonb)$$);
select tests.expect_ok('the trial teacher chosen explicitly is accepted',
  $$select pg_temp.enrol(4, '{"teacher_id": "f6100000-0000-4000-8000-000000000002"}'::jsonb)$$);
select tests.expect_ok('another teacher chosen explicitly is accepted',
  $$select pg_temp.enrol(5, '{"teacher_id": "f6100000-0000-4000-8000-000000000003"}'::jsonb)$$);
select tests.expect_denied('weekly classes without a chosen teacher are refused with a clear message', 'Choose a permanent teacher before adding weekly classes',
  $$select pg_temp.enrol(6, jsonb_build_object('teacher_id', null, 'meeting_link', 'https://zoom.us/j/66606',
      'schedule', jsonb_build_array(jsonb_build_object('dayOfWeek', 'Monday', 'startTime', '17:00', 'durationMinutes', 30))))$$, array['22023']);
select tests.expect_ok('a caller that sends no teacher_id at all (legacy trial conversion) keeps the trial-teacher default',
  $$select pg_temp.enrol(7, '{}'::jsonb)$$);
reset role; select tests.logout();

select tests.expect_value('Assign later leaves no teacher (null, empty, and despite the lead''s preferred teacher)',
  $$select pg_temp.teacher_of(1) || '|' || pg_temp.teacher_of(2) || '|' || pg_temp.teacher_of(3)$$, 'none|none|none');
select tests.expect_value('explicit choices are kept: trial teacher, other teacher',
  $$select pg_temp.teacher_of(4) || '|' || pg_temp.teacher_of(5)$$, 'f6100000-0000-4000-8000-000000000002|f6100000-0000-4000-8000-000000000003');
select tests.expect_value('the refused enrolment created no student',
  $$select count(*)::text from public.students where lead_id = 'f6300000-0000-4000-8000-000000000006'$$, '0');
select tests.expect_value('the legacy caller still gets the trial teacher',
  $$select pg_temp.teacher_of(7)$$, 'f6100000-0000-4000-8000-000000000002');
select tests.expect_value('the activity log says no teacher was assigned yet',
  $$select count(*)::text from public.lead_activity_logs where lead_id = 'f6300000-0000-4000-8000-000000000001' and description like '%permanent teacher not yet assigned%'$$, '1');
select tests.expect_value('Assign later records no teacher-assignment history',
  $$select count(*)::text from public.student_teacher_assignments a join public.students s on s.id = a.student_id where s.lead_id in ('f6300000-0000-4000-8000-000000000001', 'f6300000-0000-4000-8000-000000000002', 'f6300000-0000-4000-8000-000000000003')$$, '0');
select tests.expect_value('scheduling mode unchanged',
  $$select mode from public.academy_scheduling_mode limit 1$$, current_setting('t.mode_before'));

rollback;

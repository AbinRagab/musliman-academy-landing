-- Phase 5D: teacher assignment by eligibility (migration 20261226120000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Structure --------------------------------------------------------------------------------------------------
select tests.expect_value('the history table has row level security',
  $$select relrowsecurity::text from pg_class where relname = 'student_teacher_assignments'$$, 'true');
select tests.expect_value('API roles can only read the history (no insert, update or delete); anon cannot read it',
  $$select bool_or(has_table_privilege(r, 'public.student_teacher_assignments', p))::text || '|' || has_table_privilege('anon', 'public.student_teacher_assignments', 'select')::text
    from unnest(array['anon', 'authenticated']) r, unnest(array['insert', 'update', 'delete']) p$$, 'false|false');
select tests.expect_value('public functions are security definer; anon cannot execute them',
  $$select bool_and(prosecdef)::text || '|' || bool_or(has_function_privilege('anon', oid, 'execute'))::text from pg_proc
    where proname in ('get_student_teacher_options', 'assign_student_teacher')$$, 'true|false');
select tests.expect_value('internal helpers are not executable by API roles',
  $$select bool_or(has_function_privilege('authenticated', oid, 'execute'))::text from pg_proc
    where proname in ('academy_student_teacher_eligibility', 'academy_students_teacher_record_change')$$, 'false');

-- Fixtures ---------------------------------------------------------------------------------------------------
create temporary table p5d_ctx on commit drop as
select (select id from public.programs order by name limit 1) as program_id,
  current_date + (8 - extract(isodow from current_date)::integer) as next_monday,
  (select row_to_json(m)::text from public.academy_scheduling_mode m) as mode_before;
grant select on p5d_ctx to authenticated;

insert into auth.users (id, email) values
  ('f5d00000-0000-4000-8000-000000000001', 'p5d-manager@test.local'),
  ('f5d00000-0000-4000-8000-000000000002', 'p5d-admissions@test.local'),
  ('f5d00000-0000-4000-8000-000000000003', 'p5d-finance@test.local'),
  ('f5d00000-0000-4000-8000-000000000004', 'p5d-suspended@test.local'),
  ('f5d00000-0000-4000-8000-000000000011', 'p5d-t-ready@test.local'),
  ('f5d00000-0000-4000-8000-000000000012', 'p5d-t-nohours@test.local'),
  ('f5d00000-0000-4000-8000-000000000013', 'p5d-t-arabic@test.local'),
  ('f5d00000-0000-4000-8000-000000000014', 'p5d-t-suspended@test.local'),
  ('f5d00000-0000-4000-8000-000000000015', 'p5d-t-busy@test.local'),
  ('f5d00000-0000-4000-8000-000000000016', 'p5d-t-narrow@test.local'),
  ('f5d00000-0000-4000-8000-000000000017', 'p5d-t-inactive@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f5d00000-0000-4000-8000-000000000001', 'P5D Manager', 'p5d-manager@test.local', 'academic_manager', 'active'),
  ('f5d00000-0000-4000-8000-000000000002', 'P5D Admissions', 'p5d-admissions@test.local', 'admissions', 'active'),
  ('f5d00000-0000-4000-8000-000000000003', 'P5D Finance', 'p5d-finance@test.local', 'finance', 'active'),
  ('f5d00000-0000-4000-8000-000000000004', 'P5D Suspended', 'p5d-suspended@test.local', 'academic_manager', 'suspended'),
  ('f5d00000-0000-4000-8000-000000000011', 'P5D Ready', 'p5d-t-ready@test.local', 'teacher', 'active'),
  ('f5d00000-0000-4000-8000-000000000012', 'P5D No Hours', 'p5d-t-nohours@test.local', 'teacher', 'active'),
  ('f5d00000-0000-4000-8000-000000000013', 'P5D Arabic Only', 'p5d-t-arabic@test.local', 'teacher', 'active'),
  ('f5d00000-0000-4000-8000-000000000014', 'P5D Suspended Account', 'p5d-t-suspended@test.local', 'teacher', 'suspended'),
  ('f5d00000-0000-4000-8000-000000000015', 'P5D Busy', 'p5d-t-busy@test.local', 'teacher', 'active'),
  ('f5d00000-0000-4000-8000-000000000016', 'P5D Narrow', 'p5d-t-narrow@test.local', 'teacher', 'active'),
  ('f5d00000-0000-4000-8000-000000000017', 'P5D Inactive', 'p5d-t-inactive@test.local', 'teacher', 'active')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.teachers (id, profile_id, full_name, status, timezone) values
  ('f5d10000-0000-4000-8000-000000000011', 'f5d00000-0000-4000-8000-000000000011', 'P5D Ready', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000012', 'f5d00000-0000-4000-8000-000000000012', 'P5D No Hours', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000013', 'f5d00000-0000-4000-8000-000000000013', 'P5D Arabic Only', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000014', 'f5d00000-0000-4000-8000-000000000014', 'P5D Suspended Account', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000015', 'f5d00000-0000-4000-8000-000000000015', 'P5D Busy', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000016', 'f5d00000-0000-4000-8000-000000000016', 'P5D Narrow', 'active', 'Africa/Cairo'),
  ('f5d10000-0000-4000-8000-000000000017', 'f5d00000-0000-4000-8000-000000000017', 'P5D Inactive', 'inactive', 'Africa/Cairo');
insert into public.teacher_program_languages (teacher_id, program_id, language_code)
select t, (select program_id from p5d_ctx), case when t = 'f5d10000-0000-4000-8000-000000000013'::uuid then 'ar' else 'en' end
from unnest(array['f5d10000-0000-4000-8000-000000000011', 'f5d10000-0000-4000-8000-000000000012', 'f5d10000-0000-4000-8000-000000000013',
  'f5d10000-0000-4000-8000-000000000014', 'f5d10000-0000-4000-8000-000000000015', 'f5d10000-0000-4000-8000-000000000016',
  'f5d10000-0000-4000-8000-000000000017']::uuid[]) t;
-- Every weekday 08:00-20:00 for all but "No Hours"; "Narrow" only 08:00-09:00.
insert into public.teacher_weekly_availability (teacher_id, weekday, start_time, end_time)
select t, d, '08:00', case when t = 'f5d10000-0000-4000-8000-000000000016'::uuid then '09:00'::time else '20:00'::time end
from unnest(array['f5d10000-0000-4000-8000-000000000011', 'f5d10000-0000-4000-8000-000000000013', 'f5d10000-0000-4000-8000-000000000014',
  'f5d10000-0000-4000-8000-000000000015', 'f5d10000-0000-4000-8000-000000000016', 'f5d10000-0000-4000-8000-000000000017']::uuid[]) t,
  generate_series(0, 6) d;

-- Learner: Monday 10:00 (Cairo), weekly class with the ready teacher. Another learner has Monday 10:00 with "Busy".
insert into public.students (id, student_name, status, learner_type, program_id, teaching_language, timezone) values
  ('f5d30000-0000-4000-8000-000000000001', 'P5D Learner', 'active', 'adult', (select program_id from p5d_ctx), 'en', 'Africa/Cairo'),
  ('f5d30000-0000-4000-8000-000000000002', 'P5D Busy Learner', 'active', 'adult', (select program_id from p5d_ctx), 'en', 'Africa/Cairo'),
  ('f5d30000-0000-4000-8000-000000000003', 'P5D No Language', 'active', 'adult', (select program_id from p5d_ctx), null, 'Africa/Cairo');
insert into public.class_schedules (id, student_id, program_id, teacher_profile_id, day_of_week, start_time, duration_minutes, timezone, status, teaching_language) values
  ('f5d40000-0000-4000-8000-000000000001', 'f5d30000-0000-4000-8000-000000000001', (select program_id from p5d_ctx), 'f5d00000-0000-4000-8000-000000000011', 'Monday', '10:00', 30, 'Africa/Cairo', 'active', 'en'),
  ('f5d40000-0000-4000-8000-000000000002', 'f5d30000-0000-4000-8000-000000000002', (select program_id from p5d_ctx), 'f5d00000-0000-4000-8000-000000000015', 'Monday', '10:00', 30, 'Africa/Cairo', 'active', 'en');
create temporary table p5d_sched_before on commit drop as
select id, teacher_profile_id, status, day_of_week, start_time from public.class_schedules where student_id = 'f5d30000-0000-4000-8000-000000000001';

-- Options: eligibility and reasons (academic manager) ---------------------------------------------------------
select tests.login('f5d00000-0000-4000-8000-000000000001');
create temporary table p5d_opts on commit drop as
select e ->> 'full_name' as name, (e ->> 'eligible')::boolean as eligible,
  (select string_agg(r ->> 'code', ',' order by r ->> 'code') from jsonb_array_elements(e -> 'reasons') r) as reasons
from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e
where e ->> 'full_name' like 'P5D %';
select tests.expect_value('a ready, qualified teacher with free matching hours is eligible',
  $$select eligible::text || '|' || coalesce(reasons, '') from p5d_opts where name = 'P5D Ready'$$, 'true|');
select tests.expect_value('no weekly availability: not eligible, reason availability',
  $$select eligible::text || '|' || reasons from p5d_opts where name = 'P5D No Hours'$$, 'false|availability');
select tests.expect_value('not set up for this program in this teaching language: not_qualified',
  $$select eligible::text || '|' || reasons from p5d_opts where name = 'P5D Arabic Only'$$, 'false|not_qualified');
select tests.expect_value('suspended dashboard account: reason account',
  $$select eligible::text || '|' || reasons from p5d_opts where name = 'P5D Suspended Account'$$, 'false|account');
select tests.expect_value('another class at the student''s weekly slot: schedule_conflict',
  $$select eligible::text || '|' || reasons from p5d_opts where name = 'P5D Busy'$$, 'false|schedule_conflict');
select tests.expect_value('the student''s slot is outside the teacher''s hours: outside_hours',
  $$select eligible::text || '|' || reasons from p5d_opts where name = 'P5D Narrow'$$, 'false|outside_hours');
select tests.expect_value('inactive teacher records are not offered',
  $$select count(*)::text from p5d_opts where name = 'P5D Inactive'$$, '0');
select tests.expect_value('eligible teachers are listed first',
  $$select ((public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers' -> 0 ->> 'eligible'))$$, 'true');
select tests.expect_value('reasons carry the time of the first problem and its time zone',
  $$select (r ? 'starts_at')::text || '|' || (r ->> 'timezone') from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e,
      jsonb_array_elements(e -> 'reasons') r where e ->> 'full_name' = 'P5D Busy'$$, 'true|Africa/Cairo');
select tests.expect_value('without a teaching language no teacher is eligible and the gap is named',
  $$select (o -> 'missing_context')::text || '|' || bool_or((e ->> 'eligible')::boolean)::text || '|' || min(e -> 'reasons' -> 0 ->> 'code')
    from (select public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000003') o) x, jsonb_array_elements(o -> 'teachers') e group by o$$,
  '["teaching_language"]|false|student_context');

-- Assignment ---------------------------------------------------------------------------------------------------
select tests.expect_denied('a short reason is refused', 'REASON_REQUIRED',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'short')$$, array['22023']);
select tests.expect_denied('an ineligible teacher is refused with the reasons', 'TEACHER_NOT_ELIGIBLE: availability',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000012', 'Trying the teacher without hours')$$, array['22023']);
select tests.expect_denied('a teacher with a conflicting class is refused', 'TEACHER_NOT_ELIGIBLE: schedule_conflict',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000015', 'Trying the busy teacher here')$$, array['22023']);
select tests.expect_ok('the manager assigns the eligible teacher',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Matches the weekly Monday class')$$);
select tests.expect_value('the student has the teacher; history records actor, reason and source',
  $$select (s.assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000011')::text || '|' || (a.from_teacher_id is null)::text || '|'
      || (a.actor_id = 'f5d00000-0000-4000-8000-000000000001')::text || '|' || a.reason || '|' || a.source
    from public.students s join public.student_teacher_assignments a on a.student_id = s.id where s.id = 'f5d30000-0000-4000-8000-000000000001'$$,
  'true|true|true|Matches the weekly Monday class|assignment');
select tests.expect_denied('assigning the same teacher again is refused', 'NO_CHANGE',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Same teacher once more please')$$, array['22023']);
select tests.expect_value('the options mark the current teacher and include the history',
  $$select (e ->> 'current') || '|' || jsonb_array_length(o -> 'history')::text
    from (select public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') o) x, jsonb_array_elements(o -> 'teachers') e
    where e ->> 'full_name' = 'P5D Ready'$$, 'true|1');
reset role; select tests.logout();
select tests.expect_value('schedules are unchanged by the assignment',
  $$select count(*)::text from public.class_schedules c join p5d_sched_before b using (id)
    where c.teacher_profile_id is not distinct from b.teacher_profile_id and c.status = b.status and c.day_of_week = b.day_of_week and c.start_time = b.start_time$$, '1');

-- Incomplete onboarding blocks new assignments only (clarification 4) -------------------------------------------
delete from public.teacher_weekly_availability where teacher_id = 'f5d10000-0000-4000-8000-000000000011';
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_value('the existing assignment stays when the teacher''s setup becomes incomplete; options explain it',
  $$select (s.assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000011')::text || '|' || (e ->> 'current') || '|' || (e ->> 'eligible') || '|' || (e -> 'reasons' -> 0 ->> 'code')
    from public.students s, jsonb_array_elements(public.get_student_teacher_options(s.id) -> 'teachers') e
    where s.id = 'f5d30000-0000-4000-8000-000000000001' and e ->> 'full_name' = 'P5D Ready'$$, 'true|true|false|availability');
reset role; select tests.logout();
select tests.expect_value('the weekly class is still active with its teacher',
  $$select status || '|' || (teacher_profile_id = 'f5d00000-0000-4000-8000-000000000011')::text from public.class_schedules where id = 'f5d40000-0000-4000-8000-000000000001'$$, 'active|true');
select tests.expect_value('Preparation Mode is unchanged',
  $$select ((select row_to_json(m)::text from public.academy_scheduling_mode m) is not distinct from (select mode_before from p5d_ctx))::text$$, 'true');
insert into public.teacher_weekly_availability (teacher_id, weekday, start_time, end_time)
select 'f5d10000-0000-4000-8000-000000000011', d, '08:00', '20:00' from generate_series(0, 6) d;

-- Time off is a warning, not a refusal --------------------------------------------------------------------------
insert into public.teacher_availability_exceptions (teacher_id, exception_date, kind)
select 'f5d10000-0000-4000-8000-000000000016', next_monday, 'time_off' from p5d_ctx;
update public.teacher_weekly_availability set end_time = '20:00' where teacher_id = 'f5d10000-0000-4000-8000-000000000016';
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_value('a teacher on time off for one of the next classes stays eligible with a warning',
  $$select (e ->> 'eligible') || '|' || (e -> 'warnings' -> 0 ->> 'code')
    from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e where e ->> 'full_name' = 'P5D Narrow'$$, 'true|time_off');
select tests.expect_value('time off is marked temporary with the affected classes; it is not a reason',
  $$select (e -> 'warnings' -> 0 ->> 'severity') || '|' || (e -> 'warnings' -> 0 ->> 'occurrences') || '|' || jsonb_array_length(e -> 'reasons')::text
    from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e where e ->> 'full_name' = 'P5D Narrow'$$, 'temporary|1|0');
select tests.expect_value('a clash is marked blocking with the number of affected classes (two Mondays in two weeks)',
  $$select (r ->> 'severity') || '|' || (r ->> 'occurrences') from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e,
      jsonb_array_elements(e -> 'reasons') r where e ->> 'full_name' = 'P5D Busy'$$, 'blocking|2');
select tests.expect_value('teacher-level reasons are blocking too',
  $$select string_agg(distinct r ->> 'severity', ',') from jsonb_array_elements(public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001') -> 'teachers') e,
      jsonb_array_elements(e -> 'reasons') r$$, 'blocking');
select tests.expect_ok('the manager unassigns with a reason',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', null, 'Teacher leaving the program')$$);
select tests.expect_value('unassigning is recorded',
  $$select (s.assigned_teacher_id is null)::text || '|' || count(a.*)::text from public.students s join public.student_teacher_assignments a on a.student_id = s.id
    where s.id = 'f5d30000-0000-4000-8000-000000000001' group by s.assigned_teacher_id$$, 'true|2');
reset role; select tests.logout();

-- Every other assignment path applies the same rule (safeguard 1) ---------------------------------------------------
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_denied('a direct update (Complete Setup) to an ineligible teacher is refused with the reasons', 'TEACHER_NOT_ELIGIBLE: availability',
  $$update public.students set assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000012' where id = 'f5d30000-0000-4000-8000-000000000002'$$, array['22023']);
select tests.expect_denied('a direct update to a teacher who clashes with the student''s class is refused', 'TEACHER_NOT_ELIGIBLE: schedule_conflict',
  $$update public.students set assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000015' where id = 'f5d30000-0000-4000-8000-000000000001'$$, array['22023']);
select tests.expect_ok('a direct update to an eligible teacher is allowed',
  $$update public.students set assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000015' where id = 'f5d30000-0000-4000-8000-000000000002'$$);
select tests.expect_value('it is recorded with the actor and source other',
  $$select source || '|' || (to_teacher_id = 'f5d10000-0000-4000-8000-000000000015')::text || '|' || (actor_id = 'f5d00000-0000-4000-8000-000000000001')::text
    from public.student_teacher_assignments where student_id = 'f5d30000-0000-4000-8000-000000000002'$$, 'other|true|true');
reset role; select tests.logout();
update public.academy_scheduling_mode set mode = 'enforced' where id;
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_denied('enforced scheduling: a new student saved with an ineligible teacher (enrolment) is refused', 'TEACHER_NOT_ELIGIBLE: account',
  $$insert into public.students (student_name, status, learner_type, program_id, teaching_language, timezone, assigned_teacher_id)
    values ('P5D Enrolled Ineligible', 'active', 'adult', (select program_id from p5d_ctx), 'en', 'Africa/Cairo', 'f5d10000-0000-4000-8000-000000000014')$$, array['22023']);
reset role; select tests.logout();
update public.academy_scheduling_mode set mode = 'prepare' where id;
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_ok('Preparation Mode: enrolment with an incompletely set-up teacher is still accepted, as before',
  $$insert into public.students (id, student_name, status, learner_type, program_id, teaching_language, timezone, assigned_teacher_id)
    values ('f5d30000-0000-4000-8000-000000000005', 'P5D Enrolled In Preparation', 'active', 'adult', (select program_id from p5d_ctx), 'en', 'Africa/Cairo', 'f5d10000-0000-4000-8000-000000000012')$$);
select tests.expect_denied('Preparation Mode: Complete Setup to an ineligible teacher is still refused', 'TEACHER_NOT_ELIGIBLE: availability',
  $$update public.students set assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000012' where id = 'f5d30000-0000-4000-8000-000000000002'$$, array['22023']);
select tests.expect_ok('a new student saved with an eligible teacher is allowed',
  $$insert into public.students (id, student_name, status, learner_type, program_id, teaching_language, timezone, assigned_teacher_id) values
    ('f5d30000-0000-4000-8000-000000000004', 'P5D Enrolled With Teacher', 'active', 'adult', (select program_id from p5d_ctx), 'en', 'Africa/Cairo', 'f5d10000-0000-4000-8000-000000000011')$$);
select tests.expect_value('a student saved with a teacher is recorded as enrolment',
  $$select source from public.student_teacher_assignments where student_id = 'f5d30000-0000-4000-8000-000000000004'$$, 'enrolment');
reset role; select tests.logout();
-- Booked weekly classes follow the booking rules (safeguard 2): Preparation Mode behaves exactly as before.
update public.academy_scheduling_mode set mode = 'prepare' where id;
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_ok('Preparation Mode: Set Schedule with a teacher whose hours are not set up is still saved, as before',
  $$select public.replace_student_class_schedules('f5d30000-0000-4000-8000-000000000003', (select program_id from p5d_ctx), 'f5d00000-0000-4000-8000-000000000012',
      'Africa/Cairo', '[{"dayOfWeek":"Tuesday","startTime":"11:00","durationMinutes":30}]'::jsonb, current_date, current_date + 14, 'en')$$);
select tests.expect_value('the booked teacher is recorded on the student, with the actor',
  $$select (s.assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000012')::text || '|' || a.source || '|' || (a.actor_id = 'f5d00000-0000-4000-8000-000000000001')::text
    from public.students s join public.student_teacher_assignments a on a.student_id = s.id where s.id = 'f5d30000-0000-4000-8000-000000000003'$$, 'true|other|true');
reset role; select tests.logout();
update public.academy_scheduling_mode set mode = 'enforced' where id;
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_denied('enforced scheduling: the booking rules still refuse that teacher, as before', 'AVAILABILITY|availability|hours|not set up|TEACHER',
  $$select public.replace_student_class_schedules('f5d30000-0000-4000-8000-000000000004', (select program_id from p5d_ctx), 'f5d00000-0000-4000-8000-000000000012',
      'Africa/Cairo', '[{"dayOfWeek":"Wednesday","startTime":"11:00","durationMinutes":30}]'::jsonb, current_date, current_date + 14, 'en')$$, array['22023', 'P0001']);
reset role; select tests.logout();
update public.academy_scheduling_mode set mode = (select (mode_before::jsonb ->> 'mode') from p5d_ctx) where id;
select tests.login('f5d00000-0000-4000-8000-000000000001');
select tests.expect_ok('updating other fields never re-checks an existing assignment',
  $$update public.students set student_name = 'P5D Renamed', assigned_teacher_id = assigned_teacher_id where id = 'f5d30000-0000-4000-8000-000000000004'$$);
select tests.expect_value('changes that do not touch the teacher add nothing',
  $$select count(*)::text from public.student_teacher_assignments where student_id = 'f5d30000-0000-4000-8000-000000000004'$$, '1');
reset role; select tests.logout();
update public.students set assigned_teacher_id = 'f5d10000-0000-4000-8000-000000000014' where id = 'f5d30000-0000-4000-8000-000000000003';
select tests.expect_value('database owner maintenance (no signed-in user) is recorded, not checked',
  $$select source || '|' || (actor_id is null)::text from public.student_teacher_assignments where student_id = 'f5d30000-0000-4000-8000-000000000003'
    order by created_at desc limit 1$$, 'other|true');

-- Roles -------------------------------------------------------------------------------------------------------
select tests.login('f5d00000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot read teacher options', 'Not allowed',
  $$select public.get_student_teacher_options('f5d30000-0000-4000-8000-000000000001')$$);
select tests.expect_denied('admissions cannot assign teachers', 'Not allowed',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Admissions trying to assign')$$);
select tests.expect_value('admissions cannot read the assignment history',
  $$select count(*)::text from public.student_teacher_assignments$$, '0');
reset role; select tests.logout();
select tests.login('f5d00000-0000-4000-8000-000000000003');
select tests.expect_denied('finance cannot assign teachers', 'Not allowed',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Finance trying to assign')$$);
reset role; select tests.logout();
select tests.login('f5d00000-0000-4000-8000-000000000011');
select tests.expect_denied('a teacher cannot assign themselves', 'Not allowed',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Teacher assigning themselves')$$);
reset role; select tests.logout();
select tests.login('f5d00000-0000-4000-8000-000000000004');
select tests.expect_denied('a suspended manager cannot assign teachers', 'Not allowed',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Suspended manager assigning')$$);
reset role; select tests.logout();
set local role anon;
select tests.expect_denied('anon cannot call the assignment function', 'permission denied',
  $$select public.assign_student_teacher('f5d30000-0000-4000-8000-000000000001', 'f5d10000-0000-4000-8000-000000000011', 'Anonymous assignment try')$$);
reset role;

rollback;

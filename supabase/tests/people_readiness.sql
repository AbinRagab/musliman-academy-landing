-- Phase 5B: readiness in the database (migration 20261226100000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

select tests.expect_value('readiness helpers and the summary are security invoker; the profile status is definer',
  $$select string_agg(proname || ':' || prosecdef::text, ',' order by proname) from pg_proc
    where proname in ('academy_student_readiness_missing', 'academy_teacher_readiness_missing', 'get_people_readiness_summary', 'get_student_profile_status')$$,
  'academy_student_readiness_missing:false,academy_teacher_readiness_missing:false,get_people_readiness_summary:false,get_student_profile_status:true');
select tests.expect_value('anon cannot execute any of them; authenticated can',
  $$select bool_or(has_function_privilege('anon', p.oid, 'execute'))::text || '|' || bool_and(has_function_privilege('authenticated', p.oid, 'execute'))::text
    from pg_proc p where proname in ('academy_student_readiness_missing', 'academy_teacher_readiness_missing', 'get_people_readiness_summary', 'get_student_profile_status')$$,
  'false|true');
select tests.expect_value('the migration adds no table and no policy',
  $$select count(*)::text from pg_class where relname ilike '%readiness%' and relkind = 'r'$$, '0');

-- Fixtures ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('f5b00000-0000-4000-8000-000000000001', 'p5b-admin@test.local'),
  ('f5b00000-0000-4000-8000-000000000002', 'p5b-manager@test.local'),
  ('f5b00000-0000-4000-8000-000000000003', 'p5b-teacher@test.local'),
  ('f5b00000-0000-4000-8000-000000000004', 'p5b-finance@test.local'),
  ('f5b00000-0000-4000-8000-000000000005', 'p5b-admissions@test.local'),
  ('f5b00000-0000-4000-8000-000000000006', 'p5b-suspended@test.local'),
  ('f5b00000-0000-4000-8000-000000000007', 'p5b-teacher2@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f5b00000-0000-4000-8000-000000000001', 'P5B Admin', 'p5b-admin@test.local', 'admin', 'active'),
  ('f5b00000-0000-4000-8000-000000000002', 'P5B Manager', 'p5b-manager@test.local', 'academic_manager', 'active'),
  ('f5b00000-0000-4000-8000-000000000003', 'P5B Teacher', 'p5b-teacher@test.local', 'teacher', 'active'),
  ('f5b00000-0000-4000-8000-000000000004', 'P5B Finance', 'p5b-finance@test.local', 'finance', 'active'),
  ('f5b00000-0000-4000-8000-000000000005', 'P5B Admissions', 'p5b-admissions@test.local', 'admissions', 'active'),
  ('f5b00000-0000-4000-8000-000000000006', 'P5B Suspended', 'p5b-suspended@test.local', 'academic_manager', 'suspended'),
  ('f5b00000-0000-4000-8000-000000000007', 'P5B Teacher 2', 'p5b-teacher2@test.local', 'teacher', 'suspended')
on conflict (id) do update set role = excluded.role, status = excluded.status;

create temporary table p5b_ctx on commit drop as select (select id from public.programs order by name limit 1) as program_id, 'en'::text as lang;
grant select on p5b_ctx to authenticated;

-- Teachers: ready (T1), no account (T2), suspended account (T3), no programs (T4), no availability (T5),
-- bad time zone (T6), inactive record (T7). T1 has no agreed weekly hours: optional, must not matter.
insert into public.teachers (id, profile_id, full_name, status, timezone, agreed_hours_per_week) values
  ('f5b10000-0000-4000-8000-000000000001', 'f5b00000-0000-4000-8000-000000000003', 'P5B T1 Ready', 'active', 'Africa/Cairo', null),
  ('f5b10000-0000-4000-8000-000000000002', null, 'P5B T2 No account', 'active', 'Africa/Cairo', 10),
  ('f5b10000-0000-4000-8000-000000000003', 'f5b00000-0000-4000-8000-000000000007', 'P5B T3 Suspended account', 'active', 'Africa/Cairo', 10),
  ('f5b10000-0000-4000-8000-000000000004', null, 'P5B T4 No programs', 'active', 'Africa/Cairo', 10),
  ('f5b10000-0000-4000-8000-000000000005', null, 'P5B T5 No availability', 'active', 'Africa/Cairo', 10),
  ('f5b10000-0000-4000-8000-000000000006', null, 'P5B T6 Bad zone', 'active', 'Mars/Phobos', 10),
  ('f5b10000-0000-4000-8000-000000000007', null, 'P5B T7 Inactive', 'inactive', 'Africa/Cairo', 10);
insert into public.teacher_program_languages (teacher_id, program_id, language_code)
  select t, (select program_id from p5b_ctx), 'en' from unnest(array[
    'f5b10000-0000-4000-8000-000000000001', 'f5b10000-0000-4000-8000-000000000002', 'f5b10000-0000-4000-8000-000000000003',
    'f5b10000-0000-4000-8000-000000000005', 'f5b10000-0000-4000-8000-000000000006', 'f5b10000-0000-4000-8000-000000000007']::uuid[]) t;
insert into public.teacher_weekly_availability (teacher_id, weekday, start_time, end_time)
  select t, 1, '09:00', '17:00' from unnest(array[
    'f5b10000-0000-4000-8000-000000000001', 'f5b10000-0000-4000-8000-000000000002', 'f5b10000-0000-4000-8000-000000000003',
    'f5b10000-0000-4000-8000-000000000004', 'f5b10000-0000-4000-8000-000000000006', 'f5b10000-0000-4000-8000-000000000007']::uuid[]) t;

-- Students: S1 ready adult with no optional fields; S2 ready child with a guardian; S3 child without a guardian;
-- S4 no learner type; S5 bad time zone; S6 only a paused schedule; S7 nothing set; S8 inactive.
insert into public.guardians (id, full_name, email) values ('f5b20000-0000-4000-8000-000000000001', 'P5B Guardian', 'p5b-guardian@test.local');
insert into public.students (id, student_name, status, learner_type, program_id, teaching_language, timezone, assigned_teacher_id, guardian_id)
  select v.id::uuid, v.name, v.status, v.kind, (select program_id from p5b_ctx), v.lang, v.zone,
    case when v.teacher then 'f5b10000-0000-4000-8000-000000000001'::uuid end, v.guardian::uuid
  from (values
    ('f5b30000-0000-4000-8000-000000000001', 'P5B S1 Ready adult', 'active', 'adult', 'en', 'Africa/Cairo', true, null),
    ('f5b30000-0000-4000-8000-000000000002', 'P5B S2 Ready child', 'active', 'child', 'en', 'Africa/Cairo', true, 'f5b20000-0000-4000-8000-000000000001'),
    ('f5b30000-0000-4000-8000-000000000003', 'P5B S3 Child no guardian', 'active', 'child', 'en', 'Africa/Cairo', true, null),
    ('f5b30000-0000-4000-8000-000000000004', 'P5B S4 No learner type', 'active', null, 'en', 'Africa/Cairo', true, null),
    ('f5b30000-0000-4000-8000-000000000005', 'P5B S5 Bad zone', 'active', 'adult', 'en', 'Mars/Phobos', true, null),
    ('f5b30000-0000-4000-8000-000000000006', 'P5B S6 Paused schedule', 'active', 'adult', 'en', 'Africa/Cairo', true, null),
    ('f5b30000-0000-4000-8000-000000000008', 'P5B S8 Inactive', 'inactive', 'adult', 'en', 'Africa/Cairo', true, null)
  ) as v(id, name, status, kind, lang, zone, teacher, guardian);
insert into public.students (id, student_name, status) values ('f5b30000-0000-4000-8000-000000000007', 'P5B S7 Nothing set', 'active');
update public.students set program_id = null where id = 'f5b30000-0000-4000-8000-000000000007';
insert into public.class_schedules (student_id, program_id, teacher_profile_id, day_of_week, start_time, teaching_language, status)
  select s, (select program_id from p5b_ctx), 'f5b00000-0000-4000-8000-000000000003', 'Monday', '10:00', 'en', st
  from (values
    ('f5b30000-0000-4000-8000-000000000001'::uuid, 'active'), ('f5b30000-0000-4000-8000-000000000002'::uuid, 'active'),
    ('f5b30000-0000-4000-8000-000000000003'::uuid, 'active'), ('f5b30000-0000-4000-8000-000000000004'::uuid, 'active'),
    ('f5b30000-0000-4000-8000-000000000005'::uuid, 'active'), ('f5b30000-0000-4000-8000-000000000006'::uuid, 'paused'),
    ('f5b30000-0000-4000-8000-000000000008'::uuid, 'active')) as v(s, st);
insert into public.payments (student_id, amount, currency, status, payment_date, sessions_included, sessions_remaining)
  values ('f5b30000-0000-4000-8000-000000000001', 100, 'USD', 'paid', current_date, 8, 5);

-- Student readiness (as the academic manager) -----------------------------------------------------------------
select tests.login('f5b00000-0000-4000-8000-000000000002');
select tests.expect_value('S1 adult with only the essentials is ready (age, level, parent, email, payment do not count)',
  $$select cardinality(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000001'))::text$$, '0');
select tests.expect_value('S2 child with a guardian is ready',
  $$select cardinality(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000002'))::text$$, '0');
select tests.expect_value('S3 child without a guardian misses only the guardian',
  $$select array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000003'), ',')$$, 'guardian');
select tests.expect_value('S4 without a learner type misses only the learner type',
  $$select array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000004'), ',')$$, 'learner_type');
select tests.expect_value('S5 with an unknown time zone misses the time zone',
  $$select array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000005'), ',')$$, 'timezone');
select tests.expect_value('S6 with only a paused schedule misses the schedule',
  $$select array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000006'), ',')$$, 'schedule');
select tests.expect_value('S7 with nothing set lists every essential in order',
  $$select array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000007'), ',')$$,
  'program,teaching_language,learner_type,teacher,timezone,schedule');

-- Teacher readiness ------------------------------------------------------------------------------------------
select tests.expect_value('T1 ready without agreed weekly hours (optional)',
  $$select cardinality(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000001'))::text$$, '0');
select tests.expect_value('T2 without an account misses the account',
  $$select array_to_string(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000002'), ',')$$, 'account');
select tests.expect_value('T3 with a suspended account misses the account',
  $$select array_to_string(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000003'), ',')$$, 'account');
select tests.expect_value('T4 misses account and programs',
  $$select array_to_string(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000004'), ',')$$, 'account,programs');
select tests.expect_value('T5 misses account and availability',
  $$select array_to_string(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000005'), ',')$$, 'account,availability');
select tests.expect_value('T6 misses account and time zone',
  $$select array_to_string(public.academy_teacher_readiness_missing('f5b10000-0000-4000-8000-000000000006'), ',')$$, 'account,timezone');

-- Summary equals an independent count of the same rules -------------------------------------------------------
create temporary table p5b_ref on commit drop as
  select
    (select count(*) from public.students s where coalesce(s.status, 'active') = 'active') as s_active,
    (select count(*) from public.students s where coalesce(s.status, 'active') = 'active'
      and s.program_id is not null and nullif(btrim(coalesce(s.teaching_language, '')), '') is not null and s.learner_type is not null
      and s.assigned_teacher_id is not null and s.timezone is not null and public.academy_valid_timezone(s.timezone)
      and exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active')
      and not (s.learner_type = 'child' and s.guardian_id is null)) as s_ready,
    (select count(*) from public.students s where coalesce(s.status, 'active') = 'active' and s.learner_type = 'child' and s.guardian_id is null) as s_guardian,
    (select count(*) from public.teachers t where coalesce(t.status, 'active') = 'active') as t_active,
    (select count(*) from public.teachers t where coalesce(t.status, 'active') = 'active'
      and exists (select 1 from public.profiles p where p.id = t.profile_id and p.status = 'active')
      and exists (select 1 from public.teacher_program_languages q where q.teacher_id = t.id)
      and exists (select 1 from public.teacher_weekly_availability w where w.teacher_id = t.id)
      and t.timezone is not null and public.academy_valid_timezone(t.timezone)) as t_ready;
select tests.expect_value('student totals equal the reference count (active, ready, needs setup, child without guardian)',
  $$select (x -> 'students' ->> 'active') || '|' || (x -> 'students' ->> 'ready') || '|' || (x -> 'students' ->> 'needs_setup') || '|' || coalesce(x -> 'students' -> 'missing' ->> 'guardian', '0')
    from (select public.get_people_readiness_summary() x) q$$,
  (select s_active || '|' || s_ready || '|' || (s_active - s_ready) || '|' || s_guardian from p5b_ref));
select tests.expect_value('teacher totals equal the reference count (active, ready, onboarding)',
  $$select (x -> 'teachers' ->> 'active') || '|' || (x -> 'teachers' ->> 'ready') || '|' || (x -> 'teachers' ->> 'onboarding')
    from (select public.get_people_readiness_summary() x) q$$,
  (select t_active || '|' || t_ready || '|' || (t_active - t_ready) from p5b_ref));

-- Profile status: separate statuses; finance only for roles that read payments ---------------------------------
select tests.expect_value('manager: readiness ready, academic active, account separate, no finance details',
  $$select (x -> 'readiness' ->> 'state') || '|' || (x ->> 'academic_status') || '|' || (x ->> 'account_status') || '|' || (x ->> 'finance_visible') || '|' || coalesce(x ->> 'payment', 'null')
    from (select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000001') x) q$$,
  'ready|active|no_email|false|null');
select tests.expect_value('an inactive student is inactive, not needing setup',
  $$select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000008') -> 'readiness' ->> 'state'$$, 'inactive');
select tests.expect_value('readiness does not depend on payment: S2 has none and is ready',
  $$select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000002') -> 'readiness' ->> 'state'$$, 'ready');
reset role; select tests.logout();

select tests.login('f5b00000-0000-4000-8000-000000000001');
select tests.expect_value('admin: payment and subscription shown as their own values',
  $$select (x -> 'payment' ->> 'status') || '|' || (x -> 'subscription' ->> 'sessions_remaining') || '|' || (x -> 'subscription' ->> 'sessions_included') || '|' || (x -> 'readiness' ->> 'state')
    from (select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000001') x) q$$,
  'paid|5|8|ready');
select tests.expect_value('admin: a student with no payment shows payment "none"',
  $$select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000002') -> 'payment' ->> 'status'$$, 'none');
reset role; select tests.logout();

-- Who may call what ------------------------------------------------------------------------------------------
select tests.login('f5b00000-0000-4000-8000-000000000003');
select tests.expect_value('teacher sees readiness of an assigned student only (policies apply)',
  $$select coalesce(array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000001'), ','), 'null') || '|' ||
           coalesce(array_to_string(public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000007'), ','), 'null')$$,
  '|null');
select tests.expect_denied('teacher cannot read the summary', 'Not allowed', $$select public.get_people_readiness_summary()$$);
select tests.expect_denied('teacher cannot read a profile status', 'Not allowed', $$select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

select tests.login('f5b00000-0000-4000-8000-000000000004');
select tests.expect_denied('finance cannot read the summary', 'Not allowed', $$select public.get_people_readiness_summary()$$);
reset role; select tests.logout();

select tests.login('f5b00000-0000-4000-8000-000000000005');
select tests.expect_denied('admissions cannot read the summary', 'Not allowed', $$select public.get_people_readiness_summary()$$);
reset role; select tests.logout();

select tests.login('f5b00000-0000-4000-8000-000000000006');
select tests.expect_denied('a suspended manager cannot read the summary', 'Not allowed', $$select public.get_people_readiness_summary()$$);
select tests.expect_denied('a suspended manager cannot read a profile status', 'Not allowed', $$select public.get_student_profile_status('f5b30000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anon cannot call the summary', 'permission denied', $$select public.get_people_readiness_summary()$$);
select tests.expect_denied('anon cannot call the student helper', 'permission denied', $$select public.academy_student_readiness_missing('f5b30000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

rollback;

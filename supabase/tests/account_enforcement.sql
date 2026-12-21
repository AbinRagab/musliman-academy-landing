-- Account status enforcement, required reasons, session revocation and atomic
-- deactivation (migration 20261221100000_enforce_account_status_and_reasons).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against
-- production. Everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

create function tests.audit_reason(p_target uuid) returns text language sql security definer set search_path = public as $$
  select coalesce(reason, 'no reason') from public.account_security_events where target_profile_id = p_target order by id desc limit 1
$$;
create function tests.session_count(p_user uuid) returns bigint language sql security definer set search_path = public as $$
  select count(*) from auth.sessions where user_id = p_user
$$;
grant execute on function tests.audit_reason(uuid) to authenticated, service_role;
grant execute on function tests.session_count(uuid) to authenticated, service_role;

------------------------------------------------------------------------------
-- Fixtures (database context)
------------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('d1000000-0000-4000-8000-000000000001', 'super@enf.test'),
  ('d1000000-0000-4000-8000-000000000002', 'admin@enf.test'),
  ('d1000000-0000-4000-8000-000000000003', 'teacher-active@enf.test'),
  ('d1000000-0000-4000-8000-000000000004', 'teacher-suspended@enf.test'),
  ('d1000000-0000-4000-8000-000000000005', 'teacher-record-off@enf.test'),
  ('d1000000-0000-4000-8000-000000000006', 'teacher-record-pending@enf.test'),
  ('d1000000-0000-4000-8000-000000000007', 'student@enf.test'),
  ('d1000000-0000-4000-8000-000000000008', 'teacher-to-deactivate@enf.test'),
  ('d1000000-0000-4000-8000-000000000009', 'student-to-deactivate@enf.test');

insert into public.profiles (id, full_name, email, role, status) values
  ('d1000000-0000-4000-8000-000000000001', 'Enf Super', 'super@enf.test', 'super_admin', 'active'),
  ('d1000000-0000-4000-8000-000000000002', 'Enf Admin', 'admin@enf.test', 'admin', 'active'),
  ('d1000000-0000-4000-8000-000000000003', 'Active Teacher', 'teacher-active@enf.test', 'teacher', 'active'),
  ('d1000000-0000-4000-8000-000000000004', 'Suspended Teacher', 'teacher-suspended@enf.test', 'teacher', 'suspended'),
  ('d1000000-0000-4000-8000-000000000005', 'Teacher Record Off', 'teacher-record-off@enf.test', 'teacher', 'active'),
  ('d1000000-0000-4000-8000-000000000006', 'Teacher Record Pending', 'teacher-record-pending@enf.test', 'teacher', 'active'),
  ('d1000000-0000-4000-8000-000000000007', 'Enf Student', 'student@enf.test', 'student', 'active'),
  ('d1000000-0000-4000-8000-000000000008', 'Teacher To Deactivate', 'teacher-to-deactivate@enf.test', 'teacher', 'active'),
  ('d1000000-0000-4000-8000-000000000009', 'Student To Deactivate', 'student-to-deactivate@enf.test', 'student', 'active');

insert into public.teachers (id, profile_id, full_name, status) values
  ('d2000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000003', 'Active Teacher', 'active'),
  ('d2000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000004', 'Suspended Teacher', 'active'),
  ('d2000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000005', 'Teacher Record Off', 'inactive'),
  ('d2000000-0000-4000-8000-000000000006', 'd1000000-0000-4000-8000-000000000006', 'Teacher Record Pending', 'pending'),
  ('d2000000-0000-4000-8000-000000000008', 'd1000000-0000-4000-8000-000000000008', 'Teacher To Deactivate', 'active'),
  ('d2000000-0000-4000-8000-0000000000ff', null, 'Teacher Without Account', 'active');

insert into public.students (id, student_name, profile_id, assigned_teacher_id, status) values
  ('d3000000-0000-4000-8000-000000000001', 'Learner Of Active', null, 'd2000000-0000-4000-8000-000000000003', 'active'),
  ('d3000000-0000-4000-8000-000000000002', 'Learner Of Suspended', null, 'd2000000-0000-4000-8000-000000000004', 'active'),
  ('d3000000-0000-4000-8000-000000000003', 'Learner Of Record Off', null, 'd2000000-0000-4000-8000-000000000005', 'active'),
  ('d3000000-0000-4000-8000-000000000004', 'Learner Of Pending Record', null, 'd2000000-0000-4000-8000-000000000006', 'active'),
  ('d3000000-0000-4000-8000-000000000008', 'Learner Of Deactivated', null, 'd2000000-0000-4000-8000-000000000008', 'active'),
  ('d3000000-0000-4000-8000-000000000009', 'Learner With Account', 'd1000000-0000-4000-8000-000000000009', null, 'active'),
  ('d3000000-0000-4000-8000-00000000000a', 'Learner Without Account', null, null, 'active');

insert into public.class_schedules (id, student_id, teacher_profile_id, day_of_week, start_time, status) values
  ('d4000000-0000-4000-8000-000000000003', 'd3000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000003', 'monday', '10:00', 'active'),
  ('d4000000-0000-4000-8000-000000000004', 'd3000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000004', 'monday', '11:00', 'active'),
  ('d4000000-0000-4000-8000-000000000008', 'd3000000-0000-4000-8000-000000000008', 'd1000000-0000-4000-8000-000000000008', 'tuesday', '12:00', 'active');

insert into public.classes (id, class_date, start_time, teacher_id, student_id, status) values
  ('d5000000-0000-4000-8000-000000000008', current_date + 7, '12:00', 'd2000000-0000-4000-8000-000000000008', 'd3000000-0000-4000-8000-000000000008', 'scheduled'),
  ('d5000000-0000-4000-8000-000000000009', current_date - 7, '12:00', 'd2000000-0000-4000-8000-000000000008', 'd3000000-0000-4000-8000-000000000008', 'completed');

insert into public.messages (id, sender_id, receiver_id, subject, body) values
  ('d6000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003', 'Hello', 'About a learner'),
  ('d6000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000004', 'Hello', 'About a learner');

insert into auth.sessions (id, user_id) values
  ('d7000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000008'),
  ('d7000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000008'),
  ('d7000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000009'),
  ('d7000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002');

------------------------------------------------------------------------------
-- A. Suspended teachers lose teacher access
------------------------------------------------------------------------------

select tests.login('d1000000-0000-4000-8000-000000000003'); -- active teacher
select tests.expect_value('active teacher resolves to their teacher record',
  $$select public.current_teacher_id()::text$$, 'd2000000-0000-4000-8000-000000000003');
select tests.expect_value('active teacher sees their assigned learner',
  $$select count(*)::text from public.students where id = 'd3000000-0000-4000-8000-000000000001'$$, '1');
select tests.expect_value('active teacher sees their class schedule',
  $$select count(*)::text from public.class_schedules where id = 'd4000000-0000-4000-8000-000000000003'$$, '1');
select tests.expect_value('active teacher reads their messages',
  $$select count(*)::text from public.messages where id = 'd6000000-0000-4000-8000-000000000003'$$, '1');
select tests.expect_ok('active teacher can send a message',
  $$insert into public.messages (sender_id, receiver_id, subject, body) values (auth.uid(), 'd1000000-0000-4000-8000-000000000002', 'Re', 'Reply')$$);
reset role; select tests.logout();

select tests.login('d1000000-0000-4000-8000-000000000004'); -- suspended teacher, session still valid
select tests.expect_value('suspended teacher has no teacher identity',
  $$select coalesce(public.current_teacher_id()::text, 'none')$$, 'none');
select tests.expect_value('suspended teacher cannot see their former learner',
  $$select count(*)::text from public.students where id = 'd3000000-0000-4000-8000-000000000002'$$, '0');
select tests.expect_value('suspended teacher cannot see their class schedule',
  $$select count(*)::text from public.class_schedules where id = 'd4000000-0000-4000-8000-000000000004'$$, '0');
select tests.expect_value('suspended teacher cannot read messages',
  $$select count(*)::text from public.messages$$, '0');
select tests.expect_denied('suspended teacher cannot send messages', 'row-level security',
  $$insert into public.messages (sender_id, receiver_id, subject, body) values (auth.uid(), 'd1000000-0000-4000-8000-000000000002', 'Hi', 'Hi')$$);
select tests.expect_value('suspended teacher cannot mark messages read (no rows)',
  $$with changed as (update public.messages set read_at = now() where receiver_id = auth.uid() returning 1) select count(*)::text from changed$$, '0');
select tests.expect_value('suspended teacher can still read their own profile (to show the suspension)',
  $$select status::text from public.profiles where id = auth.uid()$$, 'suspended');
reset role; select tests.logout();

select tests.login('d1000000-0000-4000-8000-000000000005'); -- active profile, teacher record deactivated
select tests.expect_value('a deactivated teacher record gives no teacher identity',
  $$select coalesce(public.current_teacher_id()::text, 'none')$$, 'none');
select tests.expect_value('a deactivated teacher record sees no learners',
  $$select count(*)::text from public.students where id = 'd3000000-0000-4000-8000-000000000003'$$, '0');
reset role; select tests.logout();

select tests.login('d1000000-0000-4000-8000-000000000006'); -- active profile, teacher record still 'pending'
select tests.expect_value('an active account whose teacher record was never updated keeps access',
  $$select public.current_teacher_id()::text || '|' || (select count(*) from public.students where id = 'd3000000-0000-4000-8000-000000000004')::text$$,
  'd2000000-0000-4000-8000-000000000006|1');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot call current_profile_is_active', 'permission denied for function current_profile_is_active',
  $$select public.current_profile_is_active()$$);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- B. Meaningful reasons
------------------------------------------------------------------------------

select tests.expect_value('reason rule',
  $$select string_agg(public.account_change_reason_is_meaningful(r)::text, ',' order by n) from (values
      (1, null), (2, ''), (3, '   '), (4, 'short'), (5, 'xxxxxxxxxx'), (6, '1234567890'), (7, 'ab ab ab ab ab'),
      (8, 'Family paused lessons'), (9, '  Teacher on leave  '), (10, 'تم إيقاف الحساب مؤقتا'), (11, 'استاد چھٹی پر ہے')) v(n, r)$$,
  'false,false,false,false,false,false,false,true,true,true,true');

select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_denied('set_account_access refuses a missing reason', 'A reason of at least 10 characters',
  $$select public.set_account_access('d1000000-0000-4000-8000-000000000007', p_status => 'inactive')$$, array['22023']);
select tests.expect_denied('set_account_access refuses a placeholder reason', 'A reason of at least 10 characters',
  $$select public.set_account_access('d1000000-0000-4000-8000-000000000007', p_status => 'inactive', p_reason => 'xxxxxxxxxx')$$, array['22023']);
select tests.expect_denied('a direct status change from the API needs a reason', 'A reason of at least 10 characters',
  $$update public.profiles set status = 'inactive' where id = 'd1000000-0000-4000-8000-000000000007'$$, array['22023']);
select tests.expect_ok('contact details still change without a reason',
  $$update public.profiles set phone = '+201000000777' where id = 'd1000000-0000-4000-8000-000000000007'$$);
select tests.expect_ok('an Arabic reason is accepted',
  $$select public.set_account_access('d1000000-0000-4000-8000-000000000007', p_status => 'inactive', p_reason => 'تم إيقاف الحساب مؤقتا')$$);
reset role; select tests.logout();
select tests.expect_value('the Arabic reason is on the audit row',
  $$select tests.audit_reason('d1000000-0000-4000-8000-000000000007')$$, 'تم إيقاف الحساب مؤقتا');

select tests.login_as('service_role');
select tests.expect_ok('service-role functions (create-user) change status without a reason',
  $$update public.profiles set status = 'active' where id = 'd1000000-0000-4000-8000-000000000007'$$);
reset role; select tests.logout();
select tests.expect_ok('database jobs (compliance suspension) change status without a reason',
  $$update public.profiles set status = 'suspended' where id = 'd1000000-0000-4000-8000-000000000007';
    update public.profiles set status = 'active' where id = 'd1000000-0000-4000-8000-000000000007'$$);

------------------------------------------------------------------------------
-- C. Atomic teacher deactivation (set_teacher_access) and session revocation
------------------------------------------------------------------------------

select tests.login('d1000000-0000-4000-8000-000000000003'); -- teacher
select tests.expect_denied('a teacher cannot deactivate a colleague', 'Teacher not found or not permitted',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-000000000008', false, 'Not my decision at all')$$);
reset role; select tests.logout();

select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_denied('set_teacher_access refuses a missing reason', 'A reason of at least 10 characters',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-000000000008', false, '')$$, array['22023']);
reset role; select tests.logout();
select tests.expect_value('a refused deactivation changes nothing',
  $$select t.status || '|' || p.status || '|' || tests.session_count(p.id)::text from public.teachers t join public.profiles p on p.id = t.profile_id
    where t.id = 'd2000000-0000-4000-8000-000000000008'$$, 'active|active|2');

select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_ok('admin deactivates a teacher with a reason',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-000000000008', false, 'Contract ended in December')$$);
reset role; select tests.logout();
select tests.expect_value('teacher record, account, schedules and future classes change together',
  $$select (select status from public.teachers where id = 'd2000000-0000-4000-8000-000000000008') || '|' ||
           (select status::text from public.profiles where id = 'd1000000-0000-4000-8000-000000000008') || '|' ||
           (select status from public.class_schedules where id = 'd4000000-0000-4000-8000-000000000008') || '|' ||
           (select status::text || ':' || cancellation_reason from public.classes where id = 'd5000000-0000-4000-8000-000000000008') || '|' ||
           (select status::text from public.classes where id = 'd5000000-0000-4000-8000-000000000009')$$,
  'inactive|inactive|archived|cancelled:Teacher deactivated|completed');
select tests.expect_value('the deactivated teacher is signed out (sessions removed)',
  $$select tests.session_count('d1000000-0000-4000-8000-000000000008')::text$$, '0');
select tests.expect_value('other accounts keep their sessions',
  $$select tests.session_count('d1000000-0000-4000-8000-000000000002')::text$$, '1');
select tests.expect_value('teacher deactivation is audited with its reason',
  $$select tests.audit_reason('d1000000-0000-4000-8000-000000000008')$$, 'Contract ended in December');

select tests.login('d1000000-0000-4000-8000-000000000008'); -- the deactivated teacher, old token
select tests.expect_value('the deactivated teacher''s old token sees no learners',
  $$select count(*)::text from public.students where id = 'd3000000-0000-4000-8000-000000000008'$$, '0');
reset role; select tests.logout();

select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_ok('admin reactivates the teacher with a reason',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-000000000008', true, 'Contract renewed for 2027')$$);
select tests.expect_ok('a teacher without an account can be deactivated',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-0000000000ff', false, 'Duplicate teacher record')$$);
reset role; select tests.logout();
select tests.expect_value('reactivation restores record and account (schedules stay archived)',
  $$select (select status from public.teachers where id = 'd2000000-0000-4000-8000-000000000008') || '|' ||
           (select status::text from public.profiles where id = 'd1000000-0000-4000-8000-000000000008') || '|' ||
           (select status from public.class_schedules where id = 'd4000000-0000-4000-8000-000000000008')$$, 'active|active|archived');

-- Atomicity: the account step is refused (only a Super Admin manages Super Admin accounts),
-- so the teacher record must not change either.
update public.teachers set profile_id = 'd1000000-0000-4000-8000-000000000001', status = 'active' where id = 'd2000000-0000-4000-8000-0000000000ff';
select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_denied('a refused account step rolls back the whole teacher change', 'Only a Super Admin',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-0000000000ff', false, 'Deactivate the duplicate')$$);
reset role; select tests.logout();
select tests.expect_value('the teacher record and the account are unchanged after the refused change',
  $$select (select status from public.teachers where id = 'd2000000-0000-4000-8000-0000000000ff') || '|' ||
           (select status::text from public.profiles where id = 'd1000000-0000-4000-8000-000000000001')$$, 'active|active');
update public.teachers set profile_id = null where id = 'd2000000-0000-4000-8000-0000000000ff';

------------------------------------------------------------------------------
-- D. Atomic student deactivation (deactivate_student_account)
------------------------------------------------------------------------------

select tests.login('d1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_denied('deactivate_student_account refuses a missing reason', 'A reason of at least 10 characters',
  $$select public.deactivate_student_account('d3000000-0000-4000-8000-000000000009', ' ')$$, array['22023']);
select tests.expect_ok('admin deactivates a learner with an account',
  $$select public.deactivate_student_account('d3000000-0000-4000-8000-000000000009', 'Family moved abroad')$$);
select tests.expect_ok('admin deactivates a learner without an account',
  $$select public.deactivate_student_account('d3000000-0000-4000-8000-00000000000a', 'Trial only, not enrolled')$$);
reset role; select tests.logout();
select tests.expect_value('learner record and account deactivate together, with the reason kept',
  $$select s.status || '|' || p.status::text || '|' || s.schedule_notes || '|' || tests.audit_reason(p.id) || '|' || tests.session_count(p.id)::text
    from public.students s join public.profiles p on p.id = s.profile_id where s.id = 'd3000000-0000-4000-8000-000000000009'$$,
  'inactive|inactive|Deactivation reason: Family moved abroad|Family moved abroad|0');

select tests.login('d1000000-0000-4000-8000-000000000003'); -- teacher
select tests.expect_denied('a teacher cannot deactivate a learner', 'Student not found or not permitted',
  $$select public.deactivate_student_account('d3000000-0000-4000-8000-000000000001', 'Not my decision at all')$$);
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot deactivate teachers', 'permission denied for function set_teacher_access',
  $$select public.set_teacher_access('d2000000-0000-4000-8000-000000000003', false, 'Anonymous attempt here')$$);
select tests.expect_denied('anonymous visitors cannot deactivate learners', 'permission denied for function deactivate_student_account',
  $$select public.deactivate_student_account('d3000000-0000-4000-8000-000000000001', 'Anonymous attempt here')$$);
reset role; select tests.logout();

rollback;

-- Profile privilege protection (migration 20261028100000, applied to production as the
-- 2026-11 security hotfix). Run only against a disposable LOCAL database with
-- `npm run test:db` (see DASHBOARD_SETUP.md); never against production.
--
-- Each check runs as a real database role with JWT claims, the way PostgREST runs API
-- requests: `authenticated` users, `anon` and `service_role`. Ordinary users are never
-- simulated with the service role. Everything runs in one transaction that is rolled
-- back, so the database is left unchanged.
--
-- Adapted from section A of supabase/tests/training_foundation_security.sql on
-- feature/training-lms-foundation, without the trainee role or training tables.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- The protection is installed as production has it.
select tests.expect_value('protection trigger is active on insert and update',
  $$select count(*)::text from pg_trigger
    where tgrelid = 'public.profiles'::regclass and tgname = 'profiles_protect_privileged_fields'
      and tgfoid = 'public.protect_profile_privileged_fields()'::regprocedure
      and tgenabled = 'O' and tgtype & 23 = 23$$, '1');
select tests.expect_value('protection function is security invoker',
  $$select (not prosecdef)::text from pg_proc where oid = 'public.protect_profile_privileged_fields()'::regprocedure$$, 'true');
select tests.expect_value('API roles cannot execute the protection function',
  $$select (has_function_privilege('anon', 'public.protect_profile_privileged_fields()', 'execute')
        or has_function_privilege('authenticated', 'public.protect_profile_privileged_fields()', 'execute'))::text$$, 'false');
select tests.expect_value('anon has no write privilege on profiles',
  $$select (has_table_privilege('anon', 'public.profiles', 'insert') or has_table_privilege('anon', 'public.profiles', 'update')
        or has_table_privilege('anon', 'public.profiles', 'delete') or has_table_privilege('anon', 'public.profiles', 'truncate'))::text$$, 'false');
select tests.expect_value('authenticated cannot truncate profiles but can still update',
  $$select has_table_privilege('authenticated', 'public.profiles', 'truncate')::text || '|' ||
           has_table_privilege('authenticated', 'public.profiles', 'update')::text$$, 'false|true');
select tests.expect_value('row level security is on for profiles',
  $$select relrowsecurity::text from pg_class where oid = 'public.profiles'::regclass$$, 'true');

-- Fixtures, created in the trusted context.
insert into auth.users (id, email) values
  ('a1000000-0000-4000-8000-000000000001', 'super@test.local'),
  ('a1000000-0000-4000-8000-000000000002', 'admin@test.local'),
  ('a1000000-0000-4000-8000-000000000003', 'manager@test.local'),
  ('a1000000-0000-4000-8000-000000000004', 'finance@test.local'),
  ('a1000000-0000-4000-8000-000000000005', 'teacher1@test.local'),
  ('a1000000-0000-4000-8000-000000000006', 'teacher2@test.local'),
  ('a1000000-0000-4000-8000-000000000007', 'student@test.local'),
  ('a1000000-0000-4000-8000-000000000008', 'student2@test.local'),
  ('a1000000-0000-4000-8000-000000000009', 'admissions@test.local'),
  ('a1000000-0000-4000-8000-00000000000b', 'oldadmin@test.local'),
  ('a1000000-0000-4000-8000-0000000000fa', 'created@test.local');

insert into public.profiles (id, full_name, email, role, status) values
  ('a1000000-0000-4000-8000-000000000001', 'Super Admin', 'super@test.local', 'super_admin', 'active'),
  ('a1000000-0000-4000-8000-000000000002', 'Admin', 'admin@test.local', 'admin', 'active'),
  ('a1000000-0000-4000-8000-000000000003', 'Academic Manager', 'manager@test.local', 'academic_manager', 'active'),
  ('a1000000-0000-4000-8000-000000000004', 'Finance', 'finance@test.local', 'finance', 'active'),
  ('a1000000-0000-4000-8000-000000000005', 'Teacher One', 'teacher1@test.local', 'teacher', 'active'),
  ('a1000000-0000-4000-8000-000000000006', 'Teacher Two', 'teacher2@test.local', 'teacher', 'active'),
  ('a1000000-0000-4000-8000-000000000007', 'Student', 'student@test.local', 'student', 'active'),
  ('a1000000-0000-4000-8000-000000000008', 'Student Two', 'student2@test.local', 'student', 'active'),
  ('a1000000-0000-4000-8000-000000000009', 'Admissions', 'admissions@test.local', 'admissions', 'active'),
  ('a1000000-0000-4000-8000-00000000000b', 'Inactive Admin', 'oldadmin@test.local', 'admin', 'inactive');

-- A security definer function that writes a caller-chosen role, standing in for any RPC
-- path that updates profiles on an end user's behalf.
create function public.tests_escalate_via_rpc(p_role public.user_role) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set role = p_role where id = auth.uid();
end $$;
grant execute on function public.tests_escalate_via_rpc(public.user_role) to authenticated;

------------------------------------------------------------------------------
-- Ordinary users cannot escalate
------------------------------------------------------------------------------

select tests.login('a1000000-0000-4000-8000-000000000007'); -- student
select tests.expect_denied('student cannot change own role to admin', 'Only active administrators',
  $$update public.profiles set role = 'admin' where id = auth.uid()$$);
select tests.expect_denied('student cannot change own role to super_admin', 'Only active administrators',
  $$update public.profiles set role = 'super_admin' where id = auth.uid()$$);
select tests.expect_denied('student cannot change own status', 'Only active administrators',
  $$update public.profiles set status = 'inactive' where id = auth.uid()$$);
select tests.expect_denied('student cannot change own email', 'Only active administrators',
  $$update public.profiles set email = 'new@test.local' where id = auth.uid()$$);
select tests.expect_denied('student cannot change own id', 'Only active administrators',
  $$update public.profiles set id = 'a1000000-0000-4000-8000-0000000000ff' where id = auth.uid()$$);
select tests.expect_denied('student cannot escalate through a security definer RPC', 'Only active administrators',
  $$select public.tests_escalate_via_rpc('super_admin')$$);
select tests.expect_value('student cannot update another user''s profile (no rows)',
  $$with changed as (update public.profiles set full_name = 'Hacked' where id = 'a1000000-0000-4000-8000-000000000008' returning 1) select count(*)::text from changed$$, '0');
select tests.expect_denied('student cannot delete another user''s profile', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'a1000000-0000-4000-8000-000000000008'$$);
select tests.expect_denied('student cannot create a profile', 'permission denied for table profiles',
  $$insert into public.profiles (id, full_name, email, role) values ('a1000000-0000-4000-8000-0000000000fd', 'x', 'x@test.local', 'admin')$$);
-- Legitimate self-service edits still work.
select tests.expect_ok('student can update allowed profile fields',
  $$update public.profiles set full_name = 'Student Renamed', phone = '+201000000000', avatar_url = 'a.png',
    timezone = 'Africa/Cairo', preferred_contact_method = 'email', preferred_language = 'ar',
    notification_preferences = '{"email": true}'::jsonb where id = auth.uid()$$);
reset role; select tests.logout();
select tests.expect_value('allowed fields were saved and protected fields are unchanged',
  $$select full_name || '|' || phone || '|' || timezone || '|' || preferred_contact_method || '|' || preferred_language || '|' || role || '|' || status || '|' || email
    from public.profiles where id = 'a1000000-0000-4000-8000-000000000007'$$,
  'Student Renamed|+201000000000|Africa/Cairo|email|ar|student|active|student@test.local');
select tests.expect_value('other user''s profile is unchanged',
  $$select full_name from public.profiles where id = 'a1000000-0000-4000-8000-000000000008'$$, 'Student Two');

select tests.login('a1000000-0000-4000-8000-000000000005'); -- teacher
select tests.expect_denied('teacher cannot activate or promote self', 'Only active administrators',
  $$update public.profiles set status = 'active', role = 'admin' where id = auth.uid()$$);
select tests.expect_denied('teacher cannot change own email', 'Only active administrators',
  $$update public.profiles set email = 'teacher@elsewhere.test' where id = auth.uid()$$);
select tests.expect_ok('teacher can update own phone',
  $$update public.profiles set phone = '+201111111111' where id = auth.uid()$$);
reset role; select tests.logout();

-- Staff roles below admin gain no profile-management rights.
select tests.login('a1000000-0000-4000-8000-000000000003'); -- academic manager
select tests.expect_value('academic manager cannot change another user''s role (no rows)',
  $$with changed as (update public.profiles set role = 'admin' where id = 'a1000000-0000-4000-8000-000000000007' returning 1) select count(*)::text from changed$$, '0');
select tests.expect_denied('academic manager cannot change own role', 'Only active administrators',
  $$update public.profiles set role = 'admin' where id = auth.uid()$$);
reset role; select tests.logout();

select tests.login('a1000000-0000-4000-8000-000000000004'); -- finance
select tests.expect_denied('finance cannot change own role', 'Only active administrators',
  $$update public.profiles set role = 'super_admin' where id = auth.uid()$$);
reset role; select tests.logout();

select tests.login('a1000000-0000-4000-8000-000000000009'); -- admissions
select tests.expect_denied('admissions cannot change own status', 'Only active administrators',
  $$update public.profiles set status = 'active', role = 'admin' where id = auth.uid()$$);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- Administrators (accountsService.updateUserRole / updateUserStatus)
------------------------------------------------------------------------------

select tests.login('a1000000-0000-4000-8000-000000000002'); -- admin
select set_config('app.account_change_reason', 'Privilege rule test with a reason', true); -- 20261221100000 requires reasons from API callers
select tests.expect_ok('admin can change a user''s role and status',
  $$update public.profiles set role = 'teacher', status = 'suspended' where id = 'a1000000-0000-4000-8000-000000000007'$$);
select tests.expect_ok('admin can correct a user''s email',
  $$update public.profiles set email = 'student-new@test.local' where id = 'a1000000-0000-4000-8000-000000000007'$$);
select tests.expect_ok('admin can deactivate a learner account (deactivateStudent)',
  $$update public.profiles set status = 'inactive' where id = 'a1000000-0000-4000-8000-000000000008'$$);
select tests.expect_ok('admin can deactivate and reactivate a teacher (updateTeacherStatus)',
  $$update public.profiles set status = 'inactive' where id = 'a1000000-0000-4000-8000-000000000006';
    update public.profiles set status = 'active' where id = 'a1000000-0000-4000-8000-000000000006'$$);
select tests.expect_denied('admin cannot grant super_admin', 'Only a Super Admin',
  $$update public.profiles set role = 'super_admin' where id = 'a1000000-0000-4000-8000-000000000007'$$);
select tests.expect_denied('admin cannot suspend a super_admin account', 'Only a Super Admin',
  $$update public.profiles set status = 'suspended' where id = 'a1000000-0000-4000-8000-000000000001'$$);
select tests.expect_denied('admin cannot demote a super_admin account', 'Only a Super Admin',
  $$update public.profiles set role = 'admin' where id = 'a1000000-0000-4000-8000-000000000001'$$);
select tests.expect_denied('admin cannot create a super_admin profile', 'permission denied for table profiles',
  $$insert into public.profiles (id, full_name, email, role) values ('a1000000-0000-4000-8000-0000000000fc', 'x', 'x2@test.local', 'super_admin')$$);
select tests.expect_denied('admin cannot change profile ids', 'Profile ids cannot be changed',
  $$update public.profiles set id = 'a1000000-0000-4000-8000-0000000000fe' where id = 'a1000000-0000-4000-8000-000000000009'$$);
reset role; select tests.logout();
select set_config('app.account_change_reason', '', true);
select tests.expect_value('admin changes were saved',
  $$select role || '|' || status || '|' || email from public.profiles where id = 'a1000000-0000-4000-8000-000000000007'$$,
  'teacher|suspended|student-new@test.local');
update public.profiles set role = 'student', status = 'active', email = 'student@test.local'
  where id = 'a1000000-0000-4000-8000-000000000007';

select tests.login('a1000000-0000-4000-8000-00000000000b'); -- inactive admin
-- Since 20261220100000 an inactive account has no role-based policy rights at all.
select tests.expect_value('inactive admin cannot change another user''s role (no rows)',
  $$with changed as (update public.profiles set role = 'teacher' where id = 'a1000000-0000-4000-8000-000000000007' returning 1) select count(*)::text from changed$$, '0');
select tests.expect_denied('inactive admin cannot reactivate self', 'Only active administrators',
  $$update public.profiles set status = 'active' where id = auth.uid()$$);
reset role; select tests.logout();

select tests.login('a1000000-0000-4000-8000-000000000001'); -- super admin
select set_config('app.account_change_reason', 'Privilege rule test with a reason', true); -- 20261221100000 requires reasons from API callers
select tests.expect_ok('super admin can grant and revoke super_admin',
  $$update public.profiles set role = 'super_admin' where id = 'a1000000-0000-4000-8000-000000000002';
    update public.profiles set role = 'admin' where id = 'a1000000-0000-4000-8000-000000000002'$$);
select tests.expect_ok('super admin can edit own non-protected fields',
  $$update public.profiles set phone = '+201222222222' where id = auth.uid()$$);
reset role; select tests.logout();
select set_config('app.account_change_reason', '', true);

------------------------------------------------------------------------------
-- Trusted contexts keep working
------------------------------------------------------------------------------

select tests.login_as('service_role');
select tests.expect_ok('service role (create-user Edge Function) can insert a profile',
  $$insert into public.profiles (id, full_name, email, role, status)
    select 'a1000000-0000-4000-8000-0000000000fa', 'Created', 'created@test.local', 'teacher', 'pending'$$);
select tests.expect_ok('service role can set roles and status',
  $$update public.profiles set role = 'finance', status = 'active' where id = 'a1000000-0000-4000-8000-0000000000fa'$$);
reset role; select tests.logout();

select tests.expect_ok('trusted database jobs (compliance suspension) can change status',
  $$update public.profiles set status = 'suspended' where id = 'a1000000-0000-4000-8000-000000000006' and role = 'teacher';
    update public.profiles set status = 'active' where id = 'a1000000-0000-4000-8000-000000000006'$$);

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot update profiles', 'permission denied for table profiles',
  $$update public.profiles set role = 'admin'$$);
select tests.expect_denied('anonymous visitors cannot delete profiles', 'permission denied for table profiles',
  $$delete from public.profiles$$);
reset role; select tests.logout();

rollback;

-- Privileged account protection and the account-security audit trail
-- (migration 20261220100000_protect_privileged_accounts). Run only against a disposable
-- LOCAL database with `npm run test:db`; never against production.
--
-- API callers are real database roles with JWT claims, as PostgREST runs them. The
-- "database" context is this session without claims (migrations, jobs, SQL editor); the
-- break-glass context is that session with app.account_break_glass_reason set.
-- Concurrency is covered separately by scripts/test-account-security-concurrency.mjs.
-- Everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

create function tests.audit_count() returns bigint language sql security definer set search_path = public as $$
  select count(*) from public.account_security_events
$$;
grant execute on function tests.audit_count() to anon, authenticated, service_role;

-- Fixtures (database context; each insert is itself audited as account_created).
insert into auth.users (id, email) values
  ('c1000000-0000-4000-8000-000000000001', 'super1@sec.test'),
  ('c1000000-0000-4000-8000-000000000002', 'super2@sec.test'),
  ('c1000000-0000-4000-8000-000000000003', 'admin@sec.test'),
  ('c1000000-0000-4000-8000-000000000004', 'admin-history@sec.test'),
  ('c1000000-0000-4000-8000-000000000005', 'suspended-admin@sec.test'),
  ('c1000000-0000-4000-8000-000000000006', 'inactive-admin@sec.test'),
  ('c1000000-0000-4000-8000-000000000007', 'pending-admin@sec.test'),
  ('c1000000-0000-4000-8000-000000000008', 'manager@sec.test'),
  ('c1000000-0000-4000-8000-000000000009', 'teacher@sec.test'),
  ('c1000000-0000-4000-8000-00000000000a', 'student@sec.test'),
  ('c1000000-0000-4000-8000-00000000000b', 'no-history@sec.test'),
  ('c1000000-0000-4000-8000-00000000000c', 'admin-leaver@sec.test'),
  ('c1000000-0000-4000-8000-00000000000d', 'created@sec.test'),
  ('c1000000-0000-4000-8000-00000000000e', 'rollback@sec.test');

insert into public.profiles (id, full_name, email, role, status) values
  ('c1000000-0000-4000-8000-000000000001', 'Super One', 'super1@sec.test', 'super_admin', 'active'),
  ('c1000000-0000-4000-8000-000000000002', 'Super Two', 'super2@sec.test', 'super_admin', 'active'),
  ('c1000000-0000-4000-8000-000000000003', 'Admin', 'admin@sec.test', 'admin', 'active'),
  ('c1000000-0000-4000-8000-000000000004', 'Admin With History', 'admin-history@sec.test', 'admin', 'active'),
  ('c1000000-0000-4000-8000-000000000005', 'Suspended Admin', 'suspended-admin@sec.test', 'admin', 'suspended'),
  ('c1000000-0000-4000-8000-000000000006', 'Inactive Admin', 'inactive-admin@sec.test', 'admin', 'inactive'),
  ('c1000000-0000-4000-8000-000000000007', 'Pending Admin', 'pending-admin@sec.test', 'admin', 'pending'),
  ('c1000000-0000-4000-8000-000000000008', 'Manager', 'manager@sec.test', 'academic_manager', 'active'),
  ('c1000000-0000-4000-8000-000000000009', 'Teacher', 'teacher@sec.test', 'teacher', 'active'),
  ('c1000000-0000-4000-8000-00000000000a', 'Student', 'student@sec.test', 'student', 'active'),
  ('c1000000-0000-4000-8000-00000000000b', 'No History', 'no-history@sec.test', 'teacher', 'pending'),
  ('c1000000-0000-4000-8000-00000000000c', 'Admin Leaver', 'admin-leaver@sec.test', 'admin', 'active'),
  ('c1000000-0000-4000-8000-00000000000e', 'Rollback User', 'rollback@sec.test', 'student', 'pending');

-- Financial and session history attributed to "Admin With History".
insert into public.teachers (id, profile_id, full_name, status) values
  ('c2000000-0000-4000-8000-000000000009', 'c1000000-0000-4000-8000-000000000009', 'Teacher', 'active');
insert into public.teacher_pay_rates (id, teacher_id, hourly_rate, currency, effective_from, created_by) values
  ('c3000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000009', 12.50, 'USD', current_date - 30, 'c1000000-0000-4000-8000-000000000004');
insert into public.classes (id, class_date, start_time, duration_minutes, timezone, status, created_by, completed_by) values
  ('c4000000-0000-4000-8000-000000000001', current_date - 3, '10:00', 30, 'Africa/Cairo', 'completed',
   'c1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000004');
insert into public.leads (id, full_name) values ('c5000000-0000-4000-8000-000000000001', 'Security Test Lead');

select tests.expect_value('fixture profiles were audited as account_created in the database context',
  $$select count(*)::text from public.account_security_events
    where action = 'account_created' and actor_context = 'database' and target_email like '%@sec.test'$$, '13');

------------------------------------------------------------------------------
-- A. Profile deletion
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-00000000000a'); -- student
select tests.expect_denied('student cannot delete a profile', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000009'$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000008'); -- academic manager
select tests.expect_denied('academic manager cannot delete a profile', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000a'$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000003'); -- active admin
select tests.expect_denied('admin cannot delete a Super Admin', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000001'$$);
select tests.expect_denied('admin cannot delete another admin', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000c'$$);
select tests.expect_denied('admin cannot delete a student', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000a'$$);
select tests.expect_denied('admin cannot bulk-delete every profile', 'permission denied for table profiles',
  $$delete from public.profiles$$);
select tests.expect_denied('admin cannot delete own profile', 'permission denied for table profiles',
  $$delete from public.profiles where id = auth.uid()$$);
select tests.expect_denied('admin cannot truncate profiles', 'permission denied for table profiles',
  $$truncate public.profiles cascade$$);
select tests.expect_denied('admin cannot delete auth users', 'permission denied for table users',
  $$delete from auth.users where id = 'c1000000-0000-4000-8000-000000000001'$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000005'); -- suspended admin, token still valid
select tests.expect_denied('suspended admin cannot delete a Super Admin', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000002'$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000001'); -- super admin
select tests.expect_denied('Super Admin cannot delete profiles through the API either', 'permission denied for table profiles',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000b'$$);
reset role; select tests.logout();

select tests.expect_value('no profile was deleted by any API caller',
  $$select count(*)::text from public.profiles where email like '%@sec.test'$$, '13');

-- Backend paths (service role, GoTrue cascades, jobs): Super Admins and history are kept.
select tests.login_as('service_role');
select tests.expect_denied('service role cannot delete a Super Admin profile', 'Super Admin accounts cannot be deleted',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000002'$$);
select tests.expect_denied('service role cannot delete an account referenced by financial history', 'appears in academy history',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000004'$$, array['23503']);
select tests.expect_ok('service role can remove an account with no history',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000b'$$);
reset role; select tests.logout();
select tests.expect_value('removal of an account with no history is audited with a snapshot',
  $$select action || '|' || actor_context || '|' || target_full_name || '|' || target_email || '|' || old_role || '|' || old_status || '|' || coalesce(new_role::text, '-')
    from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-00000000000b' and action = 'account_deleted'$$,
  'account_deleted|service_role|No History|no-history@sec.test|teacher|pending|-');

select tests.expect_denied('deleting a Super Admin''s auth user (GoTrue or Studio) cascades into the guard', 'Super Admin accounts cannot be deleted',
  $$delete from auth.users where id = 'c1000000-0000-4000-8000-000000000002'$$);
select tests.expect_denied('deleting the auth user of an account with session history is refused', 'appears in academy history',
  $$delete from auth.users where id = 'c1000000-0000-4000-8000-000000000004'$$, array['23503']);
select tests.expect_ok('create-user rollback (deleting a just-created auth user) still works',
  $$delete from auth.users where id = 'c1000000-0000-4000-8000-00000000000e'$$);
select tests.expect_value('the rolled-back profile is gone and its removal audited',
  $$select (select count(*) from public.profiles where id = 'c1000000-0000-4000-8000-00000000000e')::text || '|' ||
           (select count(*) from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-00000000000e' and action = 'account_deleted')::text$$, '0|1');

------------------------------------------------------------------------------
-- B. Financial and session history is preserved
------------------------------------------------------------------------------

select tests.expect_value('pay rate still attributed to its author',
  $$select created_by::text from public.teacher_pay_rates where id = 'c3000000-0000-4000-8000-000000000001'$$,
  'c1000000-0000-4000-8000-000000000004');
select tests.expect_value('completed session still attributed to who created and completed it',
  $$select created_by::text || '|' || completed_by::text from public.classes where id = 'c4000000-0000-4000-8000-000000000001'$$,
  'c1000000-0000-4000-8000-000000000004|c1000000-0000-4000-8000-000000000004');
select tests.expect_value('the account with history still exists',
  $$select count(*)::text from public.profiles where id = 'c1000000-0000-4000-8000-000000000004'$$, '1');

------------------------------------------------------------------------------
-- C. Suspended, inactive and pending staff with valid sessions have no privileges
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000003'); -- active admin, for comparison
select tests.expect_value('active admin holds admin rights',
  $$select public.get_current_user_role()::text || '|' || public.is_admin_role()::text || '|' || public.is_admin()::text$$, 'admin|true|true');
select tests.expect_value('active admin sees the lead', $$select count(*)::text from public.leads where id = 'c5000000-0000-4000-8000-000000000001'$$, '1');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000005'); -- suspended admin
select tests.expect_value('suspended admin has no role in policy checks',
  $$select coalesce(public.get_current_user_role()::text, 'none') || '|' || public.is_admin_role()::text || '|' || public.is_admin()::text$$, 'none|false|false');
select tests.expect_value('suspended admin sees only their own profile',
  $$select count(*)::text from public.profiles where email like '%@sec.test'$$, '1');
select tests.expect_value('suspended admin cannot read leads', $$select count(*)::text from public.leads where id = 'c5000000-0000-4000-8000-000000000001'$$, '0');
select tests.expect_value('suspended admin cannot change another user''s role (no rows)',
  $$with changed as (update public.profiles set role = 'teacher' where id = 'c1000000-0000-4000-8000-00000000000a' returning 1) select count(*)::text from changed$$, '0');
select tests.expect_value('suspended admin cannot edit another user''s details (no rows)',
  $$with changed as (update public.profiles set full_name = 'Renamed' where id = 'c1000000-0000-4000-8000-00000000000a' returning 1) select count(*)::text from changed$$, '0');
select tests.expect_denied('suspended admin cannot use set_account_access', 'Account not found or not permitted',
  $$select public.set_account_access('c1000000-0000-4000-8000-00000000000a', p_status => 'inactive', p_reason => 'Suspended admin attempt')$$);
select tests.expect_denied('suspended admin cannot reactivate self', 'Only active administrators',
  $$update public.profiles set status = 'active' where id = auth.uid()$$);
select tests.expect_value('suspended admin cannot read the audit trail', $$select count(*)::text from public.account_security_events$$, '0');
select tests.expect_ok('suspended admin can still update own contact details',
  $$update public.profiles set phone = '+201000000005' where id = auth.uid()$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000006'); -- inactive admin
select tests.expect_value('inactive admin has no admin rights or lead access',
  $$select public.is_admin_role()::text || '|' || (select count(*) from public.leads where id = 'c5000000-0000-4000-8000-000000000001')::text$$, 'false|0');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000007'); -- pending admin
select tests.expect_value('pending admin has no admin rights or lead access',
  $$select public.is_admin_role()::text || '|' || (select count(*) from public.leads where id = 'c5000000-0000-4000-8000-000000000001')::text$$, 'false|0');
reset role; select tests.logout();

------------------------------------------------------------------------------
-- D. Escalation attempts
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000003'); -- admin
select tests.expect_denied('admin cannot grant Super Admin through set_account_access', 'Only a Super Admin',
  $$select public.set_account_access('c1000000-0000-4000-8000-00000000000c', p_role => 'super_admin', p_reason => 'Promote to owner role')$$);
select tests.expect_denied('admin cannot promote self to Super Admin', 'Only a Super Admin',
  $$update public.profiles set role = 'super_admin' where id = auth.uid()$$);
select tests.expect_denied('admin cannot demote a Super Admin', 'Only a Super Admin',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000001', p_role => 'admin', p_reason => 'Demote the owner account')$$);
select tests.expect_denied('admin cannot suspend a Super Admin', 'Only a Super Admin',
  $$update public.profiles set status = 'suspended' where id = 'c1000000-0000-4000-8000-000000000002'$$);
select tests.expect_denied('admin cannot create a profile (no re-creating a removed account with another role)', 'permission denied for table profiles',
  $$insert into public.profiles (id, full_name, email, role) values ('c1000000-0000-4000-8000-00000000000d', 'X', 'created@sec.test', 'student')$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000009'); -- teacher
select tests.expect_denied('teacher cannot promote self through set_account_access', 'Only active administrators',
  $$select public.set_account_access(auth.uid(), p_role => 'admin', p_reason => 'Self promotion attempt')$$);
select tests.expect_value('teacher cannot change another account (no rows)',
  $$with changed as (update public.profiles set role = 'admin' where id = 'c1000000-0000-4000-8000-00000000000a' returning 1) select count(*)::text from changed$$, '0');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot call set_account_access', 'permission denied for function set_account_access',
  $$select public.set_account_access('c1000000-0000-4000-8000-00000000000a', p_role => 'admin')$$);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- E. Authorized role and status changes, account creation and deactivation
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000003'); -- admin
select tests.expect_ok('admin deactivates a learner account with a reason',
  $$select public.set_account_access('c1000000-0000-4000-8000-00000000000a', p_status => 'inactive', p_reason => 'Family paused lessons')$$);
-- 20261221100000: API callers must give a reason; direct role or status updates are refused.
select tests.expect_denied('admin cannot change a role directly without a reason', 'A reason of at least 10 characters',
  $$update public.profiles set role = 'admissions' where id = 'c1000000-0000-4000-8000-000000000008'$$, array['22023']);
select tests.expect_denied('admin cannot change a status directly without a reason', 'A reason of at least 10 characters',
  $$update public.profiles set status = 'inactive' where id = 'c1000000-0000-4000-8000-000000000009'$$, array['22023']);
select tests.expect_ok('admin changes a role with a reason (accountsService.updateUserRole)',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000008', p_role => 'admissions', p_reason => 'Moved to the admissions team')$$);
select tests.expect_ok('admin deactivates and reactivates a teacher with reasons',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000009', p_status => 'inactive', p_reason => 'Teacher on extended leave');
    select public.set_account_access('c1000000-0000-4000-8000-000000000009', p_status => 'active', p_reason => 'Teacher back from leave')$$);
select tests.expect_ok('admin activates a pending account with a reason',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000007', p_status => 'active', p_reason => 'Onboarding checks complete')$$);
select tests.expect_ok('admin edits own phone without an audit entry', $$update public.profiles set phone = '+201000000003' where id = auth.uid()$$);
reset role; select tests.logout();

select tests.expect_value('reasoned deactivation audited with actor, target, old/new values and reason',
  $$select action || '|' || array_to_string(changed_fields, ',') || '|' || old_status || '>' || new_status || '|' || old_role || '>' || new_role || '|' ||
           actor_profile_id || '|' || actor_full_name || '|' || actor_role || '|' || actor_context || '|' || reason
    from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-00000000000a' order by id desc limit 1$$,
  'status_changed|status|active>inactive|student>student|c1000000-0000-4000-8000-000000000003|Admin|admin|authenticated|Family paused lessons');
select tests.expect_value('role change audited with its reason',
  $$select action || '|' || old_role || '>' || new_role || '|' || coalesce(reason, 'no reason') from public.account_security_events
    where target_profile_id = 'c1000000-0000-4000-8000-000000000008' order by id desc limit 1$$, 'role_changed|academic_manager>admissions|Moved to the admissions team');
select tests.expect_value('teacher deactivation and reactivation both audited',
  $$select string_agg(old_status || '>' || new_status, ',' order by id) from public.account_security_events
    where target_profile_id = 'c1000000-0000-4000-8000-000000000009' and action = 'status_changed'$$, 'active>inactive,inactive>active');
select tests.expect_value('self-service contact edits are not audited',
  $$select count(*)::text from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-000000000003' and action <> 'account_created'$$, '0');
select tests.expect_value('the reason does not leak into later changes in the same transaction',
  $$select count(*)::text from public.account_security_events where reason = 'Family paused lessons'$$, '1');

select tests.login('c1000000-0000-4000-8000-000000000001'); -- super admin
select tests.expect_ok('Super Admin grants Super Admin with a reason',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000003', p_role => 'super_admin', p_reason => 'Second owner account')$$);
select tests.expect_ok('Super Admin removes it again',
  $$select public.set_account_access('c1000000-0000-4000-8000-000000000003', p_role => 'admin', p_reason => 'Back to admin')$$);
reset role; select tests.logout();
select tests.expect_value('Super Admin grants are audited',
  $$select string_agg(old_role || '>' || new_role || ':' || reason, ',' order by id) from public.account_security_events
    where target_profile_id = 'c1000000-0000-4000-8000-000000000003' and action = 'role_changed'$$,
  'admin>super_admin:Second owner account,super_admin>admin:Back to admin');

select tests.login_as('service_role'); -- create-user Edge Function
select tests.expect_ok('create-user (service role) creates an account',
  $$insert into public.profiles (id, full_name, email, role, status) values ('c1000000-0000-4000-8000-00000000000d', 'Created', 'created@sec.test', 'teacher', 'pending')$$);
reset role; select tests.logout();
select tests.expect_value('account creation audited in the service-role context',
  $$select action || '|' || actor_context || '|' || new_role || '|' || new_status from public.account_security_events
    where target_profile_id = 'c1000000-0000-4000-8000-00000000000d'$$, 'account_created|service_role|teacher|pending');

------------------------------------------------------------------------------
-- F. At least one active Super Admin (sequential cases; concurrency in the script)
------------------------------------------------------------------------------

-- Multi-row: judged on the statement's final result.
select tests.login_as('service_role');
select tests.expect_denied('all Super Admins cannot be suspended in one statement (service role)', 'At least one active Super Admin must remain',
  $$update public.profiles set status = 'suspended' where role = 'super_admin'$$);
reset role; select tests.logout();
select tests.login('c1000000-0000-4000-8000-000000000001'); -- Super One
-- These direct updates carry a reason (as set_account_access would set it), so the
-- invariant itself is what is tested.
select set_config('app.account_change_reason', 'Invariant test with a reason', true);
-- A Super Admin doing the same is stopped even earlier: once their own row is suspended
-- mid-statement, the 20261028100000 trigger no longer treats them as an active admin.
select tests.expect_denied('a Super Admin cannot suspend all Super Admins in one statement', 'At least one active Super Admin must remain|Only active administrators',
  $$update public.profiles set status = 'suspended' where role = 'super_admin'$$);
select tests.expect_value('both Super Admins are still active',
  $$select count(*)::text from public.profiles where role = 'super_admin' and status = 'active' and email like '%@sec.test'$$, '2');
select tests.expect_ok('one of two Super Admins can be demoted',
  $$update public.profiles set role = 'admin' where id = 'c1000000-0000-4000-8000-000000000002'$$);
select tests.expect_denied('the last active Super Admin cannot demote self', 'At least one active Super Admin must remain',
  $$update public.profiles set role = 'admin' where id = auth.uid()$$);
select tests.expect_denied('the last active Super Admin cannot suspend self', 'At least one active Super Admin must remain',
  $$update public.profiles set status = 'suspended' where id = auth.uid()$$);
select tests.expect_denied('the last active Super Admin cannot deactivate self', 'At least one active Super Admin must remain',
  $$select public.set_account_access(auth.uid(), p_status => 'inactive', p_reason => 'Leaving the academy')$$);
reset role; select tests.logout();
select set_config('app.account_change_reason', '', true);

-- Every other path is refused too, at the end of the statement.
select tests.login_as('service_role');
select tests.expect_denied('service role cannot remove the last active Super Admin', 'At least one active Super Admin must remain',
  $$update public.profiles set status = 'suspended' where id = 'c1000000-0000-4000-8000-000000000001'$$);
reset role; select tests.logout();
select tests.expect_denied('a database job cannot remove the last active Super Admin', 'At least one active Super Admin must remain',
  $$update public.profiles set role = 'admin' where id = 'c1000000-0000-4000-8000-000000000001'$$);
set local app.account_break_glass_reason = 'TEST-1 break-glass cannot empty the owner role';
select tests.expect_denied('break-glass cannot remove the last active Super Admin either', 'At least one active Super Admin must remain',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000001'$$);
set local app.account_break_glass_reason = '';
select tests.expect_value('exactly one active Super Admin remains',
  $$select count(*)::text from public.profiles where role = 'super_admin' and status = 'active' and email like '%@sec.test'$$, '1');

------------------------------------------------------------------------------
-- G. Break-glass (owner database session only)
------------------------------------------------------------------------------

update public.profiles set role = 'super_admin' where id = 'c1000000-0000-4000-8000-000000000002';

-- An API request never gets break-glass, even with the setting present and the database
-- session user being postgres (as in this test session): its JWT claims rule it out.
select tests.login_as('service_role');
select tests.expect_denied('break-glass is never active for API requests, even with the setting', 'Super Admin accounts cannot be deleted',
  $$select set_config('app.account_break_glass_reason', 'API request pretending to be the owner', true);
    delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000002'$$);
reset role; select tests.logout();
set local app.account_break_glass_reason = '';
select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_denied('API callers cannot run the break-glass check themselves', 'permission denied for function account_break_glass_active',
  $$select public.account_break_glass_active()$$);
reset role; select tests.logout();

set local app.account_break_glass_reason = 'short';
select tests.expect_denied('break-glass needs a real reason (15+ characters)', 'Super Admin accounts cannot be deleted',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000002'$$);
set local app.account_break_glass_reason = 'TEST-2 owner removes a duplicate Super Admin account';
select tests.expect_ok('break-glass session can remove a Super Admin while another stays active',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-000000000002'$$);
set local app.account_break_glass_reason = '';
select tests.expect_value('break-glass removal is audited with its reason',
  $$select action || '|' || actor_context || '|' || database_user || '|' || reason || '|' || old_role
    from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-000000000002' and action = 'account_deleted'$$,
  'account_deleted|break_glass|postgres|TEST-2 owner removes a duplicate Super Admin account|super_admin');

------------------------------------------------------------------------------
-- H. Audit trail integrity and actor identity
------------------------------------------------------------------------------

-- An admin acts, then leaves; their actor identity stays on the record.
select tests.login('c1000000-0000-4000-8000-00000000000c'); -- Admin Leaver
select tests.expect_ok('admin leaver suspends the created account',
  $$select public.set_account_access('c1000000-0000-4000-8000-00000000000d', p_status => 'suspended', p_reason => 'Duplicate account')$$);
reset role; select tests.logout();
select tests.login_as('service_role');
select tests.expect_ok('the leaver''s account is removed outside the app (no history references)',
  $$delete from public.profiles where id = 'c1000000-0000-4000-8000-00000000000c'$$);
reset role; select tests.logout();
select tests.expect_value('the audit row keeps the removed actor''s identity',
  $$select actor_profile_id || '|' || actor_full_name || '|' || actor_email || '|' || actor_role
    from public.account_security_events where target_profile_id = 'c1000000-0000-4000-8000-00000000000d' and action = 'status_changed'$$,
  'c1000000-0000-4000-8000-00000000000c|Admin Leaver|admin-leaver@sec.test|admin');

select tests.login('c1000000-0000-4000-8000-000000000003'); -- active admin
select tests.expect_value('active admin can read the audit trail',
  $$select (count(*) > 20)::text from public.account_security_events$$, 'true');
select tests.expect_denied('admin cannot edit audit rows', 'permission denied for table account_security_events',
  $$update public.account_security_events set reason = 'tampered'$$);
select tests.expect_denied('admin cannot delete audit rows', 'permission denied for table account_security_events',
  $$delete from public.account_security_events$$);
select tests.expect_denied('admin cannot insert audit rows', 'permission denied for table account_security_events',
  $$insert into public.account_security_events (action, target_profile_id, actor_context) values ('account_deleted', gen_random_uuid(), 'database')$$);
select tests.expect_denied('admin cannot truncate audit rows', 'permission denied for table account_security_events',
  $$truncate public.account_security_events$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000001'); -- Super Admin
select tests.expect_denied('Super Admin cannot edit audit rows', 'permission denied for table account_security_events',
  $$update public.account_security_events set reason = 'tampered'$$);
select tests.expect_denied('Super Admin cannot delete audit rows', 'permission denied for table account_security_events',
  $$delete from public.account_security_events$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000009'); -- teacher
select tests.expect_value('teachers cannot read the audit trail', $$select count(*)::text from public.account_security_events$$, '0');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot read the audit trail', 'permission denied for table account_security_events',
  $$select count(*) from public.account_security_events$$);
reset role; select tests.logout();

select tests.login_as('service_role');
select tests.expect_denied('service role cannot edit audit rows', 'permission denied for table account_security_events',
  $$update public.account_security_events set reason = 'tampered'$$);
select tests.expect_denied('service role cannot delete audit rows', 'permission denied for table account_security_events',
  $$delete from public.account_security_events$$);
select tests.expect_denied('service role cannot insert audit rows', 'permission denied for table account_security_events',
  $$insert into public.account_security_events (action, target_profile_id, actor_context) values ('account_deleted', gen_random_uuid(), 'database')$$);
reset role; select tests.logout();

select tests.expect_denied('even the table owner cannot edit audit rows', 'append-only',
  $$update public.account_security_events set reason = 'tampered'$$);
select tests.expect_denied('even the table owner cannot delete audit rows', 'append-only',
  $$delete from public.account_security_events$$);
select tests.expect_denied('even the table owner cannot truncate audit rows', 'append-only',
  $$truncate public.account_security_events$$);
select tests.expect_value('no audit row says tampered', $$select count(*)::text from public.account_security_events where reason = 'tampered'$$, '0');

rollback;

-- Phase 4D-1 (ENG-001, migration 20261224110000): leads and lead_activity_logs policies evaluate the role
-- helpers once per statement, with the same access as before. Run only against a disposable LOCAL database with
-- `npm run test:db`; never against production. Every check runs as a real API role; everything is rolled back.
-- The full before/after equivalence run (12 accounts, 10,000 synthetic leads) is in the release kit.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Shape: same five policies, same commands and roles, helpers wrapped in sub-selects.
select tests.expect_value('five policies, unchanged names, commands and roles',
  $$select string_agg(tablename || ':' || policyname || ':' || cmd || ':' || roles::text, ' / ' order by tablename, policyname)
      from pg_policies where schemaname = 'public' and tablename in ('leads', 'lead_activity_logs')$$,
  'lead_activity_logs:Admin admissions manage lead activity:ALL:{authenticated} / lead_activity_logs:Teachers can insert assigned trial activity:INSERT:{public} / lead_activity_logs:Teachers can view assigned lead activity:SELECT:{public} / leads:Admin admissions manage leads:ALL:{authenticated} / leads:Teachers can view assigned leads:SELECT:{public}');
select tests.expect_value('no policy calls a role helper per row (every call is wrapped in a sub-select)',
  $$select count(*)::text from (
      select coalesce(qual, '') || ' ' || coalesce(with_check, '') as expr
        from pg_policies where schemaname = 'public' and tablename in ('leads', 'lead_activity_logs')) p
    where (select count(*) from regexp_matches(expr, '(get_current_user_role|current_teacher_id|auth\.uid)\(\)', 'g'))
       <> (select count(*) from regexp_matches(expr, 'SELECT (get_current_user_role|current_teacher_id|auth\.uid)\(\)', 'g'))$$, '0');
select tests.expect_value('row level security stays on',
  $$select string_agg(relrowsecurity::text, ',' order by relname) from pg_class where oid in ('public.leads'::regclass, 'public.lead_activity_logs'::regclass)$$, 'true,true');

-- Fixtures.
insert into auth.users (id, email) values
  ('fd000000-0000-4000-8000-000000000001', 'd1-admissions@test.local'),
  ('fd000000-0000-4000-8000-000000000002', 'd1-manager@test.local'),
  ('fd000000-0000-4000-8000-000000000003', 'd1-teacher@test.local'),
  ('fd000000-0000-4000-8000-000000000004', 'd1-other-teacher@test.local'),
  ('fd000000-0000-4000-8000-000000000005', 'd1-suspended@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('fd000000-0000-4000-8000-000000000001', 'D1 Admissions', 'd1-admissions@test.local', 'admissions', 'active'),
  ('fd000000-0000-4000-8000-000000000002', 'D1 Manager', 'd1-manager@test.local', 'academic_manager', 'active'),
  ('fd000000-0000-4000-8000-000000000003', 'D1 Teacher', 'd1-teacher@test.local', 'teacher', 'active'),
  ('fd000000-0000-4000-8000-000000000004', 'D1 Other Teacher', 'd1-other-teacher@test.local', 'teacher', 'active'),
  ('fd000000-0000-4000-8000-000000000005', 'D1 Suspended', 'd1-suspended@test.local', 'admissions', 'suspended')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.teachers (id, profile_id, full_name, status) values
  ('fe000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000003', 'D1 Teacher', 'active'),
  ('fe000000-0000-4000-8000-000000000004', 'fd000000-0000-4000-8000-000000000004', 'D1 Other Teacher', 'active');
insert into public.leads (id, full_name, whatsapp, assigned_teacher_id) values
  ('ff000000-0000-4000-8000-000000000001', 'D1 Assigned', '+201000007001', 'fe000000-0000-4000-8000-000000000003'),
  ('ff000000-0000-4000-8000-000000000002', 'D1 Unassigned', '+201000007002', null);
insert into public.lead_activity_logs (lead_id, action_type, description) values
  ('ff000000-0000-4000-8000-000000000001', 'note_added', 'D1 note on assigned'),
  ('ff000000-0000-4000-8000-000000000002', 'note_added', 'D1 note on unassigned');

-- Admissions staff: everything.
select tests.login('fd000000-0000-4000-8000-000000000001');
select tests.expect_value('admissions sees both test leads and their activity',
  $$select (select count(*) from public.leads where full_name like 'D1 %')::text || '|' || (select count(*) from public.lead_activity_logs where description like 'D1 note%')::text$$, '2|2');
select tests.expect_ok('admissions can update a lead', $$update public.leads set notes = 'd1' where id = 'ff000000-0000-4000-8000-000000000002'$$);

-- Assigned teacher: only the assigned lead and its activity; may add activity only there.
select tests.login('fd000000-0000-4000-8000-000000000003');
select tests.expect_value('the assigned teacher sees only the assigned lead and its activity',
  $$select (select string_agg(full_name, ',') from public.leads where full_name like 'D1 %') || '|' || (select string_agg(description, ',') from public.lead_activity_logs where description like 'D1 note%')$$,
  'D1 Assigned|D1 note on assigned');
select tests.expect_ok('the assigned teacher can add trial activity to the assigned lead',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by) values ('ff000000-0000-4000-8000-000000000001', 'trial_status_changed', 'd1', 'fd000000-0000-4000-8000-000000000003')$$);
select tests.expect_denied('the assigned teacher cannot add activity to another lead', 'row-level security',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by) values ('ff000000-0000-4000-8000-000000000002', 'trial_status_changed', 'd1', 'fd000000-0000-4000-8000-000000000003')$$);
select tests.expect_denied('the assigned teacher cannot add activity in someone else''s name', 'row-level security',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by) values ('ff000000-0000-4000-8000-000000000001', 'trial_status_changed', 'd1', 'fd000000-0000-4000-8000-000000000001')$$);
select tests.expect_value('the assigned teacher cannot update leads (no rows changed)',
  $$with u as (update public.leads set notes = 'x' where id = 'ff000000-0000-4000-8000-000000000001' returning 1) select count(*)::text from u$$, '0');

-- Other roles and states: nothing.
select tests.login('fd000000-0000-4000-8000-000000000004');
select tests.expect_value('a teacher without assigned leads sees none', $$select count(*)::text from public.leads where full_name like 'D1 %'$$, '0');
select tests.login('fd000000-0000-4000-8000-000000000002');
select tests.expect_value('an academic manager sees no leads or activity',
  $$select (select count(*) from public.leads)::text || '|' || (select count(*) from public.lead_activity_logs)::text$$, '0|0');
select tests.login('fd000000-0000-4000-8000-000000000005');
select tests.expect_value('a suspended admissions account sees no leads', $$select count(*)::text from public.leads$$, '0');
select tests.expect_denied('a suspended admissions account cannot create leads', 'row-level security',
  $$insert into public.leads (full_name, whatsapp) values ('D1 Suspended insert', '+201000007003')$$);
reset role; select tests.logout();
select tests.login_as('anon');
select tests.expect_value('anon sees no leads', $$select count(*)::text from public.leads$$, '0');
reset role; select tests.logout();

rollback;

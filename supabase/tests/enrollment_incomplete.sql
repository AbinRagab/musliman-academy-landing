-- Phase 3 (audit 1C-L1): exact enrollment-setup list
-- (migration 20261223100000_enrollment_incomplete_exact).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against
-- production. Everything is rolled back.
--
-- Checks: filter before limit (incomplete students older than the 100 newest are found),
-- exact total, stable pages with no gaps or overlaps, page-size bounds, the overview uses the
-- same rows and total, and access is unchanged (academy_can_enroll roles only).

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

grant execute on all functions in schema tests to authenticated, service_role;

------------------------------------------------------------------------------
-- Accounts
------------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('e1000000-0000-4000-8000-000000000001', 'super@enrol.test'),
  ('e1000000-0000-4000-8000-000000000002', 'admin@enrol.test'),
  ('e1000000-0000-4000-8000-000000000003', 'admissions@enrol.test'),
  ('e1000000-0000-4000-8000-000000000004', 'academic@enrol.test'),
  ('e1000000-0000-4000-8000-000000000005', 'finance@enrol.test'),
  ('e1000000-0000-4000-8000-000000000006', 'teacher@enrol.test'),
  ('e1000000-0000-4000-8000-000000000007', 'viewer@enrol.test'),
  ('e1000000-0000-4000-8000-000000000008', 'student@enrol.test');

insert into public.profiles (id, full_name, email, role, status) values
  ('e1000000-0000-4000-8000-000000000001', 'Enrol Super', 'super@enrol.test', 'super_admin', 'active'),
  ('e1000000-0000-4000-8000-000000000002', 'Enrol Admin', 'admin@enrol.test', 'admin', 'active'),
  ('e1000000-0000-4000-8000-000000000003', 'Enrol Admissions', 'admissions@enrol.test', 'admissions', 'active'),
  ('e1000000-0000-4000-8000-000000000004', 'Enrol Academic', 'academic@enrol.test', 'academic_manager', 'active'),
  ('e1000000-0000-4000-8000-000000000005', 'Enrol Finance', 'finance@enrol.test', 'finance', 'active'),
  ('e1000000-0000-4000-8000-000000000006', 'Enrol Teacher', 'teacher@enrol.test', 'teacher', 'active'),
  ('e1000000-0000-4000-8000-000000000007', 'Enrol Viewer', 'viewer@enrol.test', 'viewer', 'active'),
  ('e1000000-0000-4000-8000-000000000008', 'Enrol Student', 'student@enrol.test', 'student', 'active');

insert into public.teachers (id, profile_id, full_name, status) values
  ('e2000000-0000-4000-8000-000000000006', 'e1000000-0000-4000-8000-000000000006', 'Enrol Teacher', 'active');

------------------------------------------------------------------------------
-- Baseline (data already in the database must not hide or fake a change)
------------------------------------------------------------------------------

select tests.login('e1000000-0000-4000-8000-000000000001');
select set_config('t.base_total', (public.academy_enrollment_incomplete(1, 0) ->> 'total'), true);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- Fixtures: 150 fully set-up students enrolled recently, then 7 incomplete students enrolled
-- earlier. The old query took the 100 newest first, so it could never reach the 7.
------------------------------------------------------------------------------

insert into public.students (id, student_name, status, enrolled_at, assigned_teacher_id, profile_id, meeting_link)
select ('e3000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'Enrol Complete ' || g, 'active',
  now() - interval '1 day' + g * interval '1 minute',
  'e2000000-0000-4000-8000-000000000006', 'e1000000-0000-4000-8000-000000000008', 'https://zoom.us/j/123456789'
from generate_series(1, 150) g;

insert into public.class_schedules (student_id, day_of_week, start_time, duration_minutes, status)
select id, 'Monday', time '08:00' + (row_number() over (order by id)) * interval '1 minute', 30, 'active'
from public.students where student_name like 'Enrol Complete %';

insert into public.payments (student_id, amount, currency, status)
select id, 10, 'USD', 'paid' from public.students where student_name like 'Enrol Complete %';

insert into public.students (id, student_name, status, enrolled_at)
select ('e4000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'Enrol Gap ' || g, 'active', timestamptz '2001-01-01 00:00+00' + g * interval '1 day'
from generate_series(1, 7) g;

-- Not counted: not enrolled, or no longer active.
insert into public.students (student_name, status, enrolled_at) values
  ('Enrol Not Enrolled', 'active', null),
  ('Enrol Inactive', 'inactive', timestamptz '2001-06-01 00:00+00');

------------------------------------------------------------------------------
-- A. Completeness checks are the same five as before
------------------------------------------------------------------------------

select tests.expect_value('a fully set-up student has nothing missing',
  $$select coalesce(array_to_string(public.academy_enrollment_missing('e3000000-0000-4000-8000-000000000001'), ','), '')$$, '');
select tests.expect_value('a bare student is missing all five items',
  $$select array_to_string(public.academy_enrollment_missing('e4000000-0000-4000-8000-000000000001'), ',')$$,
  'teacher,schedule,meeting_link,payment,dashboard_access');

------------------------------------------------------------------------------
-- B. Filter first, exact total, stable pages
------------------------------------------------------------------------------

select tests.login('e1000000-0000-4000-8000-000000000001');

select tests.expect_value('the total counts the 7 incomplete students exactly',
  $$select ((public.academy_enrollment_incomplete(25, 0) ->> 'total')::int - current_setting('t.base_total')::int)::text$$, '7');
select tests.expect_value('incomplete students older than the 150 newest enrolments are listed',
  $$select count(*)::text from jsonb_array_elements(public.academy_enrollment_incomplete(100, 0) -> 'rows') r
    where r ->> 'student_name' like 'Enrol Gap %'$$,
  (select least(7, greatest(0, 100 - current_setting('t.base_total')::int))::text));
select tests.expect_value('fully set-up students never appear',
  $$select count(*)::text from jsonb_array_elements(public.academy_enrollment_incomplete(100, 0) -> 'rows') r
    where r ->> 'student_name' like 'Enrol Complete %'$$, '0');
select tests.expect_value('not-enrolled and inactive students never appear',
  $$select count(*)::text from jsonb_array_elements(public.academy_enrollment_incomplete(100, 0) -> 'rows') r
    where r ->> 'student_name' in ('Enrol Not Enrolled', 'Enrol Inactive')$$, '0');

-- Walk every page of 3: together they hold each incomplete student exactly once, in order.
create temporary table enrol_pages on commit drop as
select p.page, r.ordinality as position, r.value as row
from generate_series(0, (public.academy_enrollment_incomplete(1, 0) ->> 'total')::int / 3) p(page)
cross join lateral jsonb_array_elements(public.academy_enrollment_incomplete(3, p.page * 3) -> 'rows') with ordinality r;

select tests.expect_value('pages of 3 cover every incomplete student exactly once',
  $$select (count(*) = count(distinct row ->> 'student_id') and count(*) = (public.academy_enrollment_incomplete(1, 0) ->> 'total')::int)::text from enrol_pages$$, 'true');
select tests.expect_value('pages are in the same order as one large page',
  $$select (array_agg(row ->> 'student_id' order by page, position) =
            (select array_agg(r ->> 'student_id' order by o) from jsonb_array_elements(public.academy_enrollment_incomplete(99, 0) -> 'rows') with ordinality x(r, o)))::text
    from enrol_pages where page < 33$$, 'true');
select tests.expect_value('the 7 gap students come in enrolment order (newest first)',
  $$select string_agg(row ->> 'student_name', ',' order by page, position) from enrol_pages where row ->> 'student_name' like 'Enrol Gap %'$$,
  'Enrol Gap 7,Enrol Gap 6,Enrol Gap 5,Enrol Gap 4,Enrol Gap 3,Enrol Gap 2,Enrol Gap 1');
select tests.expect_value('a page after the end is empty, with the same total',
  $$select (jsonb_array_length(r -> 'rows') = 0 and (r ->> 'total')::int = (public.academy_enrollment_incomplete(1, 0) ->> 'total')::int)::text
    from (select public.academy_enrollment_incomplete(25, 100000) r) q$$, 'true');
select tests.expect_value('page size is kept between 1 and 100',
  $$select (public.academy_enrollment_incomplete(0, 0) ->> 'limit') || ',' || (public.academy_enrollment_incomplete(5000, 0) ->> 'limit') || ',' || (public.academy_enrollment_incomplete(null, null) ->> 'limit')$$,
  '1,100,25');
select tests.expect_value('a negative offset starts at the beginning',
  $$select (public.academy_enrollment_incomplete(5, -10) ->> 'offset')$$, '0');

------------------------------------------------------------------------------
-- C. The overview uses the same rows and the exact total
------------------------------------------------------------------------------

select tests.expect_value('overview total equals the paged total',
  $$select ((public.academy_ops_overview() ->> 'enrollment_incomplete_total') = (public.academy_enrollment_incomplete(1, 0) ->> 'total'))::text$$, 'true');
select tests.expect_value('overview rows equal the first page of 100',
  $$select ((public.academy_ops_overview() -> 'enrollment_incomplete') = (public.academy_enrollment_incomplete(100, 0) -> 'rows'))::text$$, 'true');
select tests.expect_value('overview still returns the other sections',
  $$select (public.academy_ops_overview() ?& array['new_leads', 'outcomes_missing', 'payments_due'])::text$$, 'true');
reset role; select tests.logout();

------------------------------------------------------------------------------
-- D. Access is unchanged
------------------------------------------------------------------------------

select tests.login('e1000000-0000-4000-8000-000000000002');
select tests.expect_ok('admins can read the list', $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000003');
select tests.expect_ok('admissions can read the list (as before)', $$select public.academy_enrollment_incomplete(5, 0)$$);
select tests.expect_value('admissions overview includes the list and its total',
  $$select (public.academy_ops_overview() ?& array['enrollment_incomplete', 'enrollment_incomplete_total'])::text$$, 'true');
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000004');
select tests.expect_ok('academic managers can read the list', $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();

select tests.login('e1000000-0000-4000-8000-000000000005');
select tests.expect_denied('finance cannot read the list', 'Not allowed', $$select public.academy_enrollment_incomplete(5, 0)$$);
select tests.expect_value('finance overview has no enrollment list', $$select (public.academy_ops_overview() ? 'enrollment_incomplete')::text$$, 'false');
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000006');
select tests.expect_denied('teachers cannot read the list', 'Not allowed', $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000007');
select tests.expect_denied('viewers cannot read the list', 'Not allowed', $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000008');
select tests.expect_denied('students cannot read the list', 'Not allowed', $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot call it', 'permission denied for function academy_enrollment_incomplete',
  $$select public.academy_enrollment_incomplete(5, 0)$$);
reset role; select tests.logout();
select tests.login('e1000000-0000-4000-8000-000000000001');
select tests.expect_denied('the helper is not callable from the API', 'permission denied for function academy_enrollment_missing',
  $$select public.academy_enrollment_missing('e4000000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

rollback;

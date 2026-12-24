-- Phase 4D-2: academy_leads_page() (migration 20261224120000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back. The local database may
-- hold other leads, so list checks are scoped with the search term "p4d2" that only these fixtures carry.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

select tests.expect_value('academy_leads_page is security invoker and stable',
  $$select (not prosecdef)::text || '|' || provolatile::text from pg_proc where proname = 'academy_leads_page'$$, 'true|s');
select tests.expect_value('anon cannot execute it; authenticated can',
  $$select has_function_privilege('anon', 'public.academy_leads_page(jsonb, text, integer, integer)', 'execute')::text || '|' ||
          has_function_privilege('authenticated', 'public.academy_leads_page(jsonb, text, integer, integer)', 'execute')::text$$, 'false|true');

-- Fixtures.
insert into auth.users (id, email) values
  ('f6000000-0000-4000-8000-000000000001', 'p4d2-admin@test.local'),
  ('f6000000-0000-4000-8000-000000000002', 'p4d2-admissions@test.local'),
  ('f6000000-0000-4000-8000-000000000003', 'p4d2-teacher@test.local'),
  ('f6000000-0000-4000-8000-000000000004', 'p4d2-manager@test.local'),
  ('f6000000-0000-4000-8000-000000000005', 'p4d2-finance@test.local'),
  ('f6000000-0000-4000-8000-000000000006', 'p4d2-suspended@test.local'),
  ('f6000000-0000-4000-8000-000000000007', 'p4d2-super@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f6000000-0000-4000-8000-000000000001', 'P4D2 Admin', 'p4d2-admin@test.local', 'admin', 'active'),
  ('f6000000-0000-4000-8000-000000000002', 'P4D2 Admissions', 'p4d2-admissions@test.local', 'admissions', 'active'),
  ('f6000000-0000-4000-8000-000000000003', 'P4D2 Teacher', 'p4d2-teacher@test.local', 'teacher', 'active'),
  ('f6000000-0000-4000-8000-000000000004', 'P4D2 Manager', 'p4d2-manager@test.local', 'academic_manager', 'active'),
  ('f6000000-0000-4000-8000-000000000005', 'P4D2 Finance', 'p4d2-finance@test.local', 'finance', 'active'),
  ('f6000000-0000-4000-8000-000000000006', 'P4D2 Suspended', 'p4d2-suspended@test.local', 'admissions', 'suspended'),
  ('f6000000-0000-4000-8000-000000000007', 'P4D2 Super', 'p4d2-super@test.local', 'super_admin', 'active')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.teachers (id, profile_id, full_name, status) values
  ('f7000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000003', 'P4D2 Teacher', 'active');

-- Cairo day boundaries, so follow-up checks give the same answer at any time of day.
create temporary table p4d2_day on commit drop as
  select ((now() at time zone 'Africa/Cairo')::date::timestamp at time zone 'Africa/Cairo') as today_start,
         (((now() at time zone 'Africa/Cairo')::date + 1)::timestamp at time zone 'Africa/Cairo') as today_end;

-- Student order by newest: L1, L2, L3, L4, L7, L6 (L5 is a linked duplicate of L1).
insert into public.leads (id, full_name, whatsapp, email, source, lead_type, status, created_at, next_follow_up_at, assigned_to, assigned_teacher_id, utm_campaign)
select v.id::uuid, v.full_name, v.whatsapp, v.email, v.source, v.lead_type, v.status::public.lead_status, now() - v.age, v.follow_up, v.owner::uuid, v.teacher::uuid, v.campaign
from p4d2_day d, (values
  ('f8000000-0000-4000-8000-000000000001', 'P4D2 Alpha', '+20 100 111 2201', 'alpha@p4d2.test', 'website', 'student', 'new', interval '1 day', (select today_start from p4d2_day) - interval '2 days', null, null, null),
  ('f8000000-0000-4000-8000-000000000002', 'P4D2 Bravo', '+201001112202', null, 'facebook', 'student', 'contacted', interval '2 days', (select today_end from p4d2_day) - interval '1 second', null, null, null),
  ('f8000000-0000-4000-8000-000000000003', 'P4D2 Charlie', '+201001112203', null, 'website', 'student', 'enrolled', interval '3 days', (select today_start from p4d2_day) - interval '1 day', null, null, null),
  ('f8000000-0000-4000-8000-000000000004', 'P4D2 Delta', '+201001112204', null, 'website', 'student', 'lost', interval '4 days', null, null, null, null),
  ('f8000000-0000-4000-8000-000000000005', 'P4D2 Alpha', '01001112201', null, 'website', 'student', 'new', interval '1 day' - interval '3 minutes', null, null, null, null),
  ('f8000000-0000-4000-8000-000000000006', 'P4D2 Zed', '+201001112206', null, 'website', 'student', 'follow_up_later', interval '10 days', null, 'f6000000-0000-4000-8000-000000000002', 'f7000000-0000-4000-8000-000000000001', null),
  ('f8000000-0000-4000-8000-000000000007', 'Campaign Only Lead', '+201001112207', null, 'website', 'student', 'trial_scheduled', interval '5 days', null, null, 'f7000000-0000-4000-8000-000000000001', 'p4d2-ramadan'),
  ('f8000000-0000-4000-8000-000000000011', 'P4D2 Trainee', '+201001112211', null, 'website', 'teacher_training', 'new', interval '1 day', null, null, null, null),
  ('f8000000-0000-4000-8000-000000000012', 'P4D2 Trainee Two', '+201001112212', null, 'website', 'teacher_training', 'contacted', interval '2 days', null, null, null, null)
) as v(id, full_name, whatsapp, email, source, lead_type, status, age, follow_up, owner, teacher, campaign);

-- The duplicate link is written the way mark_lead_duplicate() writes it (the guard allows it only then).
select set_config('musliman.lead_crm', 'on', true);
update public.leads set duplicate_of = 'f8000000-0000-4000-8000-000000000001', duplicate_reason = 'P4D2 fixture: same parent submitted twice',
       duplicate_marked_by = 'f6000000-0000-4000-8000-000000000002', duplicate_marked_at = now()
 where id = 'f8000000-0000-4000-8000-000000000005';
select set_config('musliman.lead_crm', 'off', true);

create or replace function pg_temp.page(p_filters jsonb, p_sort text default 'created_desc', p_limit int default 25, p_offset int default 0)
returns jsonb language sql as $$ select public.academy_leads_page(jsonb_build_object('search', 'p4d2') || p_filters, p_sort, p_limit, p_offset) $$;
create or replace function pg_temp.ids(p jsonb)
returns text language sql as $$ select coalesce(string_agg(right(r ->> 'id', 2), ',' order by o), '') from jsonb_array_elements(p -> 'rows') with ordinality as x(r, o) $$;

------------------------------------------------------------------------------
-- A. Filters and exact counts (admissions)
------------------------------------------------------------------------------
select tests.login('f6000000-0000-4000-8000-000000000002');

select tests.expect_value('student queue: 6 leads, the linked duplicate hidden and counted',
  $$select (p ->> 'total') || '|' || (p ->> 'hidden_duplicates') || '|' || jsonb_array_length(p -> 'rows') from (select pg_temp.page('{}') p) x$$, '6|1|6');
select tests.expect_value('showing linked duplicates lists all 7',
  $$select (p ->> 'total') || '|' || (p ->> 'hidden_duplicates') from (select pg_temp.page('{"duplicates":"show"}') p) x$$, '7|0');
select tests.expect_value('status counts follow every filter but status (duplicate hidden)',
  $$select (select string_agg(key || '=' || value, ',' order by key) from jsonb_each_text(pg_temp.page('{"status":"new"}') -> 'status_counts'))$$,
  'contacted=1,enrolled=1,follow_up_later=1,lost=1,new=1,trial_scheduled=1');
select tests.expect_value('status filter: 1 new lead, 1 new duplicate hidden',
  $$select (p ->> 'total') || '|' || (p ->> 'hidden_duplicates') || '|' || pg_temp.ids(p) from (select pg_temp.page('{"status":"new"}') p) x$$, '1|1|01');
select tests.expect_value('follow-up due today (Cairo) excludes closed leads',
  $$select pg_temp.ids(pg_temp.page('{"followUp":"due"}'))$$, '01,02');
select tests.expect_value('follow-up overdue',
  $$select pg_temp.ids(pg_temp.page('{"followUp":"overdue"}'))$$, '01');
select tests.expect_value('no follow-up: open leads only',
  $$select pg_temp.ids(pg_temp.page('{"followUp":"none"}'))$$, '07,06');
select tests.expect_value('created from (Cairo date) excludes the 10-day-old lead',
  $$select pg_temp.ids(pg_temp.page(jsonb_build_object('from', ((now() at time zone 'Africa/Cairo')::date - 6)::text)))$$, '01,02,03,04,07');
select tests.expect_value('created to (Cairo date)',
  $$select pg_temp.ids(pg_temp.page(jsonb_build_object('to', ((now() at time zone 'Africa/Cairo')::date - 6)::text)))$$, '06');
select tests.expect_value('source filter',
  $$select pg_temp.ids(pg_temp.page('{"source":"facebook"}'))$$, '02');
select tests.expect_value('owner and teacher filters',
  $$select pg_temp.ids(pg_temp.page('{"owner":"f6000000-0000-4000-8000-000000000002"}')) || '|' ||
          pg_temp.ids(pg_temp.page('{"teacher":"f7000000-0000-4000-8000-000000000001"}')) || '|' ||
          (pg_temp.page('{"teacher":"unassigned"}') ->> 'total')$$, '06|07,06|4');
select tests.expect_value('WhatsApp search ignores spaces, + and the leading zero',
  $$select pg_temp.ids(public.academy_leads_page('{"search":"0100 111 2201","duplicates":"show"}', 'created_desc', 25, 0))$$, '05,01');
select tests.expect_value('campaign search finds a lead whose name does not match',
  $$select pg_temp.ids(public.academy_leads_page('{"search":"P4D2-Ramadan"}', 'created_desc', 25, 0))$$, '07');
select tests.expect_value('email search',
  $$select pg_temp.ids(public.academy_leads_page('{"search":"alpha@p4d2"}', 'created_desc', 25, 0))$$, '01');
select tests.expect_value('training queue lists applicants only',
  $$select pg_temp.ids(pg_temp.page('{"queue":"training"}'))$$, '11,12');

------------------------------------------------------------------------------
-- B. Sorting and paging
------------------------------------------------------------------------------
select tests.expect_value('pages of 2 cover every lead once, in order, with the same total',
  $$select string_agg(pg_temp.ids(p) || '/' || (p ->> 'total'), ' ' order by o)
      from (select o, pg_temp.page('{}', 'created_desc', 2, o) p from generate_series(0, 6, 2) o) x$$, '01,02/6 03,04/6 07,06/6 /6');
select tests.expect_value('oldest first',
  $$select pg_temp.ids(pg_temp.page('{}', 'created_asc'))$$, '06,07,04,03,02,01');
select tests.expect_value('name A-Z',
  $$select pg_temp.ids(pg_temp.page('{}', 'name_asc'))$$, '07,01,02,03,04,06');
select tests.expect_value('pipeline order',
  $$select pg_temp.ids(pg_temp.page('{}', 'status_asc'))$$, '01,02,06,07,03,04');
select tests.expect_value('follow-up soonest, then leads without one by newest',
  $$select pg_temp.ids(pg_temp.page('{}', 'follow_up_asc'))$$, '01,03,02,04,07,06');
select tests.expect_value('page size is capped at 200; negative offset reads the first page',
  $$select (p ->> 'limit') || '|' || (p ->> 'offset') from (select pg_temp.page('{}', 'created_desc', 5000, -3) p) x$$, '200|0');
select tests.expect_denied('unknown sort is refused', 'Unknown sort',
  $$select public.academy_leads_page('{}', 'drop table', 25, 0)$$, array['22023']);
select tests.expect_denied('unknown queue is refused', 'Unknown queue',
  $$select public.academy_leads_page('{"queue":"all"}', 'created_desc', 25, 0)$$, array['22023']);
select tests.expect_value('rows carry the lead columns the dashboard reads',
  $$select (r ? 'next_action' and r ? 'duplicate_of' and r ? 'whatsapp' and not r ? 'rn')::text from (select pg_temp.page('{}') -> 'rows' -> 0 r) x$$, 'true');

------------------------------------------------------------------------------
-- C. Every role sees exactly what its leads policies allow
------------------------------------------------------------------------------
create or replace function pg_temp.agrees() returns text language sql as $$
  select ((public.academy_leads_page('{"duplicates":"show"}', 'created_desc', 1, 0) ->> 'total')::bigint
            = (select count(*) from public.leads where coalesce(lead_type, 'student') <> 'teacher_training'))::text
      || '|' || ((public.academy_leads_page('{"queue":"training","duplicates":"show"}', 'created_desc', 1, 0) ->> 'queue_total')::bigint
            = (select count(*) from public.leads where lead_type = 'teacher_training'))::text
$$;

-- Export walks every page; the union must be exactly the rows the caller may read, each once.
create or replace function pg_temp.export_ids(p_queue text) returns text language plpgsql as $$
declare v_page jsonb; v_offset int := 0; v_ids text[] := '{}';
begin
  loop
    v_page := public.academy_leads_page(jsonb_build_object('queue', p_queue, 'duplicates', 'show'), 'created_desc', 2, v_offset);
    exit when jsonb_array_length(v_page -> 'rows') = 0;
    v_ids := v_ids || array(select r ->> 'id' from jsonb_array_elements(v_page -> 'rows') r);
    v_offset := v_offset + 2;
  end loop;
  return (select (count(*) = count(distinct x))::text || '|' ||
                 (array(select unnest(v_ids) order by 1) = array(select id::text from public.leads
                     where case when p_queue = 'training' then lead_type = 'teacher_training' else coalesce(lead_type, 'student') <> 'teacher_training' end order by 1))::text
            from unnest(v_ids) x);
end $$;

select tests.expect_value('admissions: totals equal the rows the table policy returns', $$select pg_temp.agrees()$$, 'true|true');
select tests.expect_value('admissions: exporting every page gives each readable lead once, nothing else',
  $$select pg_temp.export_ids('student') || '|' || pg_temp.export_ids('training')$$, 'true|true|true|true');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000001');
select tests.expect_value('admin: same 6 leads and totals equal the table policy',
  $$select (pg_temp.page('{}') ->> 'total') || '|' || pg_temp.agrees()$$, '6|true|true');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000007');
select tests.expect_value('super admin: same 6 leads',
  $$select (pg_temp.page('{}') ->> 'total') || '|' || pg_temp.agrees()$$, '6|true|true');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000003');
select tests.expect_value('teacher: only the two assigned leads, the whole visible queue is 2, no applicants',
  $$select pg_temp.ids(pg_temp.page('{}')) || '|' || (pg_temp.page('{}') ->> 'queue_total') || '|' ||
          (pg_temp.page('{"queue":"training"}') ->> 'total') || '|' || pg_temp.agrees()$$, '07,06|2|0|true|true');
select tests.expect_value('teacher: exporting every page gives only the assigned leads',
  $$select pg_temp.export_ids('student') || '|' || (select string_agg(right(id::text, 2), ',' order by id) from public.leads)$$, 'true|true|06,07');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000004');
select tests.expect_value('academic manager: no leads',
  $$select (p ->> 'total') || '|' || (p ->> 'queue_total') || '|' || (p ->> 'status_counts') from (select pg_temp.page('{}') p) x$$, '0|0|{}');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000005');
select tests.expect_value('finance: no leads, and an export walk returns nothing', $$select (pg_temp.page('{}') ->> 'total') || '|' || pg_temp.export_ids('student') || '|' || (select count(*) from public.leads)$$, '0|true|true|0');
reset role; select tests.logout();

select tests.login('f6000000-0000-4000-8000-000000000006');
select tests.expect_value('suspended admissions account: no leads', $$select pg_temp.page('{}') ->> 'total'$$, '0');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anon cannot call it', 'permission denied',
  $$select public.academy_leads_page('{}', 'created_desc', 25, 0)$$);
reset role; select tests.logout();

rollback;

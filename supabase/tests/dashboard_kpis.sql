-- Phase 1C KPI catalogue, Internal/Test classification and contact signals
-- (migration 20261222100000_kpi_catalogue_and_lead_signals).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against
-- production. Everything is rolled back.
--
-- KPI checks compare against a snapshot taken before the fixtures were added, so data
-- already in the database (seed rows) cannot hide or fake a change.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Snapshot dashboard_kpis() for a period (as the current caller).
create function tests.snap(p_key text, p_from date, p_to date) returns void language plpgsql as $$
begin
  perform set_config('t.snap_' || p_key, public.dashboard_kpis(p_from, p_to)::text, true);
end $$;

-- Change of a numeric KPI since the snapshot. p_path is dot-separated, e.g. admissions.A1_new_student_leads.
create function tests.delta(p_key text, p_from date, p_to date, p_path text) returns text language plpgsql as $$
declare
  v_path text[] := string_to_array(p_path, '.');
  v_now numeric := coalesce((public.dashboard_kpis(p_from, p_to) #>> v_path)::numeric, 0);
  v_was numeric := coalesce((current_setting('t.snap_' || p_key)::jsonb #>> v_path)::numeric, 0);
begin
  return (v_now - v_was)::text;
end $$;

-- Change of one currency line (amount|rows) of F1_collected or F2_outstanding since the snapshot.
create function tests.money_delta(p_key text, p_from date, p_to date, p_metric text, p_currency text) returns text language plpgsql as $$
declare
  v_now jsonb := (select e from jsonb_array_elements(public.dashboard_kpis(p_from, p_to) -> 'finance' -> p_metric) e where e ->> 'currency' = p_currency);
  v_was jsonb := (select e from jsonb_array_elements(current_setting('t.snap_' || p_key)::jsonb -> 'finance' -> p_metric) e where e ->> 'currency' = p_currency);
begin
  return (coalesce((v_now ->> 'amount')::numeric, 0) - coalesce((v_was ->> 'amount')::numeric, 0))::text || '|'
      || (coalesce((v_now ->> 'rows')::int, 0) - coalesce((v_was ->> 'rows')::int, 0))::text;
end $$;

create function tests.signals(p_lead uuid) returns text language sql as $$
  select shared_contact_count || '|' || possible_duplicate_count || '|' || trial_awaiting_outcome
  from public.lead_contact_signals(array[p_lead])
$$;

create function tests.event_count(p_lead uuid) returns bigint language sql security definer set search_path = public as $$
  select count(*) from public.lead_classification_events where lead_id = p_lead
$$;
create function tests.activity_count(p_lead uuid) returns bigint language sql security definer set search_path = public as $$
  select count(*) from public.lead_activity_logs where lead_id = p_lead and action_type = 'classification_changed'
$$;
grant execute on all functions in schema tests to authenticated, service_role;

------------------------------------------------------------------------------
-- Accounts
------------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('c1000000-0000-4000-8000-000000000001', 'super@kpi.test'),
  ('c1000000-0000-4000-8000-000000000002', 'admin@kpi.test'),
  ('c1000000-0000-4000-8000-000000000003', 'admissions@kpi.test'),
  ('c1000000-0000-4000-8000-000000000004', 'academic@kpi.test'),
  ('c1000000-0000-4000-8000-000000000005', 'finance@kpi.test'),
  ('c1000000-0000-4000-8000-000000000006', 'teacher@kpi.test'),
  ('c1000000-0000-4000-8000-000000000007', 'viewer@kpi.test'),
  ('c1000000-0000-4000-8000-000000000008', 'admin-suspended@kpi.test');

insert into public.profiles (id, full_name, email, role, status) values
  ('c1000000-0000-4000-8000-000000000001', 'Kpi Super', 'super@kpi.test', 'super_admin', 'active'),
  ('c1000000-0000-4000-8000-000000000002', 'Kpi Admin', 'admin@kpi.test', 'admin', 'active'),
  ('c1000000-0000-4000-8000-000000000003', 'Kpi Admissions', 'admissions@kpi.test', 'admissions', 'active'),
  ('c1000000-0000-4000-8000-000000000004', 'Kpi Academic', 'academic@kpi.test', 'academic_manager', 'active'),
  ('c1000000-0000-4000-8000-000000000005', 'Kpi Finance', 'finance@kpi.test', 'finance', 'active'),
  ('c1000000-0000-4000-8000-000000000006', 'Kpi Teacher', 'teacher@kpi.test', 'teacher', 'active'),
  ('c1000000-0000-4000-8000-000000000007', 'Kpi Viewer', 'viewer@kpi.test', 'viewer', 'active'),
  ('c1000000-0000-4000-8000-000000000008', 'Kpi Suspended Admin', 'admin-suspended@kpi.test', 'admin', 'suspended');

insert into public.teachers (id, profile_id, full_name, status) values
  ('c2000000-0000-4000-8000-000000000006', 'c1000000-0000-4000-8000-000000000006', 'Kpi Teacher', 'active');

-- The cut-over only hides pre-cut-over sessions from O2/O3/O6; checked separately in section H.
update public.academy_settings set value = jsonb_build_object('date', '2000-01-01') where key = 'academy_operations_cutover';

------------------------------------------------------------------------------
-- Snapshots before any fixture
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.snap('mar', '2026-03-01', '2026-03-31');
select tests.snap('jul', '2026-07-01', '2026-07-31');
select tests.snap('may', '2026-05-01', '2026-05-31');
select tests.snap('now', null, null);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- A. Permissions and period handling
------------------------------------------------------------------------------

select tests.login_as('anon');
select tests.expect_denied('anonymous visitors cannot read KPIs', 'permission denied for function dashboard_kpis',
  $$select public.dashboard_kpis(null, null)$$);
select tests.expect_denied('anonymous visitors cannot read contact signals', 'permission denied for function lead_contact_signals',
  $$select * from public.lead_contact_signals(array[]::uuid[])$$);
select tests.expect_denied('anonymous visitors cannot classify leads', 'permission denied for function set_lead_classification',
  $$select public.set_lead_classification(gen_random_uuid(), true, 'This is a test enquiry')$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000006');
select tests.expect_denied('teachers cannot read KPIs', 'Not allowed', $$select public.dashboard_kpis(null, null)$$);
select tests.expect_denied('teachers cannot read contact signals', 'Not allowed', $$select * from public.lead_contact_signals(array[]::uuid[])$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000007');
select tests.expect_denied('viewers cannot read KPIs', 'Not allowed', $$select public.dashboard_kpis(null, null)$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000008');
select tests.expect_denied('a suspended administrator cannot read KPIs', 'Not allowed', $$select public.dashboard_kpis(null, null)$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000003');
select tests.expect_value('admissions sees admissions and students, not operations or finance',
  $$select string_agg(k, ',' order by k) from jsonb_object_keys(public.dashboard_kpis(null, null)) k$$, 'admissions,period,students');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000004');
select tests.expect_value('academic managers see operations and students only',
  $$select string_agg(k, ',' order by k) from jsonb_object_keys(public.dashboard_kpis(null, null)) k$$, 'operations,period,students');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000005');
select tests.expect_value('finance sees finance only',
  $$select string_agg(k, ',' order by k) from jsonb_object_keys(public.dashboard_kpis(null, null)) k$$, 'finance,period');
select tests.expect_value('finance never sees estimated teacher cost or net revenue',
  $$select (public.dashboard_kpis(null, null)::text ~* 'teacher_cost|net_revenue|net')::text$$, 'false');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('super admins see every group',
  $$select string_agg(k, ',' order by k) from jsonb_object_keys(public.dashboard_kpis(null, null)) k$$, 'admissions,finance,operations,period,students');
select tests.expect_value('the default period is the current Cairo calendar month',
  $$select (p ->> 'from') || '|' || (p ->> 'to') || '|' || (p ->> 'timezone') from (select public.dashboard_kpis(null, null) -> 'period' p) x$$,
  to_char(date_trunc('month', now() at time zone 'Africa/Cairo'), 'YYYY-MM-DD') || '|'
    || to_char(date_trunc('month', now() at time zone 'Africa/Cairo') + interval '1 month - 1 day', 'YYYY-MM-DD') || '|Africa/Cairo');
select tests.expect_value('today is the Cairo date',
  $$select public.dashboard_kpis(null, null) #>> '{period,today}'$$, to_char(now() at time zone 'Africa/Cairo', 'YYYY-MM-DD'));
select tests.expect_denied('an end date before the start date is refused', 'end date is before', $$select public.dashboard_kpis('2026-03-10', '2026-03-09')$$, array['22023']);
select tests.expect_denied('a period longer than three years is refused', 'at most three years', $$select public.dashboard_kpis('2020-01-01', '2026-01-01')$$, array['22023']);
select tests.expect_ok('a single-day period is accepted', $$select public.dashboard_kpis('2026-03-10', '2026-03-10')$$);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- B. Lead fixtures: Cairo date boundaries (March = UTC+2, July = UTC+3 summer time)
------------------------------------------------------------------------------

insert into public.leads (id, full_name, whatsapp, email, student_age, lead_type, status, created_at) values
  -- March boundaries (Cairo midnight is 22:00 UTC the day before)
  ('c3000000-0000-4000-8000-000000000001', 'Before March', '+201000000001', null, '9', 'student', 'contacted', '2026-02-28 21:59:59+00'),
  ('c3000000-0000-4000-8000-000000000002', 'First March Second', '+201000000002', null, '9', 'student', 'contacted', '2026-02-28 22:00:00+00'),
  ('c3000000-0000-4000-8000-000000000003', 'Last March Second', '+201000000003', null, '9', 'student', 'enrolled', '2026-03-31 21:59:59+00'),
  ('c3000000-0000-4000-8000-000000000004', 'After March', '+201000000004', null, '9', 'student', 'contacted', '2026-03-31 22:00:00+00'),
  ('c3000000-0000-4000-8000-000000000005', 'March Lost', '+201000000005', null, '9', null, 'lost', '2026-03-15 10:00:00+00'),
  ('c3000000-0000-4000-8000-000000000006', 'March Trainee', '+201000000006', null, null, 'teacher_training', 'new', '2026-03-15 10:00:00+00'),
  -- July boundaries (Cairo midnight is 21:00 UTC the day before during summer time)
  ('c3000000-0000-4000-8000-000000000011', 'Before July', '+201000000011', null, '9', 'student', 'contacted', '2026-06-30 20:59:59+00'),
  ('c3000000-0000-4000-8000-000000000012', 'First July Second', '+201000000012', null, '9', 'student', 'contacted', '2026-06-30 21:00:00+00'),
  ('c3000000-0000-4000-8000-000000000013', 'Last July Second', '+201000000013', null, '9', 'student', 'contacted', '2026-07-31 20:59:59+00'),
  ('c3000000-0000-4000-8000-000000000014', 'After July', '+201000000014', null, '9', 'student', 'contacted', '2026-07-31 21:00:00+00');

-- March student cohort: 3 student leads (First, Last, Lost); 1 converted. Trainee tracked separately.
insert into public.students (id, student_name, lead_id, status, enrolled_at) values
  ('c4000000-0000-4000-8000-000000000003', 'Kpi Learner Last March', 'c3000000-0000-4000-8000-000000000003', 'active', '2026-03-31 21:59:59+00'),
  ('c4000000-0000-4000-8000-000000000004', 'Kpi Learner April', null, 'active', '2026-03-31 22:00:00+00'),
  ('c4000000-0000-4000-8000-000000000005', 'Kpi Learner Never Enrolled', null, 'active', null);
update public.leads set converted_student_id = 'c4000000-0000-4000-8000-000000000003' where id = 'c3000000-0000-4000-8000-000000000003';

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('A1 counts student leads from Cairo 00:00 on the 1st to 23:59:59 on the 31st (March, UTC+2)',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A1_new_student_leads')$$, '3');
select tests.expect_value('A1 uses Cairo summer time in July (UTC+3)',
  $$select tests.delta('jul', '2026-07-01', '2026-07-31', 'admissions.A1_new_student_leads')$$, '2');
select tests.expect_value('a lead with no lead type counts as a student lead; training leads do not',
  $$select tests.delta('mar', '2026-03-15', '2026-03-15', 'admissions.A1_new_student_leads')$$, '1');
select tests.expect_value('T1 counts training applications separately',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.T1_new_training_applications')$$, '1');
select tests.expect_value('A8 cohort conversion: converted ÷ all student leads created in the period, lost included',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A8_lead_conversion.numerator') || '/' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A8_lead_conversion.denominator')$$, '1/3');
select tests.expect_value('A10 enrolments use enrolled_at on Cairo dates; a missing enrolment date is not counted',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A10_enrolments')$$, '1');
select tests.expect_value('a period with no data returns zeroes, not errors',
  $$select (k #>> '{admissions,A1_new_student_leads}') || '|' || (k #>> '{admissions,A8_lead_conversion,denominator}') || '|' || (k #>> '{finance,F1_collected}')
    from (select public.dashboard_kpis('1999-01-01', '1999-01-31') k) x$$, '0|0|[]');
reset role; select tests.logout();

------------------------------------------------------------------------------
-- C. Live pipeline counts (relative to now)
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.snap('live', null, null);
reset role; select tests.logout();

insert into public.leads (id, full_name, whatsapp, lead_type, status, assigned_to, next_follow_up_at, created_at) values
  ('c3000000-0000-4000-8000-000000000021', 'Awaiting Old', '+201000000021', 'student', 'new', null, null, now() - interval '20 days'),
  ('c3000000-0000-4000-8000-000000000022', 'Awaiting Assigned', '+201000000022', 'student', 'new', 'c1000000-0000-4000-8000-000000000003', null, now() - interval '1 day'),
  ('c3000000-0000-4000-8000-000000000023', 'Contacted Unassigned', '+201000000023', 'student', 'contacted', null,
     ((now() at time zone 'Africa/Cairo')::date::timestamp + time '23:30') at time zone 'Africa/Cairo', now() - interval '3 days'),
  ('c3000000-0000-4000-8000-000000000024', 'Follow Up Overdue', '+201000000024', 'student', 'no_response', null, now() - interval '3 days', now() - interval '9 days'),
  ('c3000000-0000-4000-8000-000000000025', 'Follow Up Tomorrow', '+201000000025', 'student', 'follow_up_later', null,
     ((now() at time zone 'Africa/Cairo')::date::timestamp + interval '1 day') at time zone 'Africa/Cairo', now() - interval '9 days'),
  ('c3000000-0000-4000-8000-000000000026', 'Lost With Follow Up', '+201000000026', 'student', 'lost', null, now() - interval '3 days', now() - interval '9 days'),
  ('c3000000-0000-4000-8000-000000000027', 'Trainee Awaiting', '+201000000027', 'teacher_training', 'new', null, now() - interval '1 day', now() - interval '2 days');

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('A2 awaiting first contact: student leads with status new only',
  $$select tests.delta('live', null, null, 'admissions.A2_awaiting_first_contact')$$, '2');
select tests.expect_value('A2 reports the oldest waiting lead age in Cairo days',
  $$select ((public.dashboard_kpis(null, null) #>> '{admissions,A2_oldest_age_days}')::int >= 20)::text$$, 'true');
select tests.expect_value('A3 unassigned: new or contacted student leads with no owner',
  $$select tests.delta('live', null, null, 'admissions.A3_unassigned')$$, '2');
select tests.expect_value('A4 follow-ups due by the end of today (Cairo), lost and enrolled leads excluded',
  $$select tests.delta('live', null, null, 'admissions.A4_follow_ups_due')$$, '2');
select tests.expect_value('A4 overdue: follow-ups dated before today (Cairo)',
  $$select tests.delta('live', null, null, 'admissions.A4_follow_ups_overdue')$$, '1');
select tests.expect_value('T2 training applicants awaiting contact are tracked separately',
  $$select tests.delta('live', null, null, 'admissions.T2_training_awaiting_contact')$$, '1');
reset role; select tests.logout();

------------------------------------------------------------------------------
-- D. Trials: held, show rate, conversion, next 7 days, awaiting outcome
------------------------------------------------------------------------------

insert into public.leads (id, full_name, whatsapp, lead_type, status, created_at) values
  ('c3000000-0000-4000-8000-000000000031', 'Trial Converted', '+201000000031', 'student', 'enrolled', '2026-03-02 10:00+00'),
  ('c3000000-0000-4000-8000-000000000032', 'Trial Not Converted', '+201000000032', 'student', 'trial_completed', '2026-03-02 10:00+00'),
  ('c3000000-0000-4000-8000-000000000033', 'Trial Completed', '+201000000033', 'student', 'trial_completed', '2026-03-02 10:00+00'),
  ('c3000000-0000-4000-8000-000000000034', 'Trial No Show', '+201000000034', 'student', 'no_response', '2026-03-02 10:00+00'),
  ('c3000000-0000-4000-8000-000000000035', 'Trial Trainee', '+201000000035', 'teacher_training', 'trial_completed', '2026-03-02 10:00+00'),
  ('c3000000-0000-4000-8000-000000000036', 'Trial Upcoming', '+201000000036', 'student', 'trial_scheduled', now() - interval '1 day'),
  ('c3000000-0000-4000-8000-000000000037', 'Trial Next Week Plus', '+201000000037', 'student', 'trial_scheduled', now() - interval '1 day'),
  ('c3000000-0000-4000-8000-000000000038', 'Trial Past Open', '+201000000038', 'student', 'trial_scheduled', now() - interval '5 days');

insert into public.classes (id, session_type, lead_id, class_date, start_time, duration_minutes, timezone, status) values
  ('c5000000-0000-4000-8000-000000000031', 'trial', 'c3000000-0000-4000-8000-000000000031', '2026-03-10', '10:00', 30, 'Africa/Cairo', 'completed'),
  ('c5000000-0000-4000-8000-000000000032', 'trial', 'c3000000-0000-4000-8000-000000000032', '2026-03-10', '11:00', 30, 'Africa/Cairo', 'completed'),
  ('c5000000-0000-4000-8000-000000000033', 'trial', 'c3000000-0000-4000-8000-000000000033', '2026-03-31', '23:30', 30, 'Africa/Cairo', 'completed'),
  ('c5000000-0000-4000-8000-000000000034', 'trial', 'c3000000-0000-4000-8000-000000000034', '2026-03-10', '12:00', 30, 'Africa/Cairo', 'student_absent'),
  ('c5000000-0000-4000-8000-000000000035', 'trial', 'c3000000-0000-4000-8000-000000000035', '2026-03-10', '13:00', 30, 'Africa/Cairo', 'completed'),
  ('c5000000-0000-4000-8000-000000000036', 'trial', 'c3000000-0000-4000-8000-000000000036',
     ((now() + interval '2 days') at time zone 'Africa/Cairo')::date, ((now() + interval '2 days') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'scheduled'),
  ('c5000000-0000-4000-8000-000000000037', 'trial', 'c3000000-0000-4000-8000-000000000037',
     ((now() + interval '8 days') at time zone 'Africa/Cairo')::date, ((now() + interval '8 days') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'scheduled'),
  ('c5000000-0000-4000-8000-000000000038', 'trial', 'c3000000-0000-4000-8000-000000000038',
     ((now() - interval '3 hours') at time zone 'Africa/Cairo')::date, ((now() - interval '3 hours') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'scheduled');

insert into public.free_trials (id, lead_id, class_id, trial_date, trial_time, status) values
  ('c6000000-0000-4000-8000-000000000031', 'c3000000-0000-4000-8000-000000000031', 'c5000000-0000-4000-8000-000000000031', '2026-03-10', '10:00', 'converted'),
  ('c6000000-0000-4000-8000-000000000032', 'c3000000-0000-4000-8000-000000000032', 'c5000000-0000-4000-8000-000000000032', '2026-03-10', '11:00', 'not_converted'),
  ('c6000000-0000-4000-8000-000000000033', 'c3000000-0000-4000-8000-000000000033', 'c5000000-0000-4000-8000-000000000033', '2026-03-31', '23:30', 'completed'),
  ('c6000000-0000-4000-8000-000000000034', 'c3000000-0000-4000-8000-000000000034', 'c5000000-0000-4000-8000-000000000034', '2026-03-10', '12:00', 'no_show'),
  ('c6000000-0000-4000-8000-000000000035', 'c3000000-0000-4000-8000-000000000035', 'c5000000-0000-4000-8000-000000000035', '2026-03-10', '13:00', 'completed'),
  ('c6000000-0000-4000-8000-000000000036', 'c3000000-0000-4000-8000-000000000036', 'c5000000-0000-4000-8000-000000000036', current_date + 2, '10:00', 'scheduled'),
  ('c6000000-0000-4000-8000-000000000037', 'c3000000-0000-4000-8000-000000000037', 'c5000000-0000-4000-8000-000000000037', current_date + 8, '10:00', 'scheduled'),
  ('c6000000-0000-4000-8000-000000000038', 'c3000000-0000-4000-8000-000000000038', 'c5000000-0000-4000-8000-000000000038', current_date, '10:00', 'scheduled');

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('A6 trials held in March (a 23:30 Cairo session on the 31st included), training trials excluded',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A6_trials_held')$$, '3');
select tests.expect_value('A7 show rate = held ÷ (held + no-show)',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A7_trial_show_rate.numerator') || '/' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A7_trial_show_rate.denominator')$$, '3/4');
select tests.expect_value('A9 trial conversion = converted ÷ held',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A9_trial_conversion.numerator') || '/' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'admissions.A9_trial_conversion.denominator')$$, '1/3');
select tests.expect_value('A5 trials in the next 7 days (8 days ahead and past trials excluded)',
  $$select tests.delta('now', null, null, 'admissions.A5_trials_next_7_days')$$, '1');
select tests.expect_value('a past trial with no outcome is flagged as awaiting an outcome',
  $$select tests.delta('now', null, null, 'admissions.A5b_trials_awaiting_outcome')$$, '1');
select tests.expect_value('the awaiting-outcome trial is also a session without outcome (O2)',
  $$select tests.delta('now', null, null, 'operations.O2_sessions_without_outcome')$$, '1');
select tests.expect_value('the trial is still scheduled: indicators never change stored statuses',
  $$select (select status::text from public.free_trials where id = 'c6000000-0000-4000-8000-000000000038') || '|' ||
           (select status::text from public.leads where id = 'c3000000-0000-4000-8000-000000000038')$$, 'scheduled|trial_scheduled');
reset role; select tests.logout();

------------------------------------------------------------------------------
-- E. Internal/Test classification
------------------------------------------------------------------------------

-- Two leads on one family number: the test enquiry and a real sibling.
insert into public.leads (id, full_name, whatsapp, email, student_age, lead_type, status, created_at) values
  ('c3000000-0000-4000-8000-000000000041', 'Staff Test Booking', '+20 100 000 0041', null, '30', 'student', 'contacted', '2026-03-20 10:00+00'),
  ('c3000000-0000-4000-8000-000000000042', 'Real Sibling', '0100 000 0041', null, '8', 'student', 'contacted', '2026-03-22 10:00+00');
insert into public.classes (id, session_type, lead_id, class_date, start_time, duration_minutes, timezone, status) values
  ('c5000000-0000-4000-8000-000000000041', 'trial', 'c3000000-0000-4000-8000-000000000041', '2026-03-21', '10:00', 30, 'Africa/Cairo', 'completed');
insert into public.free_trials (id, lead_id, class_id, trial_date, trial_time, status) values
  ('c6000000-0000-4000-8000-000000000041', 'c3000000-0000-4000-8000-000000000041', 'c5000000-0000-4000-8000-000000000041', '2026-03-21', '10:00', 'completed');

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.snap('mar2', '2026-03-01', '2026-03-31');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000003'); -- admissions
select tests.expect_denied('admissions staff cannot classify leads', 'Only an active administrator',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$);
select tests.expect_denied('admissions staff cannot set the flag directly', 'Internal/Test classification action',
  $$update public.leads set is_internal = true where id = 'c3000000-0000-4000-8000-000000000041'$$);
select tests.expect_denied('a new lead cannot be created as internal through the API', 'created as regular leads',
  $$insert into public.leads (full_name, whatsapp, lead_type, status, is_internal) values ('Sneaky', '+201000009999', 'student', 'new', true)$$);
select tests.expect_ok('admissions can still edit other lead fields',
  $$update public.leads set status = 'contacted', lost_reason = null where id = 'c3000000-0000-4000-8000-000000000042'$$);
select tests.expect_value('admissions staff cannot read the classification audit',
  $$select count(*)::text from public.lead_classification_events$$, '0');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000008');
select tests.expect_denied('a suspended administrator cannot classify leads', 'Only an active administrator',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$);
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000002'); -- admin
select tests.expect_denied('administrators cannot set the flag directly either', 'Internal/Test classification action',
  $$update public.leads set is_internal = true where id = 'c3000000-0000-4000-8000-000000000041'$$);
select tests.expect_denied('a reason is required', 'reason of at least 10 characters',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, '   ')$$, array['22023']);
select tests.expect_denied('a meaningless reason is refused', 'reason of at least 10 characters',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'xxxxxxxxxxxx')$$, array['22023']);
select tests.expect_denied('an unknown lead is reported', 'Lead not found',
  $$select public.set_lead_classification('c3ffffff-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$, array['P0002']);
select tests.expect_ok('an administrator classifies the staff test booking with a reason',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$);
select tests.expect_denied('classifying twice is refused instead of writing a duplicate audit row', 'already has this classification',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$, array['22023']);
select tests.expect_value('the lead records who, when and why',
  $$select is_internal || '|' || internal_reason || '|' || (internal_marked_by = auth.uid()) || '|' || (internal_marked_at is not null)
    from public.leads where id = 'c3000000-0000-4000-8000-000000000041'$$, 'true|Staff booking used to test the form|true|true');
select tests.expect_value('the change is in the classification audit and on the lead timeline',
  $$select tests.event_count('c3000000-0000-4000-8000-000000000041') || '|' || tests.activity_count('c3000000-0000-4000-8000-000000000041')$$, '1|1');
select tests.expect_value('administrators can read the audit',
  $$select from_internal || '>' || to_internal || '|' || actor_role from public.lead_classification_events where lead_id = 'c3000000-0000-4000-8000-000000000041'$$, 'false>true|admin');
select tests.expect_denied('the audit cannot be edited', 'permission denied',
  $$update public.lead_classification_events set reason = 'changed' where lead_id = 'c3000000-0000-4000-8000-000000000041'$$);
select tests.expect_denied('the audit cannot be deleted', 'permission denied',
  $$delete from public.lead_classification_events where lead_id = 'c3000000-0000-4000-8000-000000000041'$$);
select tests.expect_value('the sibling sharing the number is NOT classified automatically',
  $$select is_internal::text from public.leads where id = 'c3000000-0000-4000-8000-000000000042'$$, 'false');
select tests.expect_value('the internal lead and its trial leave A1, A6 and A7; the sibling stays',
  $$select tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A1_new_student_leads') || '|' ||
           tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A6_trials_held') || '|' ||
           tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A7_trial_show_rate.denominator') || '|' ||
           tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A8_lead_conversion.denominator') || '|' ||
           tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.internal_leads_excluded')$$, '-1|-1|-1|-1|1');
select tests.expect_value('operations still counts the session that really happened',
  $$select tests.delta('mar2', '2026-03-01', '2026-03-31', 'operations.O5_sessions_completed.total')$$, '0');
select tests.expect_value('the original lead, trial and session are preserved',
  $$select (select count(*) from public.leads where id = 'c3000000-0000-4000-8000-000000000041') || '|' ||
           (select status::text from public.free_trials where id = 'c6000000-0000-4000-8000-000000000041') || '|' ||
           (select status::text from public.classes where id = 'c5000000-0000-4000-8000-000000000041')$$, '1|completed|completed');
select tests.expect_ok('an administrator can reverse the classification with a reason',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', false, 'Confirmed this was a real family enquiry')$$);
select tests.expect_value('reversing clears the marker and is audited again',
  $$select is_internal || '|' || coalesce(internal_reason, '-') || '|' || tests.event_count(id) || '|' || tests.activity_count(id)
    from public.leads where id = 'c3000000-0000-4000-8000-000000000041'$$, 'false|-|2|2');
select tests.expect_value('the KPIs count it again',
  $$select tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A1_new_student_leads')$$, '0');
select tests.expect_ok('classify it again for the internal-enrolment check',
  $$select public.set_lead_classification('c3000000-0000-4000-8000-000000000041', true, 'Staff booking used to test the form')$$);
reset role; select tests.logout();

-- An enrolment from an internal lead is excluded from A10; the student record itself is untouched.
insert into public.students (id, student_name, lead_id, status, enrolled_at) values
  ('c4000000-0000-4000-8000-000000000041', 'Kpi Staff Learner', 'c3000000-0000-4000-8000-000000000041', 'active', '2026-03-23 10:00+00');
select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('an enrolment from an internal lead is not an admissions enrolment',
  $$select tests.delta('mar2', '2026-03-01', '2026-03-31', 'admissions.A10_enrolments')$$, '0');
select tests.expect_value('but the learner still counts as an active student',
  $$select tests.delta('mar2', '2026-03-01', '2026-03-31', 'students.S1_active_students')$$, '1');
reset role; select tests.logout();

-- The migration context and the service role keep working (lead intake runs as service role).
select tests.expect_ok('trusted server code can still insert leads',
  $$insert into public.leads (full_name, whatsapp, lead_type, status) values ('Server Intake', '+201000008888', 'student', 'new')$$);
select tests.expect_denied('the audit is append-only even for the database owner', 'append-only',
  $$delete from public.lead_classification_events$$, array['42501']);

------------------------------------------------------------------------------
-- F. Contact signals: possible duplicates versus shared family contacts
------------------------------------------------------------------------------

insert into public.leads (id, full_name, whatsapp, email, student_age, program_id, lead_type, status, created_at) values
  -- Same parent, same child, submitted twice a week apart with different phone formatting.
  ('c3000000-0000-4000-8000-000000000051', 'Amina Test', '+20 111 222 3333', null, '10', null, 'student', 'new', '2026-04-01 10:00+00'),
  ('c3000000-0000-4000-8000-000000000052', '  amina   TEST ', '01112223333', null, '10', null, 'student', 'new', '2026-04-08 10:00+00'),
  -- A sibling on the same number: different name and age.
  ('c3000000-0000-4000-8000-000000000053', 'Omar Test', '00201112223333', null, '7', null, 'student', 'new', '2026-04-03 10:00+00'),
  -- Double submit within 10 minutes with a typo in the name, same age.
  ('c3000000-0000-4000-8000-000000000054', 'Yusuf Kpi', '+44 7700 900123', 'Parent@Example.test', '12', null, 'student', 'new', '2026-04-05 10:00+00'),
  ('c3000000-0000-4000-8000-000000000055', 'Yousuf Kpi', '+44 7700 900999', 'parent@example.test ', '12', null, 'student', 'new', '2026-04-05 10:04+00'),
  -- Two siblings submitted together within 10 minutes: different ages, so not duplicates.
  ('c3000000-0000-4000-8000-000000000056', 'Sara Kpi', '+1 202 555 0101', null, '9', null, 'student', 'new', '2026-04-06 10:00+00'),
  ('c3000000-0000-4000-8000-000000000057', 'Lina Kpi', '+1 202 555 0101', null, '6', null, 'student', 'new', '2026-04-06 10:03+00'),
  -- The parent also applied for teacher training: shared contact, not a duplicate.
  ('c3000000-0000-4000-8000-000000000058', 'Sara Kpi', '+1 202 555 0101', null, null, null, 'teacher_training', 'new', '2026-04-06 10:05+00'),
  -- Too few digits to compare.
  ('c3000000-0000-4000-8000-000000000059', 'Short Number A', '12345', null, '9', null, 'student', 'new', '2026-04-07 10:00+00'),
  ('c3000000-0000-4000-8000-00000000005a', 'Short Number B', '12345', null, '9', null, 'student', 'new', '2026-04-07 10:01+00');

select tests.login('c1000000-0000-4000-8000-000000000003');
select tests.expect_value('a repeat enquiry for the same child is a possible duplicate across phone formats',
  $$select tests.signals('c3000000-0000-4000-8000-000000000051')$$, '2|1|false');
select tests.expect_value('a sibling on the same family number is a shared contact, not a duplicate',
  $$select tests.signals('c3000000-0000-4000-8000-000000000053')$$, '2|0|false');
select tests.expect_value('a double submission within 10 minutes (email match, name typo) is a possible duplicate',
  $$select tests.signals('c3000000-0000-4000-8000-000000000055')$$, '1|1|false');
select tests.expect_value('siblings submitted together with different ages are not duplicates',
  $$select tests.signals('c3000000-0000-4000-8000-000000000057')$$, '2|0|false');
select tests.expect_value('a training application from the same parent is not a duplicate of the student lead',
  $$select tests.signals('c3000000-0000-4000-8000-000000000058')$$, '2|0|false');
select tests.expect_value('numbers with fewer than 7 digits are not compared',
  $$select tests.signals('c3000000-0000-4000-8000-000000000059')$$, '0|0|false');
select tests.expect_value('the past trial with no outcome is flagged on its lead',
  $$select tests.signals('c3000000-0000-4000-8000-000000000038')$$, '0|0|true');
select tests.expect_value('signals never change or hide records',
  $$select count(*)::text from public.leads where id::text like 'c3000000-0000-4000-8000-00000000005%' and status = 'new' and not is_internal$$, '10');
select tests.expect_value('signals return one row per requested lead, and none for unknown ids',
  $$select count(*)::text from public.lead_contact_signals(array['c3000000-0000-4000-8000-000000000051', 'c3000000-0000-4000-8000-000000000053', gen_random_uuid()]::uuid[])$$, '2');
select tests.expect_denied('at most 2000 leads per request', 'at most 2000',
  $$select * from public.lead_contact_signals(array(select gen_random_uuid() from generate_series(1, 2001)))$$, array['22023']);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- G. Money: per currency, never summed across currencies; no estimated costs
------------------------------------------------------------------------------

insert into public.payments (id, student_id, amount, currency, status, payment_date, next_due_date) values
  ('c7000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000003', 100.50, 'USD', 'paid', '2026-03-01', null),
  ('c7000000-0000-4000-8000-000000000002', 'c4000000-0000-4000-8000-000000000003', 49.50, 'USD', 'paid', '2026-03-31', null),
  ('c7000000-0000-4000-8000-000000000003', 'c4000000-0000-4000-8000-000000000003', 999, 'USD', 'paid', '2026-04-01', null),
  ('c7000000-0000-4000-8000-000000000004', 'c4000000-0000-4000-8000-000000000003', 999, 'USD', 'paid', '2026-02-28', null),
  ('c7000000-0000-4000-8000-000000000005', 'c4000000-0000-4000-8000-000000000003', 1500, 'EGP', 'paid', '2026-03-15', null),
  ('c7000000-0000-4000-8000-000000000006', 'c4000000-0000-4000-8000-000000000003', 70, 'GBP', 'paid', '2026-03-15', null),
  ('c7000000-0000-4000-8000-000000000007', 'c4000000-0000-4000-8000-000000000003', 500, 'EGP', 'refunded', '2026-03-15', null),
  ('c7000000-0000-4000-8000-000000000008', 'c4000000-0000-4000-8000-000000000003', 500, 'EGP', 'cancelled', '2026-03-15', null),
  ('c7000000-0000-4000-8000-000000000009', 'c4000000-0000-4000-8000-000000000003', 200, 'EGP', 'pending', null, current_date + 30),
  ('c7000000-0000-4000-8000-00000000000a', 'c4000000-0000-4000-8000-000000000003', 300, 'EGP', 'pending', null, current_date - 2),
  ('c7000000-0000-4000-8000-00000000000b', 'c4000000-0000-4000-8000-000000000003', 25, 'USD', 'overdue', null, current_date - 10),
  ('c7000000-0000-4000-8000-00000000000c', 'c4000000-0000-4000-8000-000000000003', 10, null, 'paid', '2026-03-15', null);

select tests.login('c1000000-0000-4000-8000-000000000005');
select tests.expect_value('F1 USD: paid on 1 and 31 March counted, 28 Feb and 1 April not',
  $$select tests.money_delta('mar', '2026-03-01', '2026-03-31', 'F1_collected', 'USD')$$, '150.00|2');
select tests.expect_value('F1 EGP: refunded and cancelled payments are not collected revenue',
  $$select tests.money_delta('mar', '2026-03-01', '2026-03-31', 'F1_collected', 'EGP')$$, '1500|1');
select tests.expect_value('F1 GBP is its own line',
  $$select tests.money_delta('mar', '2026-03-01', '2026-03-31', 'F1_collected', 'GBP')$$, '70|1');
select tests.expect_value('a payment with no currency is shown under (none), never merged into another currency',
  $$select tests.money_delta('mar', '2026-03-01', '2026-03-31', 'F1_collected', '(none)')$$, '10|1');
select tests.expect_value('F1 has one line per currency and no grand total',
  $$select (select count(*) from jsonb_array_elements(public.dashboard_kpis('2026-03-01', '2026-03-31') #> '{finance,F1_collected}') e
             where e ->> 'currency' in ('USD', 'EGP', 'GBP', '(none)'))::text || '|' ||
           (public.dashboard_kpis('2026-03-01', '2026-03-31') -> 'finance' ? 'total')::text$$, '4|false');
select tests.expect_value('F2 outstanding EGP and its overdue part (due before Cairo today)',
  $$select (e ->> 'amount') || '|' || (e ->> 'rows') || '|' || (e ->> 'overdue_amount') || '|' || (e ->> 'overdue_rows')
    from jsonb_array_elements(public.dashboard_kpis(null, null) #> '{finance,F2_outstanding}') e where e ->> 'currency' = 'EGP'$$, '500|2|300|1');
select tests.expect_value('F2 outstanding counts across currencies are row counts, not money',
  $$select tests.delta('now', null, null, 'finance.F2_outstanding_rows') || '|' || tests.delta('now', null, null, 'finance.F2_overdue_rows')$$, '3|2');
select tests.expect_value('payment status counts are exact and split pending from overdue by due date',
  $$select tests.delta('now', null, null, 'finance.payment_counts.paid') || '|' || tests.delta('now', null, null, 'finance.payment_counts.pending_not_due') || '|' ||
           tests.delta('now', null, null, 'finance.payment_counts.overdue') || '|' || tests.delta('now', null, null, 'finance.payment_counts.refunded') || '|' ||
           tests.delta('now', null, null, 'finance.payment_counts.cancelled') || '|' || tests.delta('now', null, null, 'finance.payment_counts.total')$$, '7|1|2|1|1|12');
select tests.expect_value('F4 payments due within 7 days (overdue included, due in 30 days excluded)',
  $$select tests.delta('now', null, null, 'finance.F4_payments_due_7_days')$$, '2');
reset role; select tests.logout();

-- The Operations "Payments due" list uses the Cairo date, like F4 and its "of N" total.
-- academy_ops_overview has two reviewed changes since 20261201150000: the Cairo payments-due date (1C,
-- 20261222100000) and the exact enrollment-setup list (Phase 3, 20261223100000). The pin is the 20261223100000
-- function with the Cairo date mapped back, so any other change still fails. Carriage returns are removed first:
-- a Windows checkout loads migrations with CRLF, hosted databases with LF.
select tests.expect_value('academy_ops_overview is the 20261223100000 function: the 20261201150000 function with only the Cairo payments-due date and the exact enrollment list changed',
  $$select md5(replace(replace(prosrc, chr(13), ''), 'p.next_due_date <= v_today + 7', 'p.next_due_date <= current_date + 7')) || '|' ||
           (length(prosrc) - length(replace(prosrc, 'current_date', '')))::text
    from pg_proc where oid = 'public.academy_ops_overview()'::regprocedure$$, '7b8d1583831cf47c1aa38bbad322a8bf|0');
select tests.expect_value('academy_ops_overview takes the payments-due date from Cairo and the enrollment list from the exact function',
  $$select (position('p.next_due_date <= v_today + 7' in prosrc) > 0 and position('public.academy_enrollment_incomplete(100, 0)' in prosrc) > 0)::text
    from pg_proc where oid = 'public.academy_ops_overview()'::regprocedure$$, 'true');
insert into public.payments (id, student_id, amount, currency, status, next_due_date) values
  ('c7000000-0000-4000-8000-0000000000d7', 'c4000000-0000-4000-8000-000000000003', 7, 'EGP', 'pending', (now() at time zone 'Africa/Cairo')::date + 7),
  ('c7000000-0000-4000-8000-0000000000d8', 'c4000000-0000-4000-8000-000000000003', 8, 'EGP', 'pending', (now() at time zone 'Africa/Cairo')::date + 8);
-- Independent count, taken as the database owner (no row-level security).
select set_config('tests.payments_due_expected', (select n || '|' || n || '|' || least(n, 50) from (select count(*)::int n from public.payments p
  join public.students s on s.id = p.student_id where p.status in ('pending', 'overdue')
  and (p.next_due_date is null or p.next_due_date <= (now() at time zone 'Africa/Cairo')::date + 7)) c), true);
select tests.login('c1000000-0000-4000-8000-000000000005');
select tests.expect_value('payments-due list: due on Cairo today + 7 is listed, Cairo today + 8 is not',
  $$select string_agg(e ->> 'amount', ',' order by e ->> 'amount') from jsonb_array_elements(public.academy_ops_overview() -> 'payments_due') e
    where e ->> 'payment_id' like 'c7000000-0000-4000-8000-0000000000d%'$$, '7');
select tests.expect_value('payments-due list total, F4 and the listed rows agree',
  $$select (public.dashboard_kpis(null, null) #>> '{finance,list_totals,payments_due}') || '|' ||
           (public.dashboard_kpis(null, null) #>> '{finance,F4_payments_due_7_days}') || '|' ||
           jsonb_array_length(public.academy_ops_overview() -> 'payments_due')::text$$,
  current_setting('tests.payments_due_expected'));
reset role; select tests.logout();

-- Historical teacher cost / net revenue values stay untouched by payment updates.
update public.payments set teacher_cost = 123.45, net_revenue = 876.55 where id = 'c7000000-0000-4000-8000-000000000005';
select tests.login('c1000000-0000-4000-8000-000000000005');
update public.payments set amount = 1600, status = 'paid', payment_date = '2026-03-16', next_due_date = null, notes = 'edited', currency = 'EGP',
  sessions_included = 8, sessions_remaining = 8, updated_at = now() where id = 'c7000000-0000-4000-8000-000000000005';
update public.payments set status = 'refunded', refunded_at = now(), updated_at = now() where id = 'c7000000-0000-4000-8000-000000000005';
reset role; select tests.logout();
select tests.expect_value('a finance edit and a status change keep the historical teacher cost and net revenue',
  $$select teacher_cost::text || '|' || net_revenue::text || '|' || amount::text || '|' || status from public.payments where id = 'c7000000-0000-4000-8000-000000000005'$$,
  '123.45|876.55|1600|refunded');
update public.payments set amount = 1500, status = 'paid', payment_date = '2026-03-15', refunded_at = null where id = 'c7000000-0000-4000-8000-000000000005';

------------------------------------------------------------------------------
-- H. Operations: sessions, reports, attendance, cut-over
------------------------------------------------------------------------------

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.snap('ops', null, null);
reset role; select tests.logout();

insert into public.classes (id, session_type, student_id, class_date, start_time, duration_minutes, timezone, status, report_submitted_at) values
  ('c5000000-0000-4000-8000-000000000061', 'regular', 'c4000000-0000-4000-8000-000000000003', '2026-03-05', '10:00', 30, 'Africa/Cairo', 'completed', '2026-03-05 12:00+00'),
  ('c5000000-0000-4000-8000-000000000062', 'regular', 'c4000000-0000-4000-8000-000000000003', '2026-03-06', '10:00', 30, 'Africa/Cairo', 'completed', null),
  ('c5000000-0000-4000-8000-000000000063', 'regular', 'c4000000-0000-4000-8000-000000000003', '2026-03-07', '10:00', 30, 'Africa/Cairo', 'cancelled', null),
  ('c5000000-0000-4000-8000-000000000064', 'regular', 'c4000000-0000-4000-8000-000000000003',
     (now() at time zone 'Africa/Cairo')::date, '23:50', 30, 'Africa/Cairo', 'scheduled', null);
insert into public.attendance (class_id, student_id, status) values
  ('c5000000-0000-4000-8000-000000000061', 'c4000000-0000-4000-8000-000000000003', 'present'),
  ('c5000000-0000-4000-8000-000000000062', 'c4000000-0000-4000-8000-000000000003', 'late'),
  ('c5000000-0000-4000-8000-000000000063', 'c4000000-0000-4000-8000-000000000003', 'excused'),
  ('c5000000-0000-4000-8000-000000000064', 'c4000000-0000-4000-8000-000000000003', 'absent');

select tests.login('c1000000-0000-4000-8000-000000000004');
select tests.expect_value('O5 sessions completed in March, split by type (5 trials incl. internal + 2 regular)',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O5_sessions_completed.total') || '|' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O5_sessions_completed.regular')$$, '7|2');
select tests.expect_value('O6 report completion = regular completed with a report ÷ regular completed',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O6_report_completion.numerator') || '/' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O6_report_completion.denominator')$$, '1/2');
select tests.expect_value('O3 reports overdue counts the completed session without a report',
  $$select tests.delta('ops', null, null, 'operations.O3_reports_overdue')$$, '1');
select tests.expect_value('O7 attendance = (present + late) ÷ (present + late + absent); excused is shown but not in the rate',
  $$select tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O7_attendance.numerator') || '/' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O7_attendance.denominator') || '|' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O7_attendance.excused')$$, '2/2|1');
select tests.expect_value('O1 sessions today uses the Cairo date of the session (23:50 Cairo is still today)',
  $$select tests.delta('ops', null, null, 'operations.O1_sessions_today')$$, '1');
select tests.expect_value('O4 attendance issues today are counted by the session date, not the marking time',
  $$select tests.delta('ops', null, null, 'operations.O4_attendance_issues_today')$$, '1');
reset role; select tests.logout();

update public.academy_settings set value = jsonb_build_object('date', '2026-04-01') where key = 'academy_operations_cutover';
select tests.login('c1000000-0000-4000-8000-000000000004');
select tests.expect_value('sessions before the cut-over are not reported as overdue or missing outcomes',
  $$select tests.delta('ops', null, null, 'operations.O3_reports_overdue') || '|' ||
           tests.delta('mar', '2026-03-01', '2026-03-31', 'operations.O6_report_completion.denominator')$$, '0|0');
reset role; select tests.logout();
update public.academy_settings set value = jsonb_build_object('date', '2000-01-01') where key = 'academy_operations_cutover';

------------------------------------------------------------------------------
-- I. Large dataset: exact counts well past any page size
------------------------------------------------------------------------------

insert into public.leads (full_name, whatsapp, lead_type, status, created_at, assigned_to)
select 'Bulk Student ' || g, '+2012' || lpad(g::text, 8, '0'), 'student', (case when g % 3 = 0 then 'new' else 'contacted' end)::public.lead_status,
       timestamptz '2026-05-01 00:00+03' + (g * interval '17 minutes'), case when g % 2 = 0 then 'c1000000-0000-4000-8000-000000000003'::uuid end
from generate_series(1, 2000) g;
insert into public.leads (full_name, whatsapp, lead_type, status, created_at)
select 'Bulk Trainee ' || g, '+2013' || lpad(g::text, 8, '0'), 'teacher_training', 'new', timestamptz '2026-05-02 00:00+03' + (g * interval '1 minute')
from generate_series(1, 1200) g;

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('2000 student leads in May are counted exactly (no 1000-row cap)',
  $$select tests.delta('may', '2026-05-01', '2026-05-31', 'admissions.A1_new_student_leads')$$,
  (select count(*)::text from public.leads where full_name like 'Bulk Student %' and created_at >= timestamptz '2026-05-01 00:00+03' and created_at < timestamptz '2026-06-01 00:00+03'));
select tests.expect_value('1200 training applications are counted exactly and separately',
  $$select tests.delta('may', '2026-05-01', '2026-05-31', 'admissions.T1_new_training_applications')$$, '1200');
select tests.expect_value('awaiting first contact matches an independent count',
  $$select (public.dashboard_kpis(null, null) #>> '{admissions,A2_awaiting_first_contact}')$$,
  (select count(*)::text from public.leads where coalesce(lead_type, 'student') = 'student' and status = 'new' and not is_internal));
select tests.expect_value('unassigned matches an independent count',
  $$select (public.dashboard_kpis(null, null) #>> '{admissions,A3_unassigned}')$$,
  (select count(*)::text from public.leads where coalesce(lead_type, 'student') = 'student' and status in ('new', 'contacted') and assigned_to is null and not is_internal));
select tests.expect_value('contact signals handle a full page of 2000 leads',
  $$select count(*)::text from public.lead_contact_signals(array(select id from public.leads where full_name like 'Bulk Student %'))$$, '2000');
reset role; select tests.logout();

rollback;

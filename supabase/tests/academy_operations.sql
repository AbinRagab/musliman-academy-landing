-- Academy operations: booking, guest join, reminders, trial report and
-- decision, enrollment, outcomes, package usage, teacher pay and role isolation.
-- Run only against a disposable LOCAL database with `npm run test:db`.
--
-- now() is fixed for the whole transaction; sessions are placed relative to it.
-- Context values (ids) are carried between checks in t.* settings.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Sessions in earlier months are part of this test, so move the cut-over back.
update public.academy_settings set value = '{"date": "2000-01-01"}'::jsonb where key = 'academy_operations_cutover';
-- Start from the shipped default policy (other local runs may have saved another).
update public.academy_settings set value = '{
  "student_package": {"completed": "deduct", "student_absent": "deduct", "excused": "no_deduct", "teacher_absent": "no_deduct",
    "academy_cancellation": "no_deduct", "student_advance_cancellation": "no_deduct", "student_late_cancellation": null},
  "teacher_pay": {"regular_completed": "completed_minutes", "trial_held": null, "trial_no_show": null, "student_absent": null, "student_late_cancellation": null},
  "reminders": {"offsets_minutes": [1440, 60], "recipients": ["learner", "teacher"]},
  "join_window": {"before_minutes": 15, "after_minutes": 15}
}'::jsonb where key = 'academy_operations_policy';

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000001', 'ops-admin@test.local'),
  ('a0000000-0000-4000-8000-000000000002', 'ops-admissions@test.local'),
  ('a0000000-0000-4000-8000-000000000003', 'ops-finance@test.local'),
  ('a0000000-0000-4000-8000-000000000004', 'ops-manager@test.local'),
  ('a0000000-0000-4000-8000-000000000011', 'ops-teacher-a@test.local'),
  ('a0000000-0000-4000-8000-000000000012', 'ops-teacher-b@test.local'),
  ('a0000000-0000-4000-8000-000000000013', 'ops-teacher-c@test.local'),
  ('a0000000-0000-4000-8000-000000000014', 'ops-teacher-d@test.local'),
  ('a0000000-0000-4000-8000-000000000021', 'family@test.local'),
  ('a0000000-0000-4000-8000-000000000022', 'other-student@test.local');

insert into public.profiles (id, full_name, email, role, status) values
  ('a0000000-0000-4000-8000-000000000001', 'Ops Admin', 'ops-admin@test.local', 'admin', 'active'),
  ('a0000000-0000-4000-8000-000000000002', 'Ops Admissions', 'ops-admissions@test.local', 'admissions', 'active'),
  ('a0000000-0000-4000-8000-000000000003', 'Ops Finance', 'ops-finance@test.local', 'finance', 'active'),
  ('a0000000-0000-4000-8000-000000000004', 'Ops Manager', 'ops-manager@test.local', 'academic_manager', 'active'),
  ('a0000000-0000-4000-8000-000000000011', 'Teacher Amal', 'ops-teacher-a@test.local', 'teacher', 'active'),
  ('a0000000-0000-4000-8000-000000000012', 'Teacher Bilal', 'ops-teacher-b@test.local', 'teacher', 'active'),
  ('a0000000-0000-4000-8000-000000000013', 'Teacher Caro', 'ops-teacher-c@test.local', 'teacher', 'active'),
  ('a0000000-0000-4000-8000-000000000014', 'Teacher Dina', 'ops-teacher-d@test.local', 'teacher', 'active'),
  ('a0000000-0000-4000-8000-000000000022', 'Other Student', 'other-student@test.local', 'student', 'active');

insert into public.teachers (id, profile_id, full_name, status, timezone, specialization) values
  ('b0000000-0000-4000-8000-000000000011', 'a0000000-0000-4000-8000-000000000011', 'Teacher Amal', 'active', 'Africa/Cairo', 'Quran'),
  ('b0000000-0000-4000-8000-000000000012', 'a0000000-0000-4000-8000-000000000012', 'Teacher Bilal', 'active', 'Asia/Riyadh', 'Quran, Arabic'),
  ('b0000000-0000-4000-8000-000000000013', 'a0000000-0000-4000-8000-000000000013', 'Teacher Caro', 'active', 'Europe/London', 'Arabic'),
  ('b0000000-0000-4000-8000-000000000014', 'a0000000-0000-4000-8000-000000000014', 'Teacher Dina', 'active', 'Africa/Cairo', 'Islamic Studies');

insert into public.programs (id, name, slug, program_type) values
  ('c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'ops-quran-reading', 'quran'),
  ('c0000000-0000-4000-8000-000000000002', 'Ops Arabic', 'ops-arabic', 'arabic');

-- Leads as submit-lead writes them (website form, campaign attribution).
insert into public.leads (id, full_name, whatsapp, country, student_age, program_id, program_name, source, utm_source, utm_campaign, form_type, lead_type, status, email) values
  ('d0000000-0000-4000-8000-000000000001', 'Yusuf Rahman', '+12025550101', 'United States', '9', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', 'facebook', 'spring', 'free_trial', 'student', 'new', 'yusuf.parent@test.local'),
  ('d0000000-0000-4000-8000-000000000002', 'Maryam Guest', '+447700900002', 'United Kingdom', '30', 'c0000000-0000-4000-8000-000000000002', 'Ops Arabic', 'website', null, null, 'free_trial', 'student', 'new', null),
  ('d0000000-0000-4000-8000-000000000003', 'Omar Decline', '+201000000003', 'Egypt', '12', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', 'omar.family@test.local'),
  ('d0000000-0000-4000-8000-000000000004', 'Adam Adult', '+201000000004', 'Egypt', '34', 'c0000000-0000-4000-8000-000000000002', 'Ops Arabic', 'website', null, null, 'free_trial', 'student', 'new', 'adam@test.local'),
  ('d0000000-0000-4000-8000-000000000005', 'Sara Sibling', '+201000000005', 'Canada', '8', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', 'family@test.local'),
  ('d0000000-0000-4000-8000-000000000006', 'Zaid Sibling', '+201000000005', 'Canada', '11', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', 'family@test.local'),
  ('d0000000-0000-4000-8000-000000000011', 'Payroll Trial 1', '+201000000011', 'Egypt', '10', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', null),
  ('d0000000-0000-4000-8000-000000000012', 'Payroll Trial 2', '+201000000012', 'Egypt', '10', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', null),
  ('d0000000-0000-4000-8000-000000000013', 'Payroll Trial 3', '+201000000013', 'Egypt', '10', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', null),
  ('d0000000-0000-4000-8000-000000000014', 'Payroll Trial 4', '+201000000014', 'Egypt', '10', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', null)
  ,('d0000000-0000-4000-8000-000000000021', 'Staff Test Lead', '+201000000021', 'Egypt', '30', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', 'Staff.Test@Academy.test'),
  ('d0000000-0000-4000-8000-000000000022', 'Customer Lead', '+201000000022', 'Egypt', '30', 'c0000000-0000-4000-8000-000000000001', 'Ops Quran Reading', 'website', null, null, 'free_trial', 'student', 'new', 'customer@test.local');

-- Since the timetable release, booking needs a teaching language, a teacher
-- qualified for the program in that language and declared teaching hours.
-- These workflow tests give every teacher both programs in English and Arabic
-- and the whole day, every day, so they keep testing the workflow itself
-- (supabase/tests/timetable_availability.sql tests the scheduling rules).
update public.leads set teaching_language = 'en' where id::text like 'd0000000-%';
insert into public.teacher_program_languages (teacher_id, program_id, language_code)
select t.id, p.id, l.code
from public.teachers t cross join public.programs p cross join (values ('en'), ('ar')) l(code)
where t.id::text like 'b0000000-%' and p.id::text like 'c0000000-%';
insert into public.teacher_weekly_availability (teacher_id, weekday, start_time, end_time)
select t.id, d, time '00:00', time '24:00'
from public.teachers t cross join generate_series(0, 6) d
where t.id::text like 'b0000000-%';

-- Useful dates (academy months in Cairo time).
select set_config('t.month1', to_char(date_trunc('month', now() at time zone 'Africa/Cairo') - interval '1 month', 'YYYY-MM-DD'), true);
select set_config('t.month2', to_char(date_trunc('month', now() at time zone 'Africa/Cairo') - interval '2 months', 'YYYY-MM-DD'), true);
select set_config('t.tomorrow_ny', to_char((now() at time zone 'America/New_York')::date + 1, 'YYYY-MM-DD'), true);
select set_config('t.soon_date', to_char((now() + interval '5 minutes') at time zone 'Europe/London', 'YYYY-MM-DD'), true);
select set_config('t.soon_time', to_char((now() + interval '5 minutes') at time zone 'Europe/London', 'HH24:MI:SS'), true);
select set_config('t.past_date', to_char((now() - interval '2 hours') at time zone 'Africa/Cairo', 'YYYY-MM-DD'), true);
select set_config('t.past_time', to_char((now() - interval '2 hours') at time zone 'Africa/Cairo', 'HH24:MI:SS'), true);

-- ===========================================================================
-- 1. Lead -> trial booking: one atomic, idempotent occurrence
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');

select tests.expect_value('admissions sees active trial teachers with specialization',
  $$select string_agg(full_name || ':' || coalesce(specialization, ''), ',' order by full_name) from public.list_trial_teacher_options()
    where id::text like 'b0000000-%'$$,
  'Teacher Amal:Quran,Teacher Bilal:Quran, Arabic,Teacher Caro:Arabic,Teacher Dina:Islamic Studies');

select tests.expect_ok('admissions books a 30-minute trial in the learner''s time zone',
  $$select set_config('t.booking1', public.book_trial_session(
      'd0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000001',
      current_setting('t.tomorrow_ny')::date, '10:00', 'America/New_York', 30, 'https://us02web.zoom.us/j/81234567890?pwd=abc',
      'Parent wants a gentle start; learner knows Qaidah.', 'booking-key-0001')::text, true)$$);
select set_config('t.class1', (current_setting('t.booking1')::jsonb ->> 'class_id'), true);
select set_config('t.trial1', (current_setting('t.booking1')::jsonb ->> 'trial_id'), true);

select tests.expect_value('the booking created one trial and one linked calendar occurrence',
  $$select (select count(*) from public.free_trials where lead_id = 'd0000000-0000-4000-8000-000000000001') || '|' ||
           (select count(*) from public.classes where lead_id = 'd0000000-0000-4000-8000-000000000001') || '|' ||
           (select (class_id = current_setting('t.class1')::uuid)::text from public.free_trials where id = current_setting('t.trial1')::uuid)$$,
  '1|1|true');

select tests.expect_value('the occurrence stores teacher, program, local time, zone, duration, link and status',
  $$select session_type || '|' || teacher_id || '|' || program_id || '|' || to_char(start_time, 'HH24:MI') || '|' || timezone || '|' ||
      duration_minutes || '|' || status || '|' || (starts_at = (current_setting('t.tomorrow_ny') || ' 10:00')::timestamp at time zone 'America/New_York')
    from public.classes where id = current_setting('t.class1')::uuid$$,
  'trial|b0000000-0000-4000-8000-000000000012|c0000000-0000-4000-8000-000000000001|10:00|America/New_York|30|scheduled|true');

select tests.expect_value('a double click with the same booking key returns the same booking',
  $$select (public.book_trial_session('d0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000012', null,
      current_setting('t.tomorrow_ny')::date, '10:00', 'America/New_York', 30, null, null, 'booking-key-0001') ->> 'class_id') = current_setting('t.class1')$$,
  'true');

select tests.expect_denied('a refresh (new key) for the same lead is a clear conflict, not a second session',
  'TRIAL_ALREADY_BOOKED',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', null,
      current_setting('t.tomorrow_ny')::date, '12:00', 'America/New_York', 30, null, null, 'booking-key-0002')$$, array['P0001']);

select tests.expect_denied('an overlapping booking for the same teacher is refused',
  'TEACHER_CONFLICT',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000012', null,
      current_setting('t.tomorrow_ny')::date, '10:15', 'America/New_York', 30, null, null, 'booking-key-0003')$$, array['P0001']);

select tests.expect_denied('host start links are refused as meeting links', 'INVALID_LINK',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000013', null,
      current_setting('t.tomorrow_ny')::date, '15:00', 'America/New_York', 30, 'https://zoom.us/s/81234567890?zak=x', null, 'booking-key-0004')$$, array['22023']);

select tests.expect_value('only the one booking exists after all attempts',
  $$select count(*)::text from public.classes where session_type = 'trial' and lead_id in ('d0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000003')$$,
  '1');

select tests.expect_value('the lead moved to trial_scheduled with the trial teacher and an activity entry',
  $$select l.status || '|' || l.assigned_teacher_id || '|' ||
      (select count(*) from public.lead_activity_logs a where a.lead_id = l.id and a.action_type = 'trial_scheduled')
    from public.leads l where l.id = 'd0000000-0000-4000-8000-000000000001'$$,
  'trial_scheduled|b0000000-0000-4000-8000-000000000012|1');

select tests.expect_value('the invitation is queued once and reminders are queued for the current version',
  $$select (select count(*) from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.trial_invitation' and status = 'pending')
      || '|' || ((select count(*) from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_reminder' and session_version = 1)
        -- learner and teacher, for each reminder offset still ahead (depends on the time of day the suite runs)
        = 2 * (select count(*) from public.classes c, unnest(array[1440, 60]) o where c.id = current_setting('t.class1')::uuid and c.starts_at - make_interval(mins => o) > now()))::text$$,
  '1|true');

select tests.expect_value('the lead record shows the trial stage and invitation status',
  $$select (public.get_lead_operations('d0000000-0000-4000-8000-000000000001') -> 'trials' -> 0 ->> 'stage') || '|' ||
           (public.get_lead_operations('d0000000-0000-4000-8000-000000000001') -> 'trials' -> 0 ->> 'invitation_status')$$,
  'scheduled|pending');

reset role; select tests.logout();

-- ===========================================================================
-- 2. Guest invitation before any student account; preview, then Join twice
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('admissions books a trial starting in five minutes for a lead without email',
  $$select set_config('t.booking2', public.book_trial_session(
      'd0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000002',
      current_setting('t.soon_date')::date, current_setting('t.soon_time')::time, 'Europe/London', 30, 'https://meet.google.com/abc-defg-hij',
      null, 'booking-key-0005')::text, true)$$);
select set_config('t.class2', (current_setting('t.booking2')::jsonb ->> 'class_id'), true);
select tests.expect_value('a lead without email shows no_email and gets no invitation email',
  $$select (public.get_lead_operations('d0000000-0000-4000-8000-000000000002') -> 'trials' -> 0 ->> 'invitation_status') || '|' ||
      (select count(*) from public.notification_events where related_entity_id = current_setting('t.class2')::uuid and event_type = 'academy.trial_invitation')$$,
  'no_email|0');
select tests.expect_denied('queueing an invitation without email explains how to deliver the link', 'NO_EMAIL',
  $$select public.queue_session_invitation(current_setting('t.class2')::uuid)$$, array['P0001']);
select tests.expect_ok('authorized staff can copy the guest link for manual delivery',
  $$select set_config('t.token2', public.get_session_guest_link(current_setting('t.class2')::uuid), true)$$);
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_value('the guest landing page shows only what the guest needs (no link, no contact details)',
  $$select (s ->> 'state') || '|' || (s ->> 'learner_first_name') || '|' || (s ->> 'program') || '|' || (s ->> 'teacher_name') || '|' ||
      (s ->> 'timezone') || '|' || (s ->> 'duration_minutes') || '|' || (s ? 'meeting_link')::text || '|' || (s::text like '%+447700900002%')::text
    from public.get_guest_session(current_setting('t.token2')) s$$,
  'open|Maryam|Ops Arabic|Teacher Caro|Europe/London|30|false|false');
select tests.expect_value('a wrong token reveals nothing', $$select public.get_guest_session(repeat('0', 64)) ->> 'state'$$, 'not_found');
select tests.expect_denied('anonymous callers cannot read guest links directly', 'permission denied',
  $$select token from public.session_guest_links$$);
select tests.expect_denied('anonymous callers cannot read the operations policy', 'permission denied',
  $$select public.academy_policy(array['teacher_pay'])$$);
select tests.expect_value('the guest page still shows its join window',
  $$select (s ? 'join_opens_at')::text || '|' || (s ? 'join_closes_at')::text from public.get_guest_session(current_setting('t.token2')) s$$, 'true|true');
reset role; select tests.logout();

select tests.expect_value('opening or previewing the link recorded nothing',
  $$select count(*)::text from public.session_join_events where class_id = current_setting('t.class2')::uuid$$, '0');

select tests.login_as('anon');
select tests.expect_value('Join returns the meeting link', $$select public.guest_join_session(current_setting('t.token2'))$$, 'https://meet.google.com/abc-defg-hij');
select tests.expect_value('a second Join click returns the same link', $$select public.guest_join_session(current_setting('t.token2'))$$, 'https://meet.google.com/abc-defg-hij');
reset role; select tests.logout();

select tests.expect_value('two clicks: one join event, no attendance, no completion, no earnings',
  $$select (select count(*) from public.session_join_events where class_id = current_setting('t.class2')::uuid and participant_key = 'lead:d0000000-0000-4000-8000-000000000002')
      || '|' || (select count(*) from public.attendance where class_id = current_setting('t.class2')::uuid)
      || '|' || (select status from public.classes where id = current_setting('t.class2')::uuid)
      || '|' || (select count(*) from public.teacher_earning_entries where class_id = current_setting('t.class2')::uuid)$$,
  '1|0|scheduled|0');

-- Manual delivery for the no-email lead: recorded per session version, separate from email.
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_value('before sharing: email "no_email" and WhatsApp "not_shared", shown separately',
  $$select (t ->> 'invitation_status') || '|' || (t ->> 'manual_status')
    from jsonb_array_elements(public.get_lead_operations('d0000000-0000-4000-8000-000000000002') -> 'trials') t$$,
  'no_email|not_shared');
select tests.expect_value('marking the invitation sent via WhatsApp records it once',
  $$select (public.mark_session_shared_manually(current_setting('t.class2')::uuid, 'Sent to the learner on WhatsApp') ->> 'created')$$, 'true');
select tests.expect_value('a retry returns the same record',
  $$select (public.mark_session_shared_manually(current_setting('t.class2')::uuid, null) ->> 'created') || '|' ||
      (select count(*) from public.session_manual_deliveries where class_id = current_setting('t.class2')::uuid)$$, 'false|1');
select tests.expect_value('WhatsApp shows shared for the current time; email stays "no_email"',
  $$select (t ->> 'invitation_status') || '|' || (t ->> 'manual_status') || '|' || (t -> 'manual_last_shared' ->> 'recorded_by')
    from jsonb_array_elements(public.get_lead_operations('d0000000-0000-4000-8000-000000000002') -> 'trials') t$$,
  'no_email|shared_current|Ops Admissions');
select tests.expect_value('the version, time and staff member are stored',
  $$select (d.class_version = c.version)::text || '|' || (d.shared_starts_at = c.starts_at)::text || '|' || d.shared_timezone || '|' || (d.recorded_by = 'a0000000-0000-4000-8000-000000000002')::text
    from public.session_manual_deliveries d join public.classes c on c.id = d.class_id where d.class_id = current_setting('t.class2')::uuid$$,
  'true|true|Europe/London|true');
select tests.expect_ok('the trial is moved ten minutes later',
  $$select public.reschedule_session(current_setting('t.class2')::uuid,
      ((current_setting('t.soon_date') || ' ' || current_setting('t.soon_time'))::timestamp + interval '10 minutes')::date,
      ((current_setting('t.soon_date') || ' ' || current_setting('t.soon_time'))::timestamp + interval '10 minutes')::time,
      'Europe/London', 30, null, 'Learner asked for later', null)$$);
select tests.expect_value('after the reschedule the updated time still has to be shared; the earlier record is kept',
  $$select (public.get_session_detail(current_setting('t.class2')::uuid) ->> 'manual_status') || '|' ||
      jsonb_array_length(public.get_session_detail(current_setting('t.class2')::uuid) -> 'manual_deliveries') || '|' ||
      (select count(*) from jsonb_array_elements(public.academy_ops_overview() -> 'whatsapp_updates_needed') x where x ->> 'class_id' = current_setting('t.class2'))$$,
  'needs_update|1|1');
select tests.expect_value('sharing the new time records the new version',
  $$select public.mark_session_shared_manually(current_setting('t.class2')::uuid, 'New time sent') ->> 'manual_status'$$, 'shared_current');
select tests.expect_value('both versions stay in the history',
  $$select (select count(*) from public.session_manual_deliveries where class_id = current_setting('t.class2')::uuid) || '|' ||
      (select count(*) from public.class_occurrence_events where class_id = current_setting('t.class2')::uuid and event_type = 'shared_via_whatsapp')$$,
  '2|2');
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_denied('teachers cannot record manual delivery', 'Only admissions',
  $$select public.mark_session_shared_manually(current_setting('t.class2')::uuid, null)$$);
select tests.expect_denied('manual delivery records cannot be edited', 'permission denied',
  $$update public.session_manual_deliveries set note = 'x'$$);
reset role; select tests.logout();

-- ===========================================================================
-- 3. Reschedule across time zones: same occurrence, only new reminders valid
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('a reschedule needs a reason', 'reason is required',
  $$select public.reschedule_session(current_setting('t.class1')::uuid, current_setting('t.tomorrow_ny')::date + 1, '16:00', 'Asia/Riyadh', 30, null, '', 1)$$, array['22023']);
select tests.expect_value('rescheduling into the teacher''s zone moves the same occurrence and bumps its version',
  $$select (public.reschedule_session(current_setting('t.class1')::uuid, current_setting('t.tomorrow_ny')::date + 1, '16:00', 'Asia/Riyadh', 30, null,
      'Family asked for a later slot', 1) ->> 'version')$$, '2');
select tests.expect_value('a retry of the same reschedule is a no-op',
  $$select (public.reschedule_session(current_setting('t.class1')::uuid, current_setting('t.tomorrow_ny')::date + 1, '16:00', 'Asia/Riyadh', 30, null,
      'Family asked for a later slot', 1) ->> 'changed')$$, 'false');
select tests.expect_denied('a stale screen cannot overwrite a newer change', 'STALE_SESSION',
  $$select public.reschedule_session(current_setting('t.class1')::uuid, current_setting('t.tomorrow_ny')::date + 2, '09:00', 'Asia/Riyadh', 30, null, 'old screen', 1)$$, array['P0001']);
reset role; select tests.logout();

select tests.expect_value('still one occurrence for the lead; trial row follows; previous time and actor kept in history',
  $$select (select count(*) from public.classes where lead_id = 'd0000000-0000-4000-8000-000000000001') || '|' ||
      (select status || '|' || timezone || '|' || to_char(trial_time, 'HH24:MI') from public.free_trials where id = current_setting('t.trial1')::uuid) || '|' ||
      (select (old_values ->> 'timezone') || '>' || (new_values ->> 'timezone') || '|' || (actor_id = 'a0000000-0000-4000-8000-000000000002')
         from public.class_occurrence_events where class_id = current_setting('t.class1')::uuid and event_type = 'rescheduled')$$,
  '1|rescheduled|America/New_York|08:00|America/New_York>Asia/Riyadh|true');
select tests.expect_value('old-version reminders are cancelled; only current-version reminders can send',
  $$select (select count(*) from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_reminder' and session_version = 1 and status <> 'cancelled')
    || '|' || (select count(*) > 0 and bool_and(session_version = 2) from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_reminder' and status = 'pending')
    || '|' || (select count(*) from public.notification_events e where e.related_entity_id = current_setting('t.class1')::uuid and e.status = 'pending'
                and public.academy_notification_invalid_reason(e) is not null)$$,
  '0|true|0');
select tests.expect_value('learner and teacher get one change notice each',
  $$select count(*)::text from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_rescheduled' and status = 'pending'$$, '2');

select tests.login('a0000000-0000-4000-8000-000000000012');
select tests.expect_value('the teacher dashboard lists the same occurrence at the new instant',
  $$select count(*) || '|' || bool_and(starts_at = ((current_setting('t.tomorrow_ny')::date + 1) || ' 16:00')::timestamp at time zone 'Asia/Riyadh')
    from public.list_my_academy_sessions(now() - interval '1 day', now() + interval '10 days') where class_id = current_setting('t.class1')::uuid$$,
  '1|true');
select tests.expect_value('the teacher sees the preparation notes for the trial',
  $$select preparation_notes from public.list_my_academy_sessions(now() - interval '1 day', now() + interval '10 days') where class_id = current_setting('t.class1')::uuid$$,
  'Parent wants a gentle start; learner knows Qaidah.');
reset role; select tests.logout();

select tests.expect_value('a daylight-saving date resolves the local wall time correctly',
  $$select ((date '2027-03-15' + time '10:00') at time zone 'America/New_York')::text$$, '2027-03-15 14:00:00+00');

-- Worker: claim, authorize, send once; a failure is retried by staff on the same event.
select tests.login_as('service_role');
select tests.expect_value('the worker claims the due invitation with current details, in the learner''s zone',
  $$select string_agg(event_type || '|' || (context -> 'session' ->> 'timezone') || '>' || (context -> 'recipient' ->> 'timezone') || '|' || (context -> 'recipient' ->> 'email'), ',')
    from public.claim_academy_notifications('worker-1', 20, 300) where event_type = 'academy.trial_invitation'$$,
  'academy.trial_invitation|Asia/Riyadh>America/New_York|yusuf.parent@test.local');
select tests.expect_value('authorization right before sending allows it',
  $$select public.authorize_academy_notification_send((select id from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.trial_invitation'), 'worker-1')$$,
  'send');
select tests.expect_value('completing records the send',
  $$select public.complete_academy_notification((select id from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.trial_invitation'), 'worker-1', 'email', 'msg-1')::text$$,
  'true');
select tests.expect_value('a second worker run does not send it again',
  $$select count(*)::text from public.claim_academy_notifications('worker-2', 20, 300) where event_type = 'academy.trial_invitation'$$, '0');
select tests.expect_value('a permanent provider failure marks the change notice failed',
  $$select public.fail_academy_notification(e.id, 'worker-1', 'Recipient rejected', true)
    from public.notification_events e where e.related_entity_id = current_setting('t.class1')::uuid and e.event_type = 'academy.session_rescheduled' and e.recipient_role = 'learner'$$,
  'failed');
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_value('failed emails are listed for admissions',
  $$select (public.academy_ops_overview() -> 'failed_invitations' -> 0 ->> 'last_error')$$, 'Recipient rejected');
select tests.expect_value('staff retry puts the same event back in the queue',
  $$select public.retry_academy_notification(e.id) from public.notification_events e
    where e.related_entity_id = current_setting('t.class1')::uuid and e.event_type = 'academy.session_rescheduled' and e.recipient_role = 'learner'$$,
  'pending');
reset role; select tests.logout();
select tests.expect_value('the retry did not create a duplicate notice',
  $$select count(*)::text from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_rescheduled' and recipient_role = 'learner'$$, '1');

-- Staff-only test mode: with an allowlist the worker claims only emails to the
-- listed staff mailbox; customer emails stay pending and untouched.
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('two upcoming trials are booked: one for a staff test mailbox, one for a customer',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000021', 'b0000000-0000-4000-8000-000000000014', null, current_date + 3, '10:00', 'Africa/Cairo', 30, null, null, 'allow-key-1'),
           public.book_trial_session('d0000000-0000-4000-8000-000000000022', 'b0000000-0000-4000-8000-000000000014', null, current_date + 3, '11:00', 'Africa/Cairo', 30, null, null, 'allow-key-2')$$);
reset role; select tests.logout();
select tests.login_as('service_role');
select tests.expect_value('allowlist mode claims only the staff test invitation',
  $$select string_agg(context -> 'recipient' ->> 'email', ',') from public.claim_academy_notifications('worker-allow', 20, 300, array['staff.test@academy.test'])$$,
  'Staff.Test@Academy.test');
reset role; select tests.logout();
select tests.expect_value('the customer invitation is still pending with no attempt used',
  $$select e.status || '|' || e.attempt_count from public.notification_events e join public.classes c on c.id = e.related_entity_id
    where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and e.event_type = 'academy.trial_invitation'$$,
  'pending|0');
update public.notification_events set scheduled_for = now() - interval '2 hours'
where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_reminder' and status = 'pending'
  and id = (select id from public.notification_events where related_entity_id = current_setting('t.class1')::uuid and event_type = 'academy.session_reminder' and status = 'pending' limit 1);
select tests.expect_value('a reminder that missed its time (delivery paused) is dropped, not sent late',
  $$select public.academy_notification_invalid_reason(e) from public.notification_events e
    where e.related_entity_id = current_setting('t.class1')::uuid and e.event_type = 'academy.session_reminder' and e.scheduled_for < now() - interval '1 hour'$$,
  'Reminder is no longer timely (it was due more than 30 minutes ago).');

-- Backlog review before customer delivery: age, version, WhatsApp state, and
-- dismissal of one stale invitation without touching reminders.
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot open the email backlog', 'Only administrators',
  $$select * from public.list_academy_email_backlog(100)$$);
select tests.expect_ok('the customer trial was also sent via WhatsApp',
  $$select public.mark_session_shared_manually(c.id, null) from public.classes c where c.lead_id = 'd0000000-0000-4000-8000-000000000022'$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_value('the backlog shows session time, message age, versions and WhatsApp state',
  $$select b.category || '|' || b.status || '|' || (b.session_starts_at is not null)::text || '|' || (b.age_minutes >= 0)::text || '|' ||
      b.version_is_current::text || '|' || b.whatsapp_status || '|' || b.whatsapp_shared_current_version::text || '|' || coalesce(b.would_be_cancelled_because, 'sendable')
    from public.list_academy_email_backlog(500) b join public.classes c on c.id = b.class_id
    where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and b.category = 'invitation'$$,
  'invitation|pending|true|true|true|shared_current|true|sendable');
select tests.expect_denied('a reminder cannot be dismissed', 'Only invitations and change notices',
  $$select public.dismiss_academy_email(b.event_id, 'stale') from public.list_academy_email_backlog(500) b join public.classes c on c.id = b.class_id
    where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and b.category = 'reminder' limit 1$$, array['P0001']);
select tests.expect_denied('a dismissal needs a reason', 'reason is required',
  $$select public.dismiss_academy_email(b.event_id, '') from public.list_academy_email_backlog(500) b join public.classes c on c.id = b.class_id
    where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and b.category = 'invitation'$$, array['22023']);
reset role; select tests.logout();
select set_config('t.reminders22', (select count(*)::text from public.notification_events e join public.classes c on c.id = e.related_entity_id
  where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and e.event_type = 'academy.session_reminder' and e.status = 'pending'), true);
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_value('the stale invitation is dismissed with the reason and actor',
  $$select public.dismiss_academy_email(b.event_id, 'Already shared on WhatsApp') ->> 'changed' from public.list_academy_email_backlog(500) b
    join public.classes c on c.id = b.class_id where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and b.category = 'invitation'$$, 'true');
reset role; select tests.logout();
select tests.expect_value('the invitation is cancelled and the session reminders are untouched',
  $$select (select e.status || '|' || e.cancel_reason from public.notification_events e join public.classes c on c.id = e.related_entity_id
      where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and e.event_type = 'academy.trial_invitation') || '|' ||
    ((select count(*) from public.notification_events e join public.classes c on c.id = e.related_entity_id
      where c.lead_id = 'd0000000-0000-4000-8000-000000000022' and e.event_type = 'academy.session_reminder' and e.status = 'pending')::text = current_setting('t.reminders22'))::text$$,
  'cancelled|Dismissed by Ops Admin: Already shared on WhatsApp|true');

-- ===========================================================================
-- 4. Teacher recommends enrollment; family declines because of timing
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('admissions books a trial that already took place two hours ago',
  $$select set_config('t.booking3', public.book_trial_session(
      'd0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000001',
      current_setting('t.past_date')::date, current_setting('t.past_time')::time, 'Africa/Cairo', 30, 'https://zoom.us/j/99887766',
      'Prep: check makharij.', 'booking-key-0006')::text, true)$$);
select set_config('t.class3', (current_setting('t.booking3')::jsonb ->> 'class_id'), true);
select set_config('t.trial3', (current_setting('t.booking3')::jsonb ->> 'trial_id'), true);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000012');
select tests.expect_denied('teachers cannot edit trial rows directly', 'through the trial report',
  $$update public.free_trials set teacher_feedback = 'x' where id = current_setting('t.trial3')::uuid$$);
select tests.expect_ok('the trial teacher submits the assessment with a positive recommendation',
  $$select public.submit_trial_feedback(current_setting('t.trial3')::uuid, jsonb_build_object(
      'held', 'held', 'recitation_level', 'Fluent with pauses', 'tajweed_level', 'Beginner', 'arabic_level', 'Letters known',
      'engagement', 'High', 'recommended_level', 'Level 2', 'recommendation', 'enroll', 'session_notes', 'Very motivated.'))$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('a decline needs a reason', 'reason for declining',
  $$select public.record_trial_decision(current_setting('t.trial3')::uuid, 'declined')$$, array['22023']);
select tests.expect_ok('admissions records that the family declined because of the schedule',
  $$select public.record_trial_decision(current_setting('t.trial3')::uuid, 'declined', 'schedule', 'Only weekends work for them.')$$);
reset role; select tests.logout();

select tests.expect_value('recommendation, decision, preparation notes and outcome are all kept',
  $$select recommendation || '|' || family_decision || '|' || decline_reason || '|' || status || '|' || preparation_notes || '|' || session_notes
    from public.free_trials where id = current_setting('t.trial3')::uuid$$,
  'enroll|declined|schedule|not_converted|Prep: check makharij.|Very motivated.');
select tests.expect_value('the lead is lost with the reason, and the history has both events',
  $$select l.status || '|' || l.lost_reason || '|' ||
      (select count(*) from public.lead_activity_logs a where a.lead_id = l.id and a.action_type in ('trial_feedback_submitted', 'trial_decision'))
    from public.leads l where l.id = 'd0000000-0000-4000-8000-000000000003'$$,
  'lost|schedule: Only weekends work for them.|2');

select tests.login('a0000000-0000-4000-8000-000000000012');
select tests.expect_value('the teacher''s trial metrics count the held, declined trial (no enrollment)',
  $$select (m ->> 'trials_held') || '|' || (m ->> 'trials_declined') || '|' || (m ->> 'trials_enrolled') || '|' || coalesce(m ->> 'conversion_rate', 'n/a')
    from public.teacher_operational_metrics('b0000000-0000-4000-8000-000000000012', (now() - interval '2 hours')::date) m$$,
  '1|1|0|0.0');
select tests.expect_denied('a teacher cannot read another teacher''s metrics', 'Not allowed',
  $$select public.teacher_operational_metrics('b0000000-0000-4000-8000-000000000013', current_date)$$);
reset role; select tests.logout();

-- ===========================================================================
-- 5. Enrollment: adult without guardian, siblings sharing a guardian email,
--    retries through the other entry point
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('a child cannot be enrolled without a guardian', 'guardian name',
  $$select public.enroll_learner('d0000000-0000-4000-8000-000000000005', null, '{"student_name": "Sara", "learner_type": "child", "program_id": "c0000000-0000-4000-8000-000000000001"}'::jsonb)$$, array['22023']);
select tests.expect_ok('an adult enrolls with their own details',
  $$select set_config('t.adult', public.enroll_learner('d0000000-0000-4000-8000-000000000004', null, jsonb_build_object(
      'student_name', 'Adam Adult', 'learner_type', 'adult', 'student_email', 'Adam@Test.local', 'student_phone', '+201000000004',
      'program_id', 'c0000000-0000-4000-8000-000000000002', 'level', 'A1', 'start_date', current_date, 'timezone', 'Africa/Cairo',
      'teacher_id', 'b0000000-0000-4000-8000-000000000013'))::text, true)$$);
select tests.expect_value('the adult has no guardian and keeps their own email',
  $$select learner_type || '|' || coalesce(guardian_id::text, 'none') || '|' || email from public.students where id = (current_setting('t.adult')::jsonb ->> 'student_id')::uuid$$,
  'adult|none|adam@test.local');
select tests.expect_value('retrying the enrollment returns the same student',
  $$select (public.enroll_learner('d0000000-0000-4000-8000-000000000004', null, '{"student_name": "Adam again", "learner_type": "adult", "student_email": "adam@test.local"}'::jsonb) ->> 'student_id')
    = (current_setting('t.adult')::jsonb ->> 'student_id')$$, 'true');

select tests.expect_ok('the first sibling enrolls with the guardian (email kept on the saved record)',
  $$select set_config('t.sib1', public.enroll_learner('d0000000-0000-4000-8000-000000000005', null, jsonb_build_object(
      'student_name', 'Sara Sibling', 'learner_type', 'child', 'program_id', 'c0000000-0000-4000-8000-000000000001', 'level', 'Qaidah',
      'guardian', jsonb_build_object('full_name', 'Huda Parent', 'email', 'Family@Test.local', 'phone', '+15550000005', 'relationship', 'Mother'),
      'teacher_id', 'b0000000-0000-4000-8000-000000000013', 'start_date', current_date + 1, 'timezone', 'America/Toronto',
      'meeting_link', 'https://zoom.us/j/55501', 'schedule', jsonb_build_array(jsonb_build_object('dayOfWeek', 'Monday', 'startTime', '17:00', 'durationMinutes', 30)),
      'package', jsonb_build_object('name', '8 sessions', 'sessions', 8, 'amount', 60, 'currency', 'USD', 'payment_status', 'pending', 'next_due_date', current_date + 7)))::text, true)$$);
select tests.expect_ok('the second sibling enrolls with the same guardian email and a different teacher',
  $$select set_config('t.sib2', public.enroll_learner('d0000000-0000-4000-8000-000000000006', null, jsonb_build_object(
      'student_name', 'Zaid Sibling', 'learner_type', 'child', 'program_id', 'c0000000-0000-4000-8000-000000000001', 'level', 'Level 1',
      'guardian', jsonb_build_object('full_name', 'Huda Parent', 'email', 'family@test.local'),
      'teacher_id', 'b0000000-0000-4000-8000-000000000014', 'start_date', current_date + 1, 'timezone', 'America/Toronto',
      'meeting_link', 'https://zoom.us/j/55502', 'schedule', jsonb_build_array(jsonb_build_object('dayOfWeek', 'Tuesday', 'startTime', '17:00', 'durationMinutes', 45)),
      'package', jsonb_build_object('name', '12 sessions', 'sessions', 12, 'amount', 90, 'currency', 'USD', 'payment_status', 'paid', 'payment_date', current_date)))::text, true)$$);
reset role; select tests.logout();

select tests.expect_value('siblings share one guardian (email persisted) but have separate students, teachers and packages',
  $$select (select count(*) from public.guardians where lower(email) = 'family@test.local') || '|' ||
      (select string_agg(s.student_name || ':' || s.assigned_teacher_id || ':' || g.email || ':' || p.sessions_included, ',' order by s.student_name)
         from public.students s join public.guardians g on g.id = s.guardian_id join public.payments p on p.student_id = s.id
         where s.lead_id in ('d0000000-0000-4000-8000-000000000005', 'd0000000-0000-4000-8000-000000000006'))$$,
  '1|Sara Sibling:b0000000-0000-4000-8000-000000000013:family@test.local:8,Zaid Sibling:b0000000-0000-4000-8000-000000000014:family@test.local:12');
select tests.expect_value('each sibling has real schedule rows and materialized classes (not notes)',
  $$select (select count(*) from public.class_schedules where student_id = (current_setting('t.sib1')::jsonb ->> 'student_id')::uuid and status = 'active') || '|' ||
      ((select count(*) from public.classes where student_id = (current_setting('t.sib1')::jsonb ->> 'student_id')::uuid) > 0)::text || '|' ||
      (select string_agg(distinct duration_minutes::text, ',') from public.classes where student_id = (current_setting('t.sib2')::jsonb ->> 'student_id')::uuid)$$,
  '1|true|45');

select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_ok('the trial for the adult lead is converted through the Free Trials entry point',
  $$select public.convert_trial_to_student(ft.id) from public.free_trials ft where ft.id = current_setting('t.trial3')::uuid$$);
reset role; select tests.logout();
select tests.expect_value('converting through the other entry point did not create a duplicate',
  $$select (select count(*) from public.students where lead_id = 'd0000000-0000-4000-8000-000000000004') || '|' ||
      (select count(*) from public.students where lead_id = 'd0000000-0000-4000-8000-000000000003')$$, '1|1');

-- ===========================================================================
-- 6. Permanent teacher different from the trial teacher; access status
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('the guest lead''s trial took place (recorded by admissions after the start)',
  $$select public.record_session_outcome(current_setting('t.class2')::uuid, 'completed', null, null, null, null, null)
    where (select starts_at from public.classes where id = current_setting('t.class2')::uuid) <= now()
    union all select null where (select starts_at from public.classes where id = current_setting('t.class2')::uuid) > now()$$);
reset role; select tests.logout();
-- The guest trial starts in five minutes, so mark it held as of now for this scenario.
update public.classes set class_date = current_setting('t.past_date')::date, start_time = current_setting('t.past_time')::time, timezone = 'Africa/Cairo'
where id = current_setting('t.class2')::uuid;
select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_ok('the trial teacher reports the guest trial as held',
  $$select public.submit_trial_feedback(id, '{"held": "held", "recommendation": "enroll", "recommended_level": "A2"}'::jsonb)
    from public.free_trials where class_id = current_setting('t.class2')::uuid$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('admissions enrolls the learner with a different permanent teacher',
  $$select set_config('t.enrolled2', public.enroll_learner('d0000000-0000-4000-8000-000000000002', (select id from public.free_trials where class_id = current_setting('t.class2')::uuid),
      jsonb_build_object('student_name', 'Maryam Guest', 'learner_type', 'adult', 'student_email', 'maryam@test.local', 'program_id', 'c0000000-0000-4000-8000-000000000002',
        'level', 'A2', 'teacher_id', 'b0000000-0000-4000-8000-000000000011', 'start_date', current_date + 2, 'timezone', 'Europe/London',
        'meeting_link', 'https://zoom.us/j/66601', 'schedule', jsonb_build_array(jsonb_build_object('dayOfWeek', 'Wednesday', 'startTime', '08:00', 'durationMinutes', 30)),
        'package', jsonb_build_object('name', '8 sessions', 'sessions', 8, 'amount', 2400, 'currency', 'EGP', 'payment_status', 'paid', 'payment_date', current_date, 'next_due_date', current_date + 30)))::text, true)$$);
reset role; select tests.logout();
select tests.expect_value('trial keeps its teacher; student, schedule and classes use the permanent teacher',
  $$select ft.teacher_id || '|' || ft.status || '|' || s.assigned_teacher_id || '|' ||
      (select bool_and(c.teacher_id = 'b0000000-0000-4000-8000-000000000011') from public.classes c where c.student_id = s.id)::text || '|' ||
      (select count(*) from public.payments p where p.student_id = s.id and p.sessions_remaining = 8 and p.currency = 'EGP')
    from public.free_trials ft join public.students s on s.id = ft.student_id
    where ft.class_id = current_setting('t.class2')::uuid$$,
  'b0000000-0000-4000-8000-000000000013|converted|b0000000-0000-4000-8000-000000000011|true|1');
select tests.expect_value('dashboard access status is visible before an account exists',
  $$select public.academy_student_account_status((current_setting('t.enrolled2')::jsonb ->> 'student_id')::uuid)$$, 'no_account');

-- Guardian account for the siblings exists; linking is idempotent and shared.
insert into public.profiles (id, full_name, email, role, status) values
  ('a0000000-0000-4000-8000-000000000021', 'Huda Parent', 'family@test.local', 'student', 'active');
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_value('linking the first sibling uses the existing guardian account',
  $$select public.link_student_account((current_setting('t.sib1')::jsonb ->> 'student_id')::uuid) ->> 'status'$$, 'linked');
select tests.expect_value('a retry does not create another account or link',
  $$select public.link_student_account((current_setting('t.sib1')::jsonb ->> 'student_id')::uuid) ->> 'status'$$, 'linked');
select tests.expect_value('the second sibling links to the same guardian account',
  $$select public.link_student_account((current_setting('t.sib2')::jsonb ->> 'student_id')::uuid) ->> 'profile_id'$$, 'a0000000-0000-4000-8000-000000000021');
select tests.expect_value('an adult without an account is offered account creation for their own email',
  $$select public.link_student_account((current_setting('t.adult')::jsonb ->> 'student_id')::uuid) ->> 'status'$$, 'needs_account');
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000021');
select tests.expect_value('the guardian sees both children, each with their own teacher and balance',
  $$select string_agg((x ->> 'student_name') || ':' || (x ->> 'teacher_name') || ':' || coalesce(x ->> 'remaining_sessions', '0'), ',' order by x ->> 'student_name')
    from jsonb_array_elements(public.get_my_learners_overview()) x$$,
  'Sara Sibling:Teacher Caro:0,Zaid Sibling:Teacher Dina:12');
reset role; select tests.logout();

-- ===========================================================================
-- 7. Regular class: one attendance, one deduction, one earnings entry; correction
-- ===========================================================================
insert into public.students (id, student_name, program_id, assigned_teacher_id, status, learner_type, timezone) values
  ('e0000000-0000-4000-8000-000000000007', 'Package Learner', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'active', 'adult', 'Africa/Cairo');
insert into public.payments (id, student_id, amount, currency, status, sessions_included, sessions_remaining, payment_date) values
  ('f0000000-0000-4000-8000-000000000007', 'e0000000-0000-4000-8000-000000000007', 100, 'USD', 'paid', 8, 8, current_date - 10);
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status) values
  ('a7000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_setting('t.past_date')::date, current_setting('t.past_time')::time, 30, 'Africa/Cairo', 'https://zoom.us/j/77701', 'scheduled');
insert into public.teacher_pay_rates (teacher_id, hourly_rate, currency, effective_from) values
  ('b0000000-0000-4000-8000-000000000013', 90, 'EGP', date '2020-01-01');

select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_denied('teachers cannot change minutes or status directly', 'through the session actions',
  $$update public.classes set duration_minutes = 120 where id = 'a7000000-0000-4000-8000-000000000001'$$);
select tests.expect_ok('the teacher completes the class',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'completed', 30, 'present', null, null, null)$$);
select tests.expect_ok('a repeated completion click changes nothing',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'completed', 30, 'present', null, null, null)$$);
select tests.expect_denied('the teacher cannot change a recorded outcome', 'already recorded',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'student_absent', null, null, null, null, null)$$, array['P0001']);
select tests.expect_ok('the teacher submits the report with internal and student-visible notes',
  $$select public.submit_class_report('a7000000-0000-4000-8000-000000000001', 'Surah Al-Mulk 1-5', 'Steady progress', 'Revise ayah 1-5',
      'Start ayah 6', 'Great focus today!', 'Parent asked about extra sessions')$$);
select tests.expect_ok('editing the report later does not touch pay or balance',
  $$select public.submit_class_report('a7000000-0000-4000-8000-000000000001', 'Surah Al-Mulk 1-6', 'Steady progress', 'Revise ayah 1-6',
      'Start ayah 7', 'Great focus today!', 'Parent asked about extra sessions')$$);
reset role; select tests.logout();

select tests.expect_value('one attendance row, one active deduction, one earnings entry',
  $$select (select count(*) from public.attendance where class_id = 'a7000000-0000-4000-8000-000000000001') || '|' ||
      (select count(*) from public.payment_session_usage where class_id = 'a7000000-0000-4000-8000-000000000001' and reversed_at is null) || '|' ||
      (select sessions_remaining from public.payments where id = 'f0000000-0000-4000-8000-000000000007') || '|' ||
      (select count(*) || ':' || max(payable_minutes) || ':' || max(amount) from public.teacher_earning_entries where class_id = 'a7000000-0000-4000-8000-000000000001')$$,
  '1|1|7|1:30:45.00');
select tests.expect_value('internal notes are not on the student-readable row',
  $$select coalesce(c.teacher_notes, 'none') || '|' || n.note || '|' || c.student_summary
    from public.classes c join public.class_internal_notes n on n.class_id = c.id where c.id = 'a7000000-0000-4000-8000-000000000001'$$,
  'none|Parent asked about extra sessions|Great focus today!');

select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_denied('a correction needs a reason', 'reason is required',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'teacher_absent', null, null, null, null, null)$$, array['22023']);
select tests.expect_ok('the academic manager corrects the outcome to teacher absent',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'teacher_absent', null, null, null, 'Teacher was not in the meeting', null)$$);
reset role; select tests.logout();
select tests.expect_value('the deduction is reversed (kept for audit) and the earning drops to zero',
  $$select (select count(*) || ':' || count(*) filter (where reversed_at is not null) from public.payment_session_usage where class_id = 'a7000000-0000-4000-8000-000000000001') || '|' ||
      (select sessions_remaining from public.payments where id = 'f0000000-0000-4000-8000-000000000007') || '|' ||
      (select outcome || ':' || payable_minutes || ':' || amount from public.teacher_earning_entries where class_id = 'a7000000-0000-4000-8000-000000000001') || '|' ||
      (select count(*) from public.class_occurrence_events where class_id = 'a7000000-0000-4000-8000-000000000001' and event_type = 'outcome_corrected' and reason = 'Teacher was not in the meeting')$$,
  '1:1|8|teacher_absent:0:0.00|1');
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('correcting back to completed re-applies the same deduction',
  $$select public.record_session_outcome('a7000000-0000-4000-8000-000000000001', 'completed', 30, 'present', null, 'Teacher joined late; class was held', null)$$);
reset role; select tests.logout();
select tests.expect_value('still one usage row and one earnings entry after the round trip',
  $$select (select count(*) || ':' || count(*) filter (where reversed_at is null) from public.payment_session_usage where class_id = 'a7000000-0000-4000-8000-000000000001') || '|' ||
      (select sessions_remaining from public.payments where id = 'f0000000-0000-4000-8000-000000000007') || '|' ||
      (select count(*) || ':' || max(amount) from public.teacher_earning_entries where class_id = 'a7000000-0000-4000-8000-000000000001')$$,
  '1:1|7|1:45.00');

-- ===========================================================================
-- 8. Payroll: 18 regular x 30 + 4 trials x 30 = 660 minutes = 11 h = EGP 1,100
-- ===========================================================================
insert into public.students (id, student_name, program_id, assigned_teacher_id, status, learner_type, timezone) values
  ('e0000000-0000-4000-8000-000000000008', 'Payroll Learner', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000011', 'active', 'adult', 'Africa/Cairo');
insert into public.classes (student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status)
select 'e0000000-0000-4000-8000-000000000008', 'b0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000001',
  current_setting('t.month1')::date + d, '09:00', 30, 'Africa/Cairo', 'https://zoom.us/j/88801', 'scheduled'
from generate_series(0, 17) d;

select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_value('four trials are booked for the payroll teacher',
  $$select count(public.book_trial_session(l.id, 'b0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000001',
      current_setting('t.month1')::date + 19 + n, '09:00', 'Africa/Cairo', 30, 'https://zoom.us/j/88802', null, 'payroll-trial-' || n))::text
    from (select id, (row_number() over (order by id))::integer as n from public.leads where full_name like 'Payroll Trial %') l$$, '4');
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000011');
select tests.expect_value('the teacher completes the 18 classes',
  $$select count(public.record_session_outcome(id, 'completed', null, null, null, null, null))::text from public.classes
    where student_id = 'e0000000-0000-4000-8000-000000000008'$$, '18');
select tests.expect_value('the teacher reports the 4 trials as held',
  $$select count(public.submit_trial_feedback(ft.id, '{"held": "held", "recommendation": "enroll"}'::jsonb))::text
    from public.free_trials ft join public.leads l on l.id = ft.lead_id where l.full_name like 'Payroll Trial %'$$, '4');
reset role; select tests.logout();

select tests.expect_value('without a rate or trial pay policy, rows are flagged rather than paid as zero',
  $$select string_agg(flag || ':' || n, ',' order by flag) from (
      select flag, count(*) n from public.teacher_earning_entries where teacher_id = 'b0000000-0000-4000-8000-000000000011' group by flag) f$$,
  'missing_rate:18,policy_required:4');

select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_denied('finance cannot change the academy pay policy through the settings RPC', 'Only administrators',
  $$select public.set_academy_setting('academy_operations_policy', '{}'::jsonb)$$, array['P0001']);
select tests.expect_ok('finance enters the hourly rate effective from the start of the month',
  $$select public.set_teacher_pay_rate('b0000000-0000-4000-8000-000000000011', 100, 'egp', current_setting('t.month1')::date, 'Agreed rate')$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_ok('the administrator configures trials to be paid at the regular rate',
  $$select public.save_academy_operations_policy(jsonb_set(
      (select value from public.academy_settings where key = 'academy_operations_policy'), '{teacher_pay,trial_held}', '"regular_rate"'))$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_value('the statement shows 540 regular + 120 trial = 660 payable minutes and EGP 1,100',
  $$select (t ->> 'currency') || '|' || (t ->> 'regular_minutes') || '|' || (t ->> 'trial_minutes') || '|' || (t ->> 'payable_minutes') || '|' || (t ->> 'total_due')
    from jsonb_array_elements(public.get_teacher_statement('b0000000-0000-4000-8000-000000000011', current_setting('t.month1')::date) -> 'totals') t$$,
  'EGP|540|120|660|1100.00');
reset role; select tests.logout();

-- A second Join click, a reschedule attempt and a report edit cannot raise it.
select tests.login('a0000000-0000-4000-8000-000000000011');
select tests.expect_denied('joining a finished class is refused (no new evidence, no pay change)', 'ENDED',
  $$select public.join_class_session((select id from public.classes where student_id = 'e0000000-0000-4000-8000-000000000008' order by class_date limit 1))$$, array['55000']);
select tests.expect_ok('a report edit on a paid class',
  $$select public.submit_class_report((select id from public.classes where student_id = 'e0000000-0000-4000-8000-000000000008' order by class_date limit 1),
      'Edited lesson', null, null, null, null, null)$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_denied('a completed class cannot be rescheduled', 'Only upcoming sessions',
  $$select public.reschedule_session((select id from public.classes where student_id = 'e0000000-0000-4000-8000-000000000008' order by class_date limit 1),
      current_date + 3, '10:00', 'Africa/Cairo', 30, null, 'move', null)$$, array['P0001']);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_value('the total is still EGP 1,100 for 11 hours',
  $$select (t ->> 'payable_minutes') || '|' || (t ->> 'total_due')
    from jsonb_array_elements(public.get_teacher_statement('b0000000-0000-4000-8000-000000000011', current_setting('t.month1')::date) -> 'totals') t$$,
  '660|1100.00');

select tests.expect_ok('finance approves the statement (acknowledging nothing is unresolved)',
  $$select public.approve_teacher_statement((select id from public.teacher_pay_statements where teacher_id = 'b0000000-0000-4000-8000-000000000011'
      and period_month = current_setting('t.month1')::date), false)$$);
select tests.expect_ok('finance records that the statement was paid',
  $$select public.mark_teacher_statement_paid((select id from public.teacher_pay_statements where teacher_id = 'b0000000-0000-4000-8000-000000000011'
      and period_month = current_setting('t.month1')::date), current_date, 'BANK-123', null)$$);
reset role; select tests.logout();

-- Correction after approval: one class becomes a student absence (configured unpaid).
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_ok('the administrator sets student absences as unpaid for teachers',
  $$select public.save_academy_operations_policy(jsonb_set(
      (select value from public.academy_settings where key = 'academy_operations_policy'), '{teacher_pay,student_absent}', '"unpaid"'))$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('the academic manager corrects one paid class to student absent',
  $$select public.record_session_outcome((select id from public.classes where student_id = 'e0000000-0000-4000-8000-000000000008' order by class_date limit 1),
      'student_absent', null, 'absent', null, 'Student never joined; teacher waited', null)$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_value('the paid statement is unchanged',
  $$select (st ->> 'status') || '|' || (t ->> 'total_due')
    from (select public.get_teacher_statement('b0000000-0000-4000-8000-000000000011', current_setting('t.month1')::date) as s) x,
      lateral (select x.s -> 'statement' as st) y, lateral jsonb_array_elements(x.s -> 'totals') t$$,
  'paid|1100.00');
select tests.expect_value('the correction appears as an explicit adjustment on the open statement',
  $$select a.kind || '|' || a.minutes || '|' || a.amount || '|' || a.currency || '|' || (st.period_month > current_setting('t.month1')::date)::text
    from public.teacher_pay_adjustments a join public.teacher_pay_statements st on st.id = a.statement_id
    where a.teacher_id = 'b0000000-0000-4000-8000-000000000011'$$,
  'correction|-30|-50.00|EGP|true');
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_ok('re-running the sync does not post the correction twice',
  $$select public.save_academy_operations_policy((select value from public.academy_settings where key = 'academy_operations_policy'))$$);
select tests.expect_value('still exactly one correction',
  $$select count(*)::text from public.teacher_pay_adjustments where teacher_id = 'b0000000-0000-4000-8000-000000000011'$$, '1');

-- Mid-month rate change and missing rate (two months ago, other teachers).
select tests.expect_ok('teacher C gets a higher rate from the 15th',
  $$select public.set_teacher_pay_rate('b0000000-0000-4000-8000-000000000013', 120, 'EGP', current_setting('t.month2')::date + 14, 'Raise')$$);
reset role; select tests.logout();
insert into public.students (id, student_name, program_id, assigned_teacher_id, status, learner_type) values
  ('e0000000-0000-4000-8000-000000000009', 'Rate Learner', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'active', 'adult');
insert into public.classes (id, student_id, teacher_id, class_date, start_time, duration_minutes, timezone, status) values
  ('a9000000-0000-4000-8000-000000000010', 'e0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000013', current_setting('t.month2')::date + 9, '10:00', 30, 'Africa/Cairo', 'scheduled'),
  ('a9000000-0000-4000-8000-000000000020', 'e0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000013', current_setting('t.month2')::date + 19, '10:00', 30, 'Africa/Cairo', 'scheduled'),
  ('a9000000-0000-4000-8000-000000000030', 'e0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000014', current_setting('t.month2')::date + 9, '12:00', 30, 'Africa/Cairo', 'scheduled');
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_value('the three classes are completed',
  $$select count(public.record_session_outcome(id, 'completed', null, null, null, null, null))::text from public.classes where student_id = 'e0000000-0000-4000-8000-000000000009'$$, '3');
reset role; select tests.logout();
select tests.expect_value('each session uses the rate effective on its date; a missing rate is flagged, not zero',
  $$select string_agg(coalesce(hourly_rate::text, '-') || ':' || coalesce(amount::text, '-') || ':' || coalesce(flag, 'ok'), ',' order by class_id)
    from public.teacher_earning_entries where class_id in ('a9000000-0000-4000-8000-000000000010', 'a9000000-0000-4000-8000-000000000020', 'a9000000-0000-4000-8000-000000000030')$$,
  '90.00:45.00:ok,120.00:60.00:ok,-:-:missing_rate');
select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_denied('a statement with a missing rate cannot be approved', 'FLAGGED_ROWS',
  $$select public.approve_teacher_statement((public.get_teacher_statement('b0000000-0000-4000-8000-000000000014', current_setting('t.month2')::date) -> 'statement' ->> 'id')::uuid, true)$$, array['P0001']);
select tests.expect_value('finance sees the missing rate in the overview',
  $$select (x ->> 'teacher') || ':' || (x ->> 'rows') from jsonb_array_elements(public.academy_ops_overview() -> 'missing_rates') x
    where x ->> 'teacher' = 'Teacher Dina'$$, 'Teacher Dina:1');
reset role; select tests.logout();

-- Unpaid-trial policy re-prices open trial rows only.
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_ok('a trial for teacher C is held two months ago',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000011', 'b0000000-0000-4000-8000-000000000013', null,
      current_setting('t.month2')::date + 20, '10:00', 'Africa/Cairo', 30, null, null, 'unpaid-trial-1')$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_ok('teacher C reports it held',
  $$select public.submit_trial_feedback(ft.id, '{"held": "held", "recommendation": "needs_follow_up"}'::jsonb) from public.free_trials ft where ft.booking_key = 'unpaid-trial-1'$$);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_ok('the administrator sets trials as unpaid',
  $$select public.save_academy_operations_policy(jsonb_set(
      (select value from public.academy_settings where key = 'academy_operations_policy'), '{teacher_pay,trial_held}', '"unpaid"'))$$);
reset role; select tests.logout();
select tests.expect_value('the open trial row is unpaid; the approved trial rows keep their approved amount',
  $$select (select payable_minutes || ':' || amount from public.teacher_earning_entries e join public.free_trials ft on ft.class_id = e.class_id where ft.booking_key = 'unpaid-trial-1')
    || '|' || (select sum(approved_amount) from public.teacher_earning_entries where teacher_id = 'b0000000-0000-4000-8000-000000000011' and session_type = 'trial')$$,
  '0:0.00|200.00');

-- ===========================================================================
-- 9. Role isolation
-- ===========================================================================
select tests.login('a0000000-0000-4000-8000-000000000012');
select tests.expect_value('a teacher sees only their own earnings rows',
  $$select count(*)::text from public.teacher_earning_entries where teacher_id <> 'b0000000-0000-4000-8000-000000000012'$$, '0');
select tests.expect_denied('a teacher cannot open another teacher''s statement', 'cannot view this statement',
  $$select public.get_teacher_statement('b0000000-0000-4000-8000-000000000011', current_setting('t.month1')::date)$$);
select tests.expect_denied('a teacher cannot approve statements', 'Only finance',
  $$select public.approve_teacher_statement(gen_random_uuid(), false)$$);
select tests.expect_value('a teacher cannot read pay rates of others',
  $$select count(*)::text from public.teacher_pay_rates where teacher_id <> 'b0000000-0000-4000-8000-000000000012'$$, '0');
select tests.expect_denied('a teacher cannot read guest links', 'permission denied',
  $$select count(*) from public.session_guest_links$$);
select tests.expect_denied('a teacher cannot join another teacher''s session', 'NOT_FOUND',
  $$select public.join_class_session('a7000000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000021');
select tests.expect_value('a guardian sees no teacher pay data',
  $$select (select count(*) from public.teacher_earning_entries) + (select count(*) from public.teacher_pay_rates) + (select count(*) from public.teacher_pay_statements)
     + (select count(*) from public.teacher_pay_adjustments)$$, '0');
select tests.expect_value('a guardian sees only their own children''s classes and payments',
  $$select (select count(*) from public.classes where student_id not in (select id from public.students where profile_id = auth.uid()) or student_id is null)
     || '|' || (select count(*) from public.payments where student_id not in (select id from public.students where profile_id = auth.uid()))$$, '0|0');
select tests.expect_value('internal notes are hidden from the guardian',
  $$select count(*)::text from public.class_internal_notes$$, '0');
select tests.expect_denied('a guardian cannot read operations dashboards', 'Not allowed',
  $$select public.academy_ops_overview()$$);
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000022');
select tests.expect_value('an unrelated student sees nothing of the family',
  $$select jsonb_array_length(public.get_my_learners_overview())::text$$, '0');
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_denied('finance cannot book trials', 'Only admissions',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000012', 'b0000000-0000-4000-8000-000000000012', null, current_date + 5, '10:00', 'Africa/Cairo', 30, null, null, 'finance-key-1')$$);
select tests.expect_denied('finance cannot reschedule classes', 'Only academic administrators',
  $$select public.reschedule_session('a7000000-0000-4000-8000-000000000001', current_date + 5, '10:00', 'Africa/Cairo', 30, null, 'x', null)$$);
select tests.expect_value('finance sees the earnings entry but not the meeting link in the session detail',
  $$select ((d -> 'earning') is not null)::text || '|' || coalesce(d -> 'session' ->> 'meeting_link', 'hidden')
    from public.get_session_detail('a7000000-0000-4000-8000-000000000001') d$$, 'true|hidden');
reset role; select tests.logout();

select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot approve teacher statements', 'Only finance',
  $$select public.approve_teacher_statement(gen_random_uuid(), false)$$);
select tests.expect_denied('signed-in staff cannot call the operations policy directly', 'permission denied',
  $$select public.academy_policy(array['teacher_pay'])$$);
select tests.expect_value('admissions cannot read teacher earnings',
  $$select count(*)::text from public.teacher_earning_entries$$, '0');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anonymous callers cannot book', 'permission denied',
  $$select public.book_trial_session('d0000000-0000-4000-8000-000000000012', 'b0000000-0000-4000-8000-000000000012', null, current_date + 5, '10:00', 'Africa/Cairo', 30, null, null, 'anon-key-1')$$);
reset role; select tests.logout();

-- ===========================================================================
-- 9b. Production compatibility (baseline: production export of 2026-12-02)
-- ===========================================================================
insert into auth.users (id, email) values ('a0000000-0000-4000-8000-000000000031', 'suspended-admin@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('a0000000-0000-4000-8000-000000000031', 'Suspended Admin', 'suspended-admin@test.local', 'admin', 'suspended');
insert into public.students (id, student_name, program_id, assigned_teacher_id, status, learner_type, timezone) values
  ('ac000000-0000-4000-8000-000000000001', 'Ledger Learner', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'active', 'adult', 'Africa/Cairo'),
  ('ac000000-0000-4000-8000-000000000002', 'Ledger Learner Two', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'active', 'adult', 'Africa/Cairo');
insert into public.payments (id, student_id, amount, currency, status, sessions_included, sessions_remaining, payment_date) values
  ('ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000001', 100, 'USD', 'paid', 4, 4, current_date - 30),
  ('ac000000-0000-4000-8000-000000000013', 'ac000000-0000-4000-8000-000000000002', 100, 'USD', 'paid', 4, 4, current_date - 30);
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status) values
  ('ac000000-0000-4000-8000-000000000021', 'ac000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_setting('t.past_date')::date, current_setting('t.past_time')::time, 30, 'Africa/Cairo', 'https://zoom.us/j/12121', 'scheduled');
create temporary table ledger_check (label text) on commit drop;
create or replace function pg_temp.ledger(p_class uuid, p_payments uuid[]) returns text language sql as $$
  select (select string_agg(sessions_remaining::text, ',' order by payment_date, id) from public.payments where id = any(p_payments))
    || '|' || (select count(*) || ':' || count(*) filter (where reversed_at is null) from public.payment_session_usage where class_id = p_class)
    || '|' || coalesce((select string_agg(adjustment_type || ':' || sessions_delta, ',' order by adjustment_type, sessions_delta) from public.payment_session_usage_adjustments where class_id = p_class), 'none')
$$;

select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_ok('ledger: the teacher completes the class',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'completed', 30, 'present', null, null, null)$$);
reset role; select tests.logout();
select tests.expect_value('ledger 4 -> 3: one usage row, no adjustment for the first deduction',
  $$select pg_temp.ledger('ac000000-0000-4000-8000-000000000021', array['ac000000-0000-4000-8000-000000000011']::uuid[])$$, '3|1:1|none');

select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('ledger: the manager corrects to teacher absent',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'teacher_absent', null, null, null, 'Teacher missing', null)$$);
select tests.expect_ok('ledger: the same correction again',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'teacher_absent', null, null, null, 'Teacher missing (again)', null)$$);
reset role; select tests.logout();
select tests.expect_value('ledger 3 -> 4: the reversal is recorded once, repeated request changes nothing',
  $$select pg_temp.ledger('ac000000-0000-4000-8000-000000000021', array['ac000000-0000-4000-8000-000000000011']::uuid[])$$, '4|1:0|reversed:1');

select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('ledger: the manager corrects back to completed',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'completed', 30, 'present', null, 'Teacher joined late', null)$$);
select tests.expect_ok('ledger: the same correction again',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'completed', 30, 'present', null, 'Teacher joined late (again)', null)$$);
reset role; select tests.logout();
select tests.expect_value('ledger 4 -> 3: same row re-applied, recorded once, repeated request changes nothing',
  $$select pg_temp.ledger('ac000000-0000-4000-8000-000000000021', array['ac000000-0000-4000-8000-000000000011']::uuid[])$$, '3|1:1|reapplied:-1,reversed:1');

-- Ledger entries are listed by type (they share one timestamp inside this test transaction).
-- The original package is used up elsewhere before the correction back: production blocks the re-application.
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('ledger: reverse again',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'teacher_absent', null, null, null, 'Teacher missing after all', null)$$);
reset role; select tests.logout();
update public.payments set sessions_remaining = 0 where id = 'ac000000-0000-4000-8000-000000000011';
insert into public.payments (id, student_id, amount, currency, status, sessions_included, sessions_remaining, payment_date) values
  ('ac000000-0000-4000-8000-000000000012', 'ac000000-0000-4000-8000-000000000001', 100, 'USD', 'paid', 5, 5, current_date - 5);
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_value('ledger: re-application to a used-up original package is blocked',
  $$select public.record_session_outcome('ac000000-0000-4000-8000-000000000021', 'completed', 30, 'present', null, 'Held after all', null) ->> 'package_status'$$, 'blocked');
reset role; select tests.logout();
select tests.expect_value('blocked: no balance change on either package, no second usage row, no adjustment',
  $$select pg_temp.ledger('ac000000-0000-4000-8000-000000000021', array['ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000012']::uuid[])
      || '|' || (select package_status from public.classes where id = 'ac000000-0000-4000-8000-000000000021')$$,
  '0,5|1:0|reapplied:-1,reversed:1,reversed:1|blocked');

-- Production's own package functions, alongside Academy's: each change is still recorded once.
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status) values
  ('ac000000-0000-4000-8000-000000000022', 'ac000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_setting('t.past_date')::date, (current_setting('t.past_time')::time - interval '40 minutes'), 30, 'Africa/Cairo', 'https://zoom.us/j/12122', 'completed');
insert into public.attendance (class_id, student_id, teacher_id, status) values
  ('ac000000-0000-4000-8000-000000000022', 'ac000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000013', 'present');
select tests.login_as('service_role');
select tests.expect_value('production function: completion consumes once (already consumed by Academy is fine)',
  $$select public.try_record_payment_session_usage('ac000000-0000-4000-8000-000000000022', true) ->> 'status'$$, 'already_consumed');
reset role; select tests.logout();
update public.classes set status = 'cancelled', cancellation_kind = 'academy' where id = 'ac000000-0000-4000-8000-000000000022';
select tests.login_as('service_role');
select tests.expect_value('production function after an Academy reversal reports it, without a second entry',
  $$select public.try_record_payment_session_usage('ac000000-0000-4000-8000-000000000022', true) -> 'reversal' ->> 'status'$$, 'already_reversed');
reset role; select tests.logout();
update public.classes set status = 'completed' where id = 'ac000000-0000-4000-8000-000000000022';
select tests.login_as('service_role');
select tests.expect_value('production function after an Academy re-application: already consumed',
  $$select public.try_record_payment_session_usage('ac000000-0000-4000-8000-000000000022', true) ->> 'status'$$, 'already_consumed');
reset role; select tests.logout();
select tests.expect_value('mixed path 4 -> 3 -> 4 -> 3 with one reversal and one re-application recorded',
  $$select pg_temp.ledger('ac000000-0000-4000-8000-000000000022', array['ac000000-0000-4000-8000-000000000013']::uuid[])$$, '3|1:1|reapplied:-1,reversed:1');

select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_denied('no API role can call record_payment_session_usage (production access)', 'permission denied',
  $$select public.record_payment_session_usage('ac000000-0000-4000-8000-000000000022')$$);
reset role; select tests.logout();

-- Classes page and check-in keep production's roles and restrictions.
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status) values
  ('ac000000-0000-4000-8000-000000000023', 'ac000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_date + 9, '10:00', 30, 'Africa/Cairo', 'https://zoom.us/j/12123', 'live'),
  ('ac000000-0000-4000-8000-000000000024', 'ac000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_date + 9, '12:00', 30, 'Africa/Cairo', 'https://zoom.us/j/12124', 'scheduled'),
  ('ac000000-0000-4000-8000-000000000025', 'ac000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
   current_setting('t.past_date')::date, (current_setting('t.past_time')::time - interval '80 minutes'), 30, 'Africa/Cairo', 'https://zoom.us/j/12125', 'teacher_absent');
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_denied('a live class cannot be cancelled from the classes page', 'Live or completed classes cannot be cancelled',
  $$select public.cancel_class_occurrence('ac000000-0000-4000-8000-000000000023', 'test')$$, array['P0001']);
select tests.expect_denied('a live class cannot be rescheduled from the classes page', 'Live or completed classes cannot be rescheduled',
  $$select public.reschedule_class_occurrence('ac000000-0000-4000-8000-000000000023', current_date + 10, '10:00', 30, null, 'test')$$, array['P0001']);
select tests.expect_denied('an academic manager cannot convert trials (admissions roles only)', 'Only admissions roles',
  $$select public.convert_trial_to_student(gen_random_uuid())$$, array['P0001']);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_denied('finance cannot cancel from the classes page', 'Only academic admin roles',
  $$select public.cancel_class_occurrence('ac000000-0000-4000-8000-000000000024', 'test')$$, array['P0001']);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000002');
select tests.expect_denied('admissions cannot reschedule from the classes page', 'Only academic admin roles',
  $$select public.reschedule_class_occurrence('ac000000-0000-4000-8000-000000000024', current_date + 10, '12:00', 30, null, 'test')$$, array['P0001']);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000031');
select tests.expect_denied('a suspended admin cannot replace schedules', 'Only academic admin roles',
  $$select public.replace_student_class_schedules('ac000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000013', 'Africa/Cairo', '[{"dayOfWeek":"Monday","startTime":"10:00"}]'::jsonb, current_date, current_date + 7)$$, array['P0001']);
reset role; select tests.logout();
select tests.login('a0000000-0000-4000-8000-000000000013');
select tests.expect_denied('a teacher-absent class cannot be started or ended', 'teacher-absent classes cannot be started',
  $$select public.update_teacher_class_lifecycle('ac000000-0000-4000-8000-000000000025', 'live', null, null)$$, array['P0001']);
reset role; select tests.logout();
select tests.login_as('authenticated');
select tests.expect_denied('check-in needs a signed-in teacher', 'Teacher session is required',
  $$select public.update_teacher_class_lifecycle('ac000000-0000-4000-8000-000000000024', 'ready', null, null)$$, array['P0001']);
reset role; select tests.logout();

-- SQL notification processor: production's in-app processor plus the Academy exclusion.
insert into public.notification_events (id, event_type, related_entity_type, recipient_id, recipient_role, channel, template_key, payload, scheduled_for, status) values
  ('ac000000-0000-4000-8000-000000000041', 'class_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'in_app', 'teacher_class_reminder_10_min', '{}'::jsonb, now() - interval '1 minute', 'pending'),
  ('ac000000-0000-4000-8000-000000000042', 'class_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'in_app', 'teacher_class_reminder_10_min', '{}'::jsonb, null, 'pending'),
  ('ac000000-0000-4000-8000-000000000043', 'class_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'email', 'teacher_class_reminder_10_min', '{}'::jsonb, now() - interval '1 minute', 'pending'),
  ('ac000000-0000-4000-8000-000000000044', 'class_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'whatsapp', 'teacher_class_reminder_10_min', '{}'::jsonb, now() - interval '1 minute', 'pending'),
  ('ac000000-0000-4000-8000-000000000045', 'academy.session_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'in_app', 'teacher_class_reminder_10_min', '{}'::jsonb, now() - interval '1 minute', 'pending'),
  ('ac000000-0000-4000-8000-000000000046', 'class_reminder', 'class', null, 'admin', 'in_app', 'teacher_class_reminder_10_min', '{}'::jsonb, now() - interval '1 minute', 'pending'),
  ('ac000000-0000-4000-8000-000000000047', 'class_reminder', 'class', 'a0000000-0000-4000-8000-000000000001', 'admin', 'in_app', 'teacher_class_reminder_10_min', '{}'::jsonb, now() + interval '1 hour', 'pending');
select tests.expect_ok('the SQL processor runs', $$select public.process_scheduled_notification_events(200)$$);
select tests.expect_value('due in-app events are delivered once (with or without a recipient); everything else is untouched',
  $$select string_agg(right(e.id::text, 2) || ':' || e.status || ':' || (select count(*) from public.in_app_notifications n where n.event_id = e.id)
      || ':' || (select count(*) from public.notification_logs l where l.event_id = e.id) || ':' || (e.processed_at is not null), ',' order by e.id)
    from public.notification_events e where e.id::text like 'ac000000-0000-4000-8000-00000000004%'$$,
  '41:sent:1:1:true,42:pending:0:0:false,43:pending:0:0:false,44:pending:0:0:false,45:pending:0:0:false,46:sent:1:1:true,47:pending:0:0:false');

select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_denied('signed-in users cannot run the SQL processor (production access)', 'permission denied',
  $$select public.process_scheduled_notification_events(10)$$);
select tests.expect_denied('signed-in users cannot run the compliance check directly (production access)', 'permission denied',
  $$select public.run_teacher_compliance_check()$$);
select tests.expect_denied('signed-in users cannot run the SQL cycle directly (production access)', 'permission denied',
  $$select public.run_dashboard_notification_cycle()$$);
reset role; select tests.logout();
select tests.login_as('anon');
select tests.expect_denied('anonymous callers cannot replace schedules (production access)', 'permission denied',
  $$select public.replace_student_class_schedules('ac000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000013', 'Africa/Cairo', '[]'::jsonb, current_date, current_date)$$);
reset role; select tests.logout();

-- The compliance check and the full SQL cycle with a class due within two days.
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status)
select 'ac000000-0000-4000-8000-000000000026', 'ac000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000001',
  ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::date, ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'https://zoom.us/j/12126', 'scheduled';
select tests.expect_ok('the compliance check runs with a class due within two days', $$select public.run_teacher_compliance_check()$$);
select tests.expect_ok('the full SQL notification cycle runs', $$select public.run_dashboard_notification_cycle()$$);
select tests.expect_value('the due class got its check-in row and the teacher''s in-app reminder reached the teacher''s profile',
  $$select (select count(*) from public.teacher_session_checkins where class_id = 'ac000000-0000-4000-8000-000000000026') || '|' ||
      (select count(*) from public.in_app_notifications n join public.notification_events e on e.id = n.event_id
        where e.related_entity_id = 'ac000000-0000-4000-8000-000000000026' and e.template_key = 'teacher_class_reminder_10_min' and n.recipient_id = 'a0000000-0000-4000-8000-000000000013')$$,
  '1|1');

-- ===========================================================================
-- 9c. Owner decisions of 2026-12-02
-- ===========================================================================
-- Replacing a schedule cancels the superseded future classes with the reason; they cannot be joined and send nothing.
insert into public.students (id, student_name, program_id, assigned_teacher_id, status, learner_type, timezone, email, teaching_language) values
  ('ac000000-0000-4000-8000-000000000003', 'Schedule Learner', 'c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000013', 'active', 'adult', 'Africa/Cairo', 'schedule.learner@test.local', 'en');
select set_config('t.sday', trim(to_char(current_date + 3, 'Day')), true);
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('the first schedule is set',
  $$select public.replace_student_class_schedules('ac000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000013', 'Africa/Cairo',
      jsonb_build_array(jsonb_build_object('dayOfWeek', current_setting('t.sday'), 'startTime', '06:00', 'durationMinutes', 30, 'meetingLink', 'https://zoom.us/j/31313')), current_date + 1, current_date + 15)$$);
select set_config('t.sx', (select id::text from public.classes where student_id = 'ac000000-0000-4000-8000-000000000003' and status = 'scheduled' order by class_date limit 1), true);
select tests.expect_ok('the first class gets Academy reminders (its meeting link changes)',
  $$select public.set_session_meeting_link(current_setting('t.sx')::uuid, 'https://zoom.us/j/31314')$$);
select tests.expect_ok('and a guest link',
  $$select set_config('t.sxtoken', public.get_session_guest_link(current_setting('t.sx')::uuid), true)$$);
reset role; select tests.logout();
insert into public.notification_events (id, event_type, related_entity_type, related_entity_id, recipient_id, recipient_role, channel, template_key, payload, scheduled_for, status)
values ('ac000000-0000-4000-8000-000000000051', 'class_reminder', 'class', current_setting('t.sx')::uuid, 'a0000000-0000-4000-8000-000000000013', 'teacher', 'in_app',
  'teacher_class_reminder_10_min', '{}'::jsonb, now() + interval '3 days', 'pending');
select tests.expect_value('before the replacement the class has pending Academy reminders',
  $$select (count(*) > 0)::text from public.notification_events where related_entity_id = current_setting('t.sx')::uuid and event_type like 'academy.%' and status = 'pending'$$, 'true');

select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('the schedule is replaced (new time)',
  $$select public.replace_student_class_schedules('ac000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000013', 'Africa/Cairo',
      jsonb_build_array(jsonb_build_object('dayOfWeek', current_setting('t.sday'), 'startTime', '07:00', 'durationMinutes', 30, 'meetingLink', 'https://zoom.us/j/31315')), current_date + 1, current_date + 15)$$);
reset role; select tests.logout();
select tests.expect_value('superseded class: cancelled by the academy with the reason, and the reason is in its history',
  $$select status || '|' || cancellation_kind || '|' || cancellation_reason || '|' ||
      (select count(*) from public.class_occurrence_events e where e.class_id = c.id and e.event_type = 'cancelled' and e.reason = 'Recurring schedule replaced.')
    from public.classes c where c.id = current_setting('t.sx')::uuid$$, 'cancelled|academy|Recurring schedule replaced.|1');
select tests.expect_value('superseded class: no reminder can send (Academy and legacy reminders cancelled with the reason)',
  $$select (select count(*) from public.notification_events where related_entity_id = current_setting('t.sx')::uuid and status in ('pending', 'processing')) || '|' ||
      ((select count(*) from public.notification_events where related_entity_id = current_setting('t.sx')::uuid and event_type like 'academy.%'
        and status = 'cancelled' and cancel_reason = 'Recurring schedule replaced.') > 0)::text || '|' ||
      (select status || ':' || cancel_reason from public.notification_events where id = 'ac000000-0000-4000-8000-000000000051')$$,
  '0|true|cancelled:Recurring schedule replaced.');
select tests.login_as('anon');
select tests.expect_value('superseded class: the guest page says cancelled', $$select public.get_guest_session(current_setting('t.sxtoken')) ->> 'state'$$, 'cancelled');
select tests.expect_denied('superseded class: the guest link cannot join', 'CANCELLED', $$select public.guest_join_session(current_setting('t.sxtoken'))$$, array['55000']);
reset role; select tests.logout();
select tests.expect_value('replacement classes exist at the new time, scheduled, from the new schedule',
  $$select (count(*) > 0)::text || '|' || string_agg(distinct c.status::text, ',') || '|' || string_agg(distinct to_char(c.start_time, 'HH24:MI'), ',')
    from public.classes c join public.class_schedules s on s.id = c.schedule_id
    where c.student_id = 'ac000000-0000-4000-8000-000000000003' and s.status = 'active'$$, 'true|scheduled|07:00');
select set_config('t.sy', (select c.id::text from public.classes c join public.class_schedules s on s.id = c.schedule_id
  where c.student_id = 'ac000000-0000-4000-8000-000000000003' and s.status = 'active' order by c.class_date limit 1), true);
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_ok('a replacement class gets a guest link and Academy reminders',
  $$select set_config('t.sytoken', public.get_session_guest_link(current_setting('t.sy')::uuid), true), public.set_session_meeting_link(current_setting('t.sy')::uuid, 'https://zoom.us/j/31316')$$);
reset role; select tests.logout();
select tests.login_as('anon');
select tests.expect_value('a replacement class opens for guests (Join opens shortly before it starts)', $$select public.get_guest_session(current_setting('t.sytoken')) ->> 'state'$$, 'not_open');
reset role; select tests.logout();
select tests.expect_value('a replacement class has pending Academy reminders',
  $$select (count(*) > 0)::text from public.notification_events where related_entity_id = current_setting('t.sy')::uuid and event_type like 'academy.%' and status = 'pending'$$, 'true');

-- A blocked deduction is visible to finance with the other package decisions.
select tests.login('a0000000-0000-4000-8000-000000000003');
select tests.expect_value('the operations board lists the blocked deduction',
  $$select (public.academy_ops_overview() -> 'sessions_without_package') @> '[{"class_id": "ac000000-0000-4000-8000-000000000021", "package_status": "blocked"}]'::jsonb$$, 'true');
reset role; select tests.logout();

-- Live sessions cannot be cancelled from the Sessions action either.
select tests.login('a0000000-0000-4000-8000-000000000004');
select tests.expect_denied('a live session cannot be cancelled from the Sessions action', 'Live sessions cannot be cancelled',
  $$select public.cancel_session('ac000000-0000-4000-8000-000000000023', 'academy', 'test')$$, array['P0001']);
reset role; select tests.logout();

-- Legacy reminders skip Academy sessions; other classes keep them.
insert into public.classes (id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status)
select 'ac000000-0000-4000-8000-000000000027', 'ac000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000001',
  ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::date, ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'https://zoom.us/j/12127', 'scheduled';
select set_config('musliman.academy_notifications', 'on', true);
insert into public.notification_events (event_type, related_entity_type, related_entity_id, recipient_role, channel, template_key, payload, scheduled_for, status)
values ('academy.session_reminder', 'class', 'ac000000-0000-4000-8000-000000000027', 'teacher', 'email', 'academy', '{}'::jsonb, now() - interval '1 hour', 'sent');
select set_config('musliman.academy_notifications', '', true);
insert into public.classes (id, lead_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone, meeting_link, status, session_type)
select 'ac000000-0000-4000-8000-000000000028', 'd0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000001',
  ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::date, ((now() + interval '5 minutes') at time zone 'Africa/Cairo')::time(0), 30, 'Africa/Cairo', 'https://zoom.us/j/12128', 'scheduled', 'trial';
select tests.expect_ok('the compliance check runs again', $$select public.run_teacher_compliance_check()$$);
select tests.expect_value('no legacy teacher or student reminder for the Academy class or the trial; the plain class keeps its reminders',
  $$select (select count(*) from public.notification_events where related_entity_id = 'ac000000-0000-4000-8000-000000000027' and template_key in ('teacher_class_reminder_10_min', 'student_class_reminder_1_hour')) || '|' ||
      (select count(*) from public.notification_events where related_entity_id = 'ac000000-0000-4000-8000-000000000028' and template_key in ('teacher_class_reminder_10_min', 'student_class_reminder_1_hour')) || '|' ||
      ((select count(*) from public.notification_events where related_entity_id = 'ac000000-0000-4000-8000-000000000026' and template_key in ('teacher_class_reminder_10_min', 'student_class_reminder_1_hour')) > 0)::text$$,
  '0|0|true');
select tests.expect_value('Academy sessions still get their check-in rows',
  $$select count(*)::text from public.teacher_session_checkins where class_id in ('ac000000-0000-4000-8000-000000000027', 'ac000000-0000-4000-8000-000000000028')$$, '2');

-- ===========================================================================
-- 10. Historical data stays readable and is never priced retroactively
-- ===========================================================================
update public.academy_settings set value = jsonb_build_object('date', to_char(current_date, 'YYYY-MM-DD')) where key = 'academy_operations_cutover';
insert into public.free_trials (id, lead_id, teacher_id, program_id, trial_date, trial_time, status, teacher_feedback) values
  ('ab000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000012', 'b0000000-0000-4000-8000-000000000014', 'c0000000-0000-4000-8000-000000000001',
   current_date - 40, '10:00', 'completed', 'Legacy prep note');
insert into public.classes (id, student_id, teacher_id, class_date, start_time, duration_minutes, status) values
  ('ab000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000014', current_date - 40, '11:00', 30, 'scheduled');
update public.classes set status = 'completed' where id = 'ab000000-0000-4000-8000-000000000002';
select tests.expect_value('a pre-cut-over class completed later gets no earnings or deduction',
  $$select (select count(*) from public.teacher_earning_entries where class_id = 'ab000000-0000-4000-8000-000000000002') || '|' ||
      (select count(*) from public.payment_session_usage where class_id = 'ab000000-0000-4000-8000-000000000002')$$, '0|0');
select tests.login('a0000000-0000-4000-8000-000000000001');
select tests.expect_value('the reconciliation report lists the legacy trial without a session for review',
  $$select (public.academy_reconciliation_report() -> 'trials_without_session') @> '[{"trial_id": "ab000000-0000-4000-8000-000000000001"}]'::jsonb$$, 'true');
select tests.expect_value('legacy trial rows stay readable through the existing table',
  $$select status || '|' || teacher_feedback from public.free_trials where id = 'ab000000-0000-4000-8000-000000000001'$$, 'completed|Legacy prep note');
reset role; select tests.logout();

rollback;

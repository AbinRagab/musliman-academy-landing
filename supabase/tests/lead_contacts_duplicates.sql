-- Phase 4B: contact log and reversible duplicate links (migration 20261224100000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Installed shape.
select tests.expect_value('guard trigger is on leads (insert and update)',
  $$select count(*)::text from pg_trigger where tgrelid = 'public.leads'::regclass and tgname = 'leads_guard_contact_and_duplicate' and tgenabled = 'O'$$, '1');
select tests.expect_value('dashboard_kpis is unchanged by this migration (still defined only in 20261222100000)',
  $$select (position('duplicate' in prosrc) = 0 and position('last_contact' in prosrc) = 0)::text from pg_proc where proname = 'dashboard_kpis'$$, 'true');
select tests.expect_value('anon cannot execute the new functions',
  $$select (has_function_privilege('anon', 'public.record_lead_contact(uuid, timestamptz, text, text, text, public.lead_status, text, timestamptz)', 'execute')
        or has_function_privilege('anon', 'public.mark_lead_duplicate(uuid, uuid, text, boolean)', 'execute')
        or has_function_privilege('anon', 'public.unmark_lead_duplicate(uuid, text)', 'execute')
        or has_function_privilege('anon', 'public.lead_unique_counts(date, date)', 'execute')
        or has_function_privilege('anon', 'public.lead_duplicate_candidates(uuid)', 'execute')
        or has_function_privilege('anon', 'public.lead_next_action_is_meaningful(text)', 'execute'))::text$$, 'false');
select tests.expect_value('candidates function is security invoker; writers are security definer',
  $$select string_agg(proname || '=' || prosecdef::text, ',' order by proname) from pg_proc
    where proname in ('lead_duplicate_candidates', 'record_lead_contact', 'mark_lead_duplicate', 'unmark_lead_duplicate')$$,
  'lead_duplicate_candidates=false,mark_lead_duplicate=true,record_lead_contact=true,unmark_lead_duplicate=true');
select tests.expect_value('authenticated can only read the two history tables',
  $$select (has_table_privilege('authenticated', 'public.lead_contact_attempts', 'insert') or has_table_privilege('authenticated', 'public.lead_contact_attempts', 'update')
        or has_table_privilege('authenticated', 'public.lead_duplicate_events', 'insert') or has_table_privilege('authenticated', 'public.lead_duplicate_events', 'delete'))::text
        || '|' || has_table_privilege('authenticated', 'public.lead_contact_attempts', 'select')::text$$, 'false|true');

-- Fixtures.
insert into auth.users (id, email) values
  ('f4000000-0000-4000-8000-000000000001', 'p4-admin@test.local'),
  ('f4000000-0000-4000-8000-000000000002', 'p4-admissions@test.local'),
  ('f4000000-0000-4000-8000-000000000003', 'p4-manager@test.local'),
  ('f4000000-0000-4000-8000-000000000004', 'p4-finance@test.local'),
  ('f4000000-0000-4000-8000-000000000005', 'p4-suspended@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f4000000-0000-4000-8000-000000000001', 'P4 Admin', 'p4-admin@test.local', 'admin', 'active'),
  ('f4000000-0000-4000-8000-000000000002', 'P4 Admissions', 'p4-admissions@test.local', 'admissions', 'active'),
  ('f4000000-0000-4000-8000-000000000003', 'P4 Manager', 'p4-manager@test.local', 'academic_manager', 'active'),
  ('f4000000-0000-4000-8000-000000000004', 'P4 Finance', 'p4-finance@test.local', 'finance', 'active'),
  ('f4000000-0000-4000-8000-000000000005', 'P4 Suspended', 'p4-suspended@test.local', 'admissions', 'suspended')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.leads (id, full_name, whatsapp, email, country, source, form_type, lead_type, status, created_at) values
  ('f5000000-0000-4000-8000-000000000001', 'P4 Learner One', '+20 100 000 9901', 'family@test.local', 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '2 days'),
  ('f5000000-0000-4000-8000-000000000002', 'P4 Learner One', '01000009901', null, 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '2 days' + interval '3 minutes'),
  ('f5000000-0000-4000-8000-000000000003', 'P4 Sibling', '+201000009901', null, 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '1 day'),
  ('f5000000-0000-4000-8000-000000000004', 'P4 Applicant', '+201000009901', null, 'Egypt', 'website', 'teacher_training', 'teacher_training', 'new', now() - interval '1 day'),
  ('f5000000-0000-4000-8000-000000000005', 'P4 Enrolled', '+201000009955', null, 'Egypt', 'website', 'free_trial', 'student', 'enrolled', now() - interval '1 day'),
  ('f5000000-0000-4000-8000-000000000006', 'P4 Third', '+201000009966', null, 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '1 day');

------------------------------------------------------------------------------
-- A. Contact log (D4, D5)
------------------------------------------------------------------------------
select tests.login('f4000000-0000-4000-8000-000000000002');

select tests.expect_denied('a contact date cannot be written directly', 'Record a contact attempt',
  $$update public.leads set last_contact_at = now() where id = 'f5000000-0000-4000-8000-000000000001'$$);
select tests.expect_denied('a lead cannot be created with a contact date', 'Record a contact attempt',
  $$insert into public.leads (full_name, whatsapp, last_contact_at) values ('P4 Direct', '+201000009977', now())$$);
select tests.expect_ok('ordinary lead edits still work (next follow-up and next action)',
  $$update public.leads set next_follow_up_at = now() + interval '2 days', next_action = 'Call about trial times' where id = 'f5000000-0000-4000-8000-000000000006'$$);

select tests.expect_denied('an open lead needs a meaningful next action', 'next action',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now() - interval '1 hour', 'whatsapp', 'no_answer', null, 'no_response', 'follow up', now() + interval '2 days')$$, array['22023']);
select tests.expect_denied('an open lead needs a future follow-up', 'follow-up time in the future',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now() - interval '1 hour', 'whatsapp', 'no_answer', null, 'no_response', 'Send the timetable by WhatsApp', now() - interval '1 hour')$$, array['22023']);
select tests.expect_denied('a contact attempt cannot be in the future', 'cannot be in the future',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now() + interval '1 day', 'whatsapp', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$, array['22023']);
select tests.expect_denied('unknown channels are refused', 'Choose how',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now(), 'pigeon', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$, array['22023']);
select tests.expect_denied('trial and enrolment stages are not set from a contact', 'trial and enrolment actions',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now(), 'phone', 'reached', null, 'enrolled', 'Welcome call', now() + interval '2 days')$$, array['22023']);
select tests.expect_denied('training leads keep their own stages', 'separate review flow',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000004', now(), 'phone', 'reached', null, 'no_response', 'Review the CV next week', now() + interval '2 days')$$, array['22023']);

-- An unanswered attempt: attempt date set, contact date not set.
select tests.expect_ok('record an unanswered WhatsApp attempt',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now() - interval '3 hours', 'whatsapp', 'no_answer', 'Message delivered, not read', 'no_response', 'Call the parent tomorrow evening', now() + interval '1 day')$$);
select tests.expect_value('no answer: attempt date set, last contact still empty, status and next action saved',
  $$select (last_contact_attempt_at is not null)::text || '|' || (last_contact_at is null)::text || '|' || status::text || '|' || next_action
      from public.leads where id = 'f5000000-0000-4000-8000-000000000001'$$, 'true|true|no_response|Call the parent tomorrow evening');
-- A successful call: contact date is the attempt time, not the time it was recorded.
select tests.expect_ok('record a successful phone call from two hours ago',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', date_trunc('minute', now() - interval '2 hours'), 'phone', 'reached', null, 'contacted', 'Book a trial for Sunday 5pm', now() + interval '2 days')$$);
select tests.expect_value('reached: last contact equals the attempt time',
  $$select (last_contact_at = date_trunc('minute', now() - interval '2 hours'))::text || '|' || status::text from public.leads where id = 'f5000000-0000-4000-8000-000000000001'$$, 'true|contacted');
-- An older attempt recorded later never moves the dates back.
select tests.expect_ok('record an older attempt afterwards',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000001', now() - interval '1 day', 'email', 'reached', null, null, 'Book a trial for Sunday 5pm', now() + interval '2 days')$$);
select tests.expect_value('dates keep the latest attempt',
  $$select (last_contact_at = date_trunc('minute', now() - interval '2 hours'))::text from public.leads where id = 'f5000000-0000-4000-8000-000000000001'$$, 'true');
select tests.expect_value('each attempt is kept with channel, outcome and who recorded it',
  $$select count(*)::text || '|' || string_agg(channel || ':' || outcome || ':' || recorded_role, ',' order by attempted_at)
      from public.lead_contact_attempts where lead_id = 'f5000000-0000-4000-8000-000000000001'$$,
  '3|email:reached:admissions,whatsapp:no_answer:admissions,phone:reached:admissions');
select tests.expect_value('activity shows the attempts and the status changes',
  $$select count(*) filter (where action_type = 'contact_attempt')::text || '|' || count(*) filter (where action_type = 'status_changed')::text
      from public.lead_activity_logs where lead_id = 'f5000000-0000-4000-8000-000000000001'$$, '3|2');
select tests.expect_denied('contact history cannot be edited', 'append-only|permission denied',
  $$update public.lead_contact_attempts set outcome = 'reached' where lead_id = 'f5000000-0000-4000-8000-000000000001'$$);
select tests.expect_denied('contact history cannot be deleted', 'append-only|permission denied',
  $$delete from public.lead_contact_attempts where lead_id = 'f5000000-0000-4000-8000-000000000001'$$);
-- Closing as lost needs a reason and clears the next action.
select tests.expect_denied('closing as lost needs a reason', 'reason this lead is lost',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000006', now(), 'phone', 'reached', null, 'lost')$$, array['22023']);
select tests.expect_ok('close as lost with a reason',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000006', now(), 'phone', 'reached', 'Chose another academy', 'lost')$$);
select tests.expect_value('lost: reason saved, next action and follow-up cleared',
  $$select status::text || '|' || lost_reason || '|' || (next_action is null and next_follow_up_at is null)::text from public.leads where id = 'f5000000-0000-4000-8000-000000000006'$$,
  'lost|Chose another academy|true');

-- Roles: only active staff who manage leads.
select tests.login('f4000000-0000-4000-8000-000000000003');
select tests.expect_denied('an academic manager cannot record contacts', 'Only active admissions staff',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000003', now(), 'phone', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$);
select tests.expect_value('an academic manager sees no contact history', $$select count(*)::text from public.lead_contact_attempts$$, '0');
select tests.login('f4000000-0000-4000-8000-000000000004');
select tests.expect_denied('finance cannot record contacts', 'Only active admissions staff',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000003', now(), 'phone', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$);
select tests.login('f4000000-0000-4000-8000-000000000005');
select tests.expect_denied('a suspended admissions account cannot record contacts', 'Only active admissions staff',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000003', now(), 'phone', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$);
reset role; select tests.logout();
select tests.login_as('anon');
select tests.expect_denied('anon cannot record contacts', 'permission denied',
  $$select public.record_lead_contact('f5000000-0000-4000-8000-000000000003', now(), 'phone', 'reached', null, null, 'Book a trial on Sunday', now() + interval '2 days')$$);
reset role; select tests.logout();

------------------------------------------------------------------------------
-- B. Duplicate links (D2)
------------------------------------------------------------------------------
select tests.login('f4000000-0000-4000-8000-000000000002');
select tests.expect_value('candidates show the evidence; the training applicant on the same phone is not offered',
  $$select string_agg(full_name || ':' || same_phone || ':' || same_name, ',' order by created_at) from public.lead_duplicate_candidates('f5000000-0000-4000-8000-000000000001')$$,
  'P4 Learner One:true:true,P4 Sibling:true:false');
select tests.expect_denied('linking needs explicit confirmation', 'Confirm',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'Same parent submitted twice', false)$$, array['22023']);
select tests.expect_denied('linking needs a meaningful reason', 'reason of at least 10',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'dup', true)$$, array['22023']);
select tests.expect_denied('a lead cannot be its own duplicate', 'itself',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001', 'Same parent submitted twice', true)$$, array['22023']);
select tests.expect_denied('a student lead and a training application cannot be linked', 'cannot be duplicates',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000004', 'f5000000-0000-4000-8000-000000000001', 'Same phone number as the student', true)$$, array['22023']);
select tests.expect_denied('an enrolled lead is never the duplicate', 'enrolled lead must stay',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000005', 'f5000000-0000-4000-8000-000000000001', 'Same family submitted again', true)$$, array['22023']);
select tests.expect_denied('duplicate links cannot be written directly', 'duplicate link action',
  $$update public.leads set duplicate_of = 'f5000000-0000-4000-8000-000000000001' where id = 'f5000000-0000-4000-8000-000000000002'$$);

select tests.expect_ok('link the second submission to the first',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'Same parent submitted the form twice in 3 minutes', true)$$);
select tests.expect_value('both records are kept with all fields; the link has a reason and an author',
  $$select count(*)::text || '|' || max(duplicate_reason) || '|' || (max(duplicate_marked_by::text) = 'f4000000-0000-4000-8000-000000000002')::text
      from public.leads where id in ('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002')$$,
  '2|Same parent submitted the form twice in 3 minutes|true');
select tests.expect_denied('no chains: a record cannot point to a duplicate', 'itself a duplicate',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000003', 'f5000000-0000-4000-8000-000000000002', 'Same family as the second form', true)$$, array['22023']);
select tests.expect_denied('no cycles: the primary cannot become a duplicate of its duplicate', 'already linked|itself a duplicate|must stay the primary',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', 'Reverse the earlier link', true)$$, array['22023']);
select tests.expect_denied('a primary with linked records cannot be linked elsewhere', 'must stay the primary',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000003', 'Sibling record is the same family', true)$$, array['22023']);

-- Unique counts: raw submissions unchanged, unique excludes the linked duplicate.
select tests.expect_value('raw submissions stay; unique leads exclude the linked duplicate',
  $$select (c ->> 'A1_submissions')::int - (c ->> 'A1_unique')::int || '|' || (c ->> 'A1_linked_duplicates')
      from (select public.lead_unique_counts((now() - interval '10 days')::date, now()::date) c) x$$, '1|1');
select tests.expect_value('A1 submissions equal dashboard_kpis A1 for the same period',
  $$select ((public.lead_unique_counts((now() - interval '10 days')::date, now()::date) ->> 'A1_submissions')
          = (public.dashboard_kpis((now() - interval '10 days')::date, now()::date) -> 'admissions' ->> 'A1_new_student_leads'))::text$$, 'true');

select tests.expect_ok('remove the link with a reason',
  $$select public.unmark_lead_duplicate('f5000000-0000-4000-8000-000000000002', 'Different learner: second child in the family')$$);
select tests.expect_value('after unlinking, the lead is independent again and both events are audited',
  $$select (select (duplicate_of is null and duplicate_reason is null)::text from public.leads where id = 'f5000000-0000-4000-8000-000000000002') || '|' ||
          (select string_agg(action, ',' order by id) from public.lead_duplicate_events where lead_id = 'f5000000-0000-4000-8000-000000000002')$$, 'true|linked,unlinked');
select tests.expect_value('both leads keep the link and unlink in their activity',
  $$select count(*)::text from public.lead_activity_logs where action_type in ('duplicate_linked', 'duplicate_unlinked')
      and lead_id in ('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002')$$, '4');
select tests.expect_denied('duplicate events cannot be deleted', 'append-only|permission denied',
  $$delete from public.lead_duplicate_events where lead_id = 'f5000000-0000-4000-8000-000000000002'$$);

select tests.login('f4000000-0000-4000-8000-000000000004');
select tests.expect_denied('finance cannot link duplicates', 'Only active admissions staff',
  $$select public.mark_lead_duplicate('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'Same parent submitted twice', true)$$);
select tests.expect_denied('finance cannot read unique counts', 'Only active admissions staff',
  $$select public.lead_unique_counts()$$);
select tests.expect_value('finance gets no candidates (leads policy applies)',
  $$select count(*)::text from public.lead_duplicate_candidates('f5000000-0000-4000-8000-000000000001')$$, '0');
reset role; select tests.logout();

rollback;

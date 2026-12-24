-- Phase 4B follow-up: contact and duplicate history records the real signed-in actor
-- and cannot be imitated, edited or deleted (migration 20261224130000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Installed shape.
select tests.expect_value('history trigger is on lead_activity_logs (insert, update, delete)',
  $$select count(*)::text from pg_trigger where tgrelid = 'public.lead_activity_logs'::regclass
     and tgname = 'lead_activity_logs_protect_crm_history' and tgenabled = 'O' and (tgtype & 28) = 28$$, '1');
select tests.expect_value('nobody can call the trigger function directly',
  $$select (has_function_privilege('anon', 'public.protect_lead_crm_activity()', 'execute')
        or has_function_privilege('authenticated', 'public.protect_lead_crm_activity()', 'execute'))::text$$, 'false');
select tests.expect_value('the history tables stay read-only for signed-in users',
  $$select (has_table_privilege('authenticated', 'public.lead_contact_attempts', 'insert')
        or has_table_privilege('authenticated', 'public.lead_duplicate_events', 'insert'))::text$$, 'false');

-- Fixtures.
insert into auth.users (id, email) values
  ('f6000000-0000-4000-8000-000000000001', 'p4h-admin@test.local'),
  ('f6000000-0000-4000-8000-000000000002', 'p4h-admissions@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f6000000-0000-4000-8000-000000000001', 'P4H Admin', 'p4h-admin@test.local', 'admin', 'active'),
  ('f6000000-0000-4000-8000-000000000002', 'P4H Admissions', 'p4h-admissions@test.local', 'admissions', 'active')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.leads (id, full_name, whatsapp, country, source, form_type, lead_type, status, created_at) values
  ('f7000000-0000-4000-8000-000000000001', 'P4H Learner', '+201000008801', 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '2 days'),
  ('f7000000-0000-4000-8000-000000000002', 'P4H Learner', '01000008801', 'Egypt', 'website', 'free_trial', 'student', 'new', now() - interval '1 day');

------------------------------------------------------------------------------
-- A. The real actions record the signed-in user
------------------------------------------------------------------------------
select tests.login('f6000000-0000-4000-8000-000000000002');
select tests.expect_ok('admissions records a contact attempt',
  $$select public.record_lead_contact('f7000000-0000-4000-8000-000000000001', now() - interval '1 hour', 'phone', 'reached', null, 'contacted', 'Send the trial times by WhatsApp', now() + interval '2 days')$$);
select tests.expect_ok('admissions links the duplicate',
  $$select public.mark_lead_duplicate('f7000000-0000-4000-8000-000000000002', 'f7000000-0000-4000-8000-000000000001', 'Same family, same number, sent twice', true)$$);
select tests.expect_ok('admissions removes the link again',
  $$select public.unmark_lead_duplicate('f7000000-0000-4000-8000-000000000002', 'Different learners in the same family')$$);
reset role; select tests.logout();

select tests.expect_value('contact attempt, duplicate events and their timeline rows all name the signed-in user',
  $$select (select string_agg(distinct recorded_by::text, ',') from public.lead_contact_attempts where lead_id = 'f7000000-0000-4000-8000-000000000001')
        || '|' || (select string_agg(distinct actor_id::text, ',') from public.lead_duplicate_events where lead_id = 'f7000000-0000-4000-8000-000000000002')
        || '|' || (select string_agg(distinct created_by::text, ',') from public.lead_activity_logs
                    where lead_id in ('f7000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000002')
                      and action_type in ('contact_attempt', 'duplicate_linked', 'duplicate_unlinked'))$$,
  'f6000000-0000-4000-8000-000000000002|f6000000-0000-4000-8000-000000000002|f6000000-0000-4000-8000-000000000002');
select tests.expect_value('one timeline row per lead for each action (1 contact, 2 linked, 2 unlinked)',
  $$select string_agg(action_type || '=' || n, ',' order by action_type) from (
      select action_type, count(*)::text n from public.lead_activity_logs
       where lead_id in ('f7000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000002')
         and action_type in ('contact_attempt', 'duplicate_linked', 'duplicate_unlinked') group by action_type) s$$,
  'contact_attempt=1,duplicate_linked=2,duplicate_unlinked=2');

------------------------------------------------------------------------------
-- B. The timeline rows cannot be imitated, edited or deleted
------------------------------------------------------------------------------
select tests.login('f6000000-0000-4000-8000-000000000001');
select tests.expect_denied('admin cannot add a contact entry in another person''s name', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'contact_attempt', 'Phone contact: reached.', 'f6000000-0000-4000-8000-000000000002')$$);
select tests.expect_denied('admin cannot add a contact entry in their own name without a contact attempt', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'contact_attempt', 'Phone contact: reached.', 'f6000000-0000-4000-8000-000000000001')$$);
select tests.expect_denied('admin cannot add a duplicate-link entry', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'duplicate_linked', 'Linked as a duplicate: forged', 'f6000000-0000-4000-8000-000000000001')$$);
select tests.expect_denied('admin cannot add an unlink entry with no author', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description)
    values ('f7000000-0000-4000-8000-000000000002', 'duplicate_unlinked', 'Duplicate link removed: forged')$$);
select tests.expect_denied('admin cannot change who recorded a contact entry', 'cannot be changed or deleted',
  $$update public.lead_activity_logs set created_by = 'f6000000-0000-4000-8000-000000000001'
     where lead_id = 'f7000000-0000-4000-8000-000000000001' and action_type = 'contact_attempt'$$);
select tests.expect_denied('admin cannot delete a duplicate-link entry', 'cannot be changed or deleted',
  $$delete from public.lead_activity_logs where lead_id = 'f7000000-0000-4000-8000-000000000002' and action_type = 'duplicate_linked'$$);
select tests.expect_ok('admin can still add an ordinary note (legacy behaviour unchanged)',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'note', 'Asked for weekend classes.', 'f6000000-0000-4000-8000-000000000001')$$);
select tests.expect_denied('an ordinary entry cannot be turned into a contact entry', 'recorded only by the contact and duplicate actions',
  $$update public.lead_activity_logs set action_type = 'contact_attempt'
     where lead_id = 'f7000000-0000-4000-8000-000000000001' and action_type = 'note'$$);
reset role; select tests.logout();

-- The user who did record a contact in this transaction gets no extra entry from it.
select tests.login('f6000000-0000-4000-8000-000000000002');
select tests.expect_denied('a real contact attempt backs exactly one timeline entry', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'contact_attempt', 'Phone contact: reached.', 'f6000000-0000-4000-8000-000000000002')$$);
select tests.expect_denied('a real duplicate link backs exactly one entry per lead (no second copy)', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000001', 'duplicate_linked', 'A duplicate record was linked to this lead: copy', 'f6000000-0000-4000-8000-000000000002')$$);
select tests.expect_denied('a two-row insert cannot slip a second copy in', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by) values
    ('f7000000-0000-4000-8000-000000000002', 'duplicate_unlinked', 'copy one', 'f6000000-0000-4000-8000-000000000002'),
    ('f7000000-0000-4000-8000-000000000002', 'duplicate_unlinked', 'copy two', 'f6000000-0000-4000-8000-000000000002')$$);
reset role; select tests.logout();

-- Replay: records from an earlier transaction (an earlier time) back no new entry.
insert into public.lead_contact_attempts (lead_id, attempted_at, channel, outcome, recorded_by, created_at)
  values ('f7000000-0000-4000-8000-000000000002', now() - interval '2 hours', 'phone', 'reached', 'f6000000-0000-4000-8000-000000000002', now() - interval '1 hour');
insert into public.lead_duplicate_events (lead_id, primary_lead_id, action, reason, actor_id, actor_role, created_at)
  values ('f7000000-0000-4000-8000-000000000002', 'f7000000-0000-4000-8000-000000000001', 'linked', 'Earlier link, replay test', 'f6000000-0000-4000-8000-000000000002', 'admissions', now() - interval '1 hour');
select tests.login('f6000000-0000-4000-8000-000000000002');
select tests.expect_denied('an earlier contact attempt cannot be replayed into a new entry', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000002', 'contact_attempt', 'Phone contact: reached.', 'f6000000-0000-4000-8000-000000000002')$$);
select tests.expect_denied('an earlier duplicate link cannot be replayed into a new entry', 'recorded only by the contact and duplicate actions',
  $$insert into public.lead_activity_logs (lead_id, action_type, description, created_by)
    values ('f7000000-0000-4000-8000-000000000002', 'duplicate_linked', 'Linked as a duplicate: replay', 'f6000000-0000-4000-8000-000000000002')$$);
select tests.expect_denied('an entry cannot be moved to another lead', 'cannot be changed or deleted',
  $$update public.lead_activity_logs set lead_id = 'f7000000-0000-4000-8000-000000000002'
     where lead_id = 'f7000000-0000-4000-8000-000000000001' and action_type = 'contact_attempt'$$);
select tests.expect_denied('admissions cannot delete its own contact entry', 'cannot be changed or deleted',
  $$delete from public.lead_activity_logs where lead_id = 'f7000000-0000-4000-8000-000000000001' and action_type = 'contact_attempt'$$);
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anon cannot write history entries', '.',
  $$insert into public.lead_activity_logs (lead_id, action_type, description)
    values ('f7000000-0000-4000-8000-000000000001', 'contact_attempt', 'forged')$$);
reset role; select tests.logout();

select tests.expect_value('history is unchanged after the refused attempts',
  $$select count(*)::text from public.lead_activity_logs
     where lead_id in ('f7000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000002')
       and action_type in ('contact_attempt', 'duplicate_linked', 'duplicate_unlinked')$$, '5');

-- Trusted server context (service role, migrations) is not restricted.
select tests.expect_ok('the trusted server context can still write a history entry',
  $$insert into public.lead_activity_logs (lead_id, action_type, description)
    values ('f7000000-0000-4000-8000-000000000001', 'contact_attempt', 'Imported by the server.')$$);

rollback;

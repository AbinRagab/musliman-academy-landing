-- Checks after upgrading a database with existing (origin/main era) records to
-- the Academy Operations schema. Run by scripts/test-academy-upgrade.mjs; rolled back.
\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

select tests.expect_value('existing rows are all still there',
  $$select (select count(*) from public.leads where id::text like 'c3%') || '|' || (select count(*) from public.students where id::text like 'c4%') || '|' ||
      (select count(*) from public.classes where id::text like 'c6%') || '|' || (select count(*) from public.free_trials where id::text like 'c7%') || '|' ||
      (select count(*) from public.attendance) || '|' || (select count(*) from public.payments) || '|' || (select count(*) from public.payment_session_usage)$$,
  '4|2|9|5|2|1|2');

select tests.expect_value('every existing class got a start instant and stays at version 1, with updated_at untouched',
  $$select bool_and(starts_at is not null)::text || '|' || bool_and(version = 1)::text || '|' || bool_and(updated_at = '2026-01-01 10:00+00')::text
    from public.classes where id::text like 'c6%'$$,
  'true|true|true');

select tests.expect_value('start instants follow the stored local time and zone',
  $$select (starts_at = ((current_date - 21) + time '16:00') at time zone 'Africa/Cairo')::text from public.classes where id = 'c6000000-0000-4000-8000-000000000001'$$,
  'true');

select tests.expect_value('history gets no retroactive teacher earnings or package deductions',
  $$select (select count(*) from public.teacher_earning_entries) || '|' || (select count(*) from public.payment_session_usage) || '|' ||
      (select sessions_remaining from public.payments where id = 'c8000000-0000-4000-8000-000000000001')$$,
  '0|2|6');

select tests.expect_value('completing an old, still-open class later does not price or deduct it either',
  $$with done as (update public.classes set status = 'completed' where id = 'c6000000-0000-4000-8000-000000000004' returning id)
    select (select count(*) from done) || '|' || (select count(*) from public.teacher_earning_entries) || '|' || (select count(*) from public.payment_session_usage)$$,
  '1|0|2');

select tests.expect_value('internal teacher notes moved off the student-readable row, content kept',
  $$select coalesce(c.teacher_notes, 'none') || '|' || n.note from public.classes c join public.class_internal_notes n on n.class_id = c.id
    where c.id = 'c6000000-0000-4000-8000-000000000001'$$,
  'none|Parent asked for more homework');

select tests.expect_value('the one unambiguous legacy trial is linked to its calendar row',
  $$select ft.class_id::text || '|' || c.session_type || '|' || c.lead_id::text from public.free_trials ft join public.classes c on c.id = ft.class_id
    where ft.id = 'c7000000-0000-4000-8000-000000000002'$$,
  'c6000000-0000-4000-8000-000000000011|trial|c3000000-0000-4000-8000-000000000002');

select tests.expect_value('ambiguous and missing trial rows are not guessed',
  $$select count(*)::text from public.free_trials where id in ('c7000000-0000-4000-8000-000000000003', 'c7000000-0000-4000-8000-000000000004', 'c7000000-0000-4000-8000-000000000005') and class_id is null$$,
  '3');

select tests.expect_value('legacy trial text and statuses are unchanged',
  $$select string_agg(status::text || ':' || coalesce(teacher_feedback, '-'), ',' order by id) from public.free_trials where id::text like 'c7%'$$,
  'converted:Strong reader,scheduled:Prep: knows Qaidah,scheduled:-,rescheduled:-,completed:Good engagement');

select tests.expect_value('the legacy non-academy notification is untouched',
  $$select status || '|' || attempt_count || '|' || coalesce(dedupe_key, 'none') from public.notification_events where id = 'c9000000-0000-4000-8000-000000000001'$$,
  'pending|0|none');

select tests.login('c1000000-0000-4000-8000-000000000001');
select tests.expect_value('reconciliation reports what needs manual review',
  $$select ((r -> 'trials_without_session') @> '[{"trial_id": "c7000000-0000-4000-8000-000000000003"}, {"trial_id": "c7000000-0000-4000-8000-000000000004"}, {"trial_id": "c7000000-0000-4000-8000-000000000005"}]'::jsonb)::text || '|' ||
      ((r -> 'unlinked_trial_like_classes') @> '[{"class_id": "c6000000-0000-4000-8000-000000000012"}, {"class_id": "c6000000-0000-4000-8000-000000000013"}]'::jsonb)::text || '|' ||
      ((r -> 'leads_with_several_students') @> '[{"lead_id": "c3000000-0000-4000-8000-000000000001"}]'::jsonb)::text || '|' ||
      ((r -> 'superseded_rescheduled_occurrences') @> '[{"class_id": "c6000000-0000-4000-8000-000000000006"}]'::jsonb)::text || '|' ||
      ((r -> 'teachers_with_legacy_hourly_rate_only') @> '[{"teacher_id": "c2000000-0000-4000-8000-000000000002"}]'::jsonb)::text
    from public.academy_reconciliation_report() r$$,
  'true|true|true|true|true');
select tests.expect_value('staff can open a historical session; it is marked as before the cut-over',
  $$select (d -> 'session' ->> 'legacy') || '|' || (d -> 'session' ->> 'lesson_covered') || '|' || jsonb_array_length(d -> 'attendance')
    from public.get_session_detail('c6000000-0000-4000-8000-000000000001') d$$,
  'true|Surah Al-Fatiha|1');
select tests.expect_value('the linked legacy trial appears on its lead record',
  $$select (t ->> 'stage') || '|' || (t ->> 'manual_status') from jsonb_array_elements(public.get_lead_operations('c3000000-0000-4000-8000-000000000002') -> 'trials') t$$,
  'scheduled|not_shared');
reset role; select tests.logout();

select tests.login('c1000000-0000-4000-8000-000000000004');
select tests.expect_value('the family still sees its classes, payments and balance',
  $$select (select count(*) from public.classes) || '|' || (select count(*) from public.payments) || '|' ||
      (select (x ->> 'remaining_sessions') from jsonb_array_elements(public.get_my_learners_overview()) x where x ->> 'student_id' = 'c4000000-0000-4000-8000-000000000001')$$,
  '6|1|6');
reset role; select tests.logout();

rollback;

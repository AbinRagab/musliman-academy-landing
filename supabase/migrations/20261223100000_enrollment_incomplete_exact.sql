-- Phase 3 (audit 1C-L1): exact enrollment-setup list.
--
-- academy_ops_overview() listed "Enrollment setup still incomplete" by taking the 100 most recently
-- enrolled students first and filtering afterwards, so incomplete students further back were never
-- shown and there was no exact count. This migration:
--   1. adds academy_enrollment_missing(student): the same five checks as before, in one place;
--   2. adds academy_enrollment_incomplete(limit, offset): filters first, exact total, stable order
--      (newest enrolment first, then id), pages of 1-100 rows for "Show more";
--   3. replaces academy_ops_overview() with an identical body except the enrollment block, which now
--      returns the first 100 incomplete students plus enrollment_incomplete_total.
--
-- Access is unchanged: the list needs academy_can_enroll() (super_admin, admin, admissions,
-- academic_manager), as before. No table, policy or data changes.

create or replace function public.academy_enrollment_missing(p_student_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select array_remove(array[
    case when s.assigned_teacher_id is null then 'teacher' end,
    case when not exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active') then 'schedule' end,
    case when public.academy_link_status(coalesce(s.meeting_link, (select cs.meeting_link from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active' limit 1))) <> 'ready' then 'meeting_link' end,
    case when not exists (select 1 from public.payments p where p.student_id = s.id) then 'payment' end,
    case when s.profile_id is null then 'dashboard_access' end
  ], null)
  from public.students s
  where s.id = p_student_id;
$$;

revoke all on function public.academy_enrollment_missing(uuid) from public, anon, authenticated;

create or replace function public.academy_enrollment_incomplete(p_limit integer default 25, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_result jsonb;
begin
  if not public.academy_can_enroll() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  with incomplete as (
    select s.id, s.student_name, s.lead_id, s.enrolled_at, public.academy_enrollment_missing(s.id) as missing
    from public.students s
    where s.enrolled_at is not null and coalesce(s.status, 'active') in ('active', 'pending_start')
  ), filtered as (
    select * from incomplete where cardinality(missing) > 0
  ), page as (
    select * from filtered order by enrolled_at desc, id limit v_limit offset v_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'limit', v_limit,
    'offset', v_offset,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('student_id', id, 'student_name', student_name, 'lead_id', lead_id, 'missing', to_jsonb(missing))
      order by enrolled_at desc, id) from page), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.academy_enrollment_incomplete(integer, integer) from public, anon;
grant execute on function public.academy_enrollment_incomplete(integer, integer) to authenticated;

create or replace function public.academy_ops_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb := '{}'::jsonb;
  v_today date := (now() at time zone 'Africa/Cairo')::date;
  v_enrollment jsonb;
begin
  if not public.academy_can_view_operations() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  if public.academy_can_manage_trials() then
    v_result := v_result || jsonb_build_object(
      'new_leads', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('lead_id', l.id, 'full_name', l.full_name, 'program', coalesce(p.name, l.program_name), 'created_at', l.created_at,
          'owner', (select full_name from public.profiles where id = l.assigned_to), 'country', l.country) as x
        from public.leads l left join public.programs p on p.id = l.program_id
        where l.status = 'new' and coalesce(l.lead_type, 'student') = 'student'
        order by l.created_at desc limit 25) q), '[]'::jsonb),
      'unassigned_leads', (select count(*) from public.leads l where l.assigned_to is null and l.status in ('new', 'contacted') and coalesce(l.lead_type, 'student') = 'student'),
      'upcoming_trials', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'trial_id', ft.id, 'lead_id', c.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at,
          'timezone', c.timezone, 'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'link_status', public.academy_link_status(c.meeting_link), 'invitation_status', public.academy_invitation_status(c.id),
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c join public.free_trials ft on ft.class_id = c.id left join public.leads l on l.id = c.lead_id
        where c.session_type = 'trial' and c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now()
          and c.starts_at < now() + interval '7 days'
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'failed_invitations', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('event_id', e.id, 'class_id', e.related_entity_id, 'event_type', e.event_type, 'recipient', e.recipient_role,
          'last_error', e.last_error, 'learner', (select learner_name from public.academy_learner_contact(e.related_entity_id)), 'failed_at', e.processed_at) as x
        from public.notification_events e join public.classes c on c.id = e.related_entity_id
        where e.event_type like 'academy.%' and e.status = 'failed' and c.status in ('scheduled', 'rescheduled', 'live')
        order by e.processed_at desc nulls last limit 50) q), '[]'::jsonb),
      'trials_missing_email', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'lead_id', c.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c join public.leads l on l.id = c.lead_id
        where c.session_type = 'trial' and c.status in ('scheduled', 'rescheduled') and c.starts_at > now() and nullif(btrim(coalesce(l.email, '')), '') is null
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'whatsapp_updates_needed', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'lead_id', c.lead_id, 'learner', (select learner_name from public.academy_learner_contact(c.id)),
          'starts_at', c.starts_at, 'timezone', public.academy_learner_timezone(c.id),
          'last_shared_starts_at', (select d.shared_starts_at from public.session_manual_deliveries d where d.class_id = c.id order by d.recorded_at desc limit 1),
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c
        where c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now()
          and exists (select 1 from public.session_manual_deliveries d where d.class_id = c.id)
          and public.academy_manual_delivery_status(c.id) in ('needs_update', 'cancelled_after_share')
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'awaiting_feedback', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'trial_id', ft.id, 'lead_id', ft.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(ft.teacher_id)), 'outcome_recorded', c.status not in ('scheduled', 'rescheduled', 'live')) as x
        from public.free_trials ft join public.classes c on c.id = ft.class_id left join public.leads l on l.id = ft.lead_id
        where ft.feedback_submitted_at is null and ft.status in ('scheduled', 'rescheduled', 'completed')
          and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) < now()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'awaiting_decision', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('trial_id', ft.id, 'class_id', ft.class_id, 'lead_id', ft.lead_id, 'learner', l.full_name,
          'recommendation', ft.recommendation, 'family_decision', ft.family_decision, 'follow_up_at', ft.follow_up_at,
          'owner', (select full_name from public.profiles where id = coalesce(ft.follow_up_owner_id, l.assigned_to)),
          'teacher', (select teacher_name from public.academy_teacher_contact(ft.teacher_id))) as x
        from public.free_trials ft join public.leads l on l.id = ft.lead_id
        where ft.status = 'completed' and l.converted_student_id is null
          and coalesce(ft.family_decision, 'awaiting_decision') in ('awaiting_decision', 'follow_up_required')
        order by coalesce(ft.follow_up_at, ft.updated_at) limit 50) q), '[]'::jsonb),
      'no_shows_to_rebook', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('trial_id', ft.id, 'class_id', ft.class_id, 'lead_id', ft.lead_id, 'learner', l.full_name, 'trial_date', ft.trial_date) as x
        from public.free_trials ft join public.leads l on l.id = ft.lead_id
        where ft.status = 'no_show' and l.converted_student_id is null and l.status <> 'lost'
          and not exists (select 1 from public.free_trials f2 where f2.lead_id = ft.lead_id and f2.created_at > ft.created_at)
        order by ft.updated_at desc limit 50) q), '[]'::jsonb)
    );
  end if;

  if public.academy_can_enroll() then
    -- 1C-L1: filter first, then limit; the exact total comes with the first page.
    v_enrollment := public.academy_enrollment_incomplete(100, 0);
    v_result := v_result || jsonb_build_object(
      'enrollment_incomplete', v_enrollment -> 'rows',
      'enrollment_incomplete_total', (v_enrollment ->> 'total')::integer
    );
  end if;

  if public.academy_can_manage_classes() then
    v_result := v_result || jsonb_build_object(
      'sessions_today', (select count(*) from public.classes c where (c.starts_at at time zone 'Africa/Cairo')::date = v_today and c.status <> 'cancelled'),
      'outcomes_missing', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'session_type', c.session_type, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30) + 60) < now()
          and c.class_date >= public.academy_cutover_date()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'reports_overdue', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.session_type = 'regular' and c.status = 'completed' and c.report_submitted_at is null
          and c.starts_at < now() - interval '24 hours' and c.class_date >= public.academy_cutover_date()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'links_missing', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'session_type', c.session_type, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'link_status', public.academy_link_status(c.meeting_link), 'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.status in ('scheduled', 'rescheduled') and c.starts_at between now() and now() + interval '7 days'
          and public.academy_link_status(c.meeting_link) <> 'ready'
        order by c.starts_at limit 50) q), '[]'::jsonb)
    );
  end if;

  if public.academy_can_manage_finance() then
    v_result := v_result || jsonb_build_object(
      'payments_due', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('payment_id', p.id, 'student_id', p.student_id, 'student_name', s.student_name, 'amount', p.amount, 'currency', p.currency,
          'status', p.status, 'next_due_date', p.next_due_date) as x
        from public.payments p join public.students s on s.id = p.student_id
        where p.status in ('pending', 'overdue') and (p.next_due_date is null or p.next_due_date <= v_today + 7)
        order by p.next_due_date nulls first limit 50) q), '[]'::jsonb),
      'low_balances', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('student_id', s.id, 'student_name', s.student_name,
          'remaining', coalesce((select sum(p.sessions_remaining) from public.payments p where p.student_id = s.id and p.status = 'paid'), 0)) as x
        from public.students s
        where coalesce(s.status, 'active') = 'active'
          and coalesce((select sum(p.sessions_remaining) from public.payments p where p.student_id = s.id and p.status = 'paid'), 0) <= 2
          and exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active')
        order by 1 limit 50) q), '[]'::jsonb),
      'sessions_without_package', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'student_name', (select student_name from public.students where id = c.student_id),
          'starts_at', c.starts_at, 'package_status', c.package_status) as x
        from public.classes c where c.package_status in ('no_package', 'review_required', 'blocked')
        order by c.starts_at desc limit 50) q), '[]'::jsonb),
      'missing_rates', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('teacher_id', e.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(e.teacher_id)),
          'rows', count(*), 'earliest', min(e.session_date)) as x
        from public.teacher_earning_entries e where e.flag = 'missing_rate' and e.approved_statement_id is null
        group by e.teacher_id) q), '[]'::jsonb),
      'policy_required_rows', (select count(*) from public.teacher_earning_entries e where e.flag = 'policy_required' and e.approved_statement_id is null),
      'hours_awaiting_review', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('teacher_id', e.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(e.teacher_id)),
          'period_month', e.period_month, 'payable_minutes', sum(coalesce(e.payable_minutes, 0)), 'rows', count(*)) as x
        from public.teacher_earning_entries e
        where e.approved_statement_id is null and e.settlement = 'statement'
        group by e.teacher_id, e.period_month order by e.period_month, 1 limit 50) q), '[]'::jsonb),
      'statements_awaiting', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('statement_id', st.id, 'teacher_id', st.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(st.teacher_id)),
          'period_month', st.period_month, 'status', st.status, 'totals', public.academy_statement_totals(st.id)) as x
        from public.teacher_pay_statements st where st.status in ('in_review', 'approved')
        order by st.period_month, st.status limit 50) q), '[]'::jsonb)
    );
  end if;

  return v_result;
end;
$$;

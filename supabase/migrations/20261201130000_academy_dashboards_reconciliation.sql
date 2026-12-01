-- Academy operations, step 5: read models for the dashboards, the
-- historical-data cut-over, and reconciliation.
--
-- * Sessions dated before the cut-over (the day this migration runs) are never
--   priced or deducted automatically: history is not inferred from dates.
-- * Legacy trials are linked to their legacy calendar row only when exactly one
--   candidate matches on both sides; everything else is listed by
--   academy_reconciliation_report() for manual review.
-- Requires 20261201120000_academy_attendance_billing_payroll.sql.

-- Full administrators only (finance and admissions previously passed is_admin()).
create or replace function public.set_academy_setting(p_key text, p_value jsonb)
returns public.academy_settings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_setting public.academy_settings;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators can update academy settings.';
  end if;
  insert into public.academy_settings(key, value, updated_by, updated_at)
  values (p_key, coalesce(p_value, '{}'::jsonb), auth.uid(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  returning * into v_setting;
  return v_setting;
end;
$$;

insert into public.academy_settings (key, value)
values ('academy_operations_cutover', jsonb_build_object('date', to_char((now() at time zone 'Africa/Cairo')::date, 'YYYY-MM-DD')))
on conflict (key) do nothing;

create or replace function public.academy_cutover_date()
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select (value ->> 'date')::date from public.academy_settings where key = 'academy_operations_cutover'), date '1900-01-01');
$$;

create or replace function public.academy_sync_session_finance(p_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_date date;
begin
  select class_date into v_date from public.classes where id = p_class_id;
  if v_date is null or v_date < public.academy_cutover_date() then
    return;
  end if;
  v_ops := public.academy_ops_enter();
  perform public.academy_sync_package_usage(p_class_id);
  perform public.academy_sync_teacher_earning(p_class_id);
  perform public.academy_ops_exit(v_ops);
end;
$$;

-- ---------------------------------------------------------------------------
-- Shared computed facts
-- ---------------------------------------------------------------------------

create or replace function public.academy_link_status(p_link text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when nullif(btrim(coalesce(p_link, '')), '') is null then 'missing'
    when public.is_allowed_meeting_url(p_link) then 'ready' else 'needs_review' end;
$$;

-- no_email | not_queued | pending | processing | sent | failed | cancelled
create or replace function public.academy_invitation_status(p_class_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_status text;
  v_email text;
begin
  select e.status into v_status from public.notification_events e
  where e.related_entity_id = p_class_id and e.event_type = 'academy.trial_invitation'
  order by (e.status <> 'cancelled') desc, e.created_at desc limit 1;
  if v_status is not null and v_status <> 'cancelled' then
    return v_status;
  end if;
  select email into v_email from public.academy_learner_contact(p_class_id);
  if v_email is null then
    return 'no_email';
  end if;
  return coalesce(v_status, 'not_queued');
end;
$$;

create or replace function public.academy_student_account_status(p_student_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
  v_email text;
begin
  select * into v_student from public.students where id = p_student_id;
  if v_student.profile_id is not null then
    return coalesce((select case when status = 'active' then 'linked' else 'linked_' || status::text end from public.profiles where id = v_student.profile_id), 'linked');
  end if;
  v_email := lower(coalesce(
    case when coalesce(v_student.learner_type, 'child') = 'adult' then v_student.email end,
    (select g.email from public.guardians g where g.id = v_student.guardian_id),
    v_student.email));
  if v_email is null then
    return 'no_email';
  end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then
    return 'account_exists_unlinked';
  end if;
  return 'no_account';
end;
$$;

-- ---------------------------------------------------------------------------
-- Session detail (staff)
-- ---------------------------------------------------------------------------
create or replace function public.get_session_detail(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_trial public.free_trials%rowtype;
  v_can_trials boolean := public.academy_can_manage_trials();
  v_can_classes boolean := public.academy_can_manage_classes();
  v_can_finance boolean := public.academy_can_manage_finance();
  v_learner record;
  v_window record;
begin
  if not public.academy_can_view_operations() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;
  if v_class.session_type = 'regular' and not (v_can_classes or v_can_finance) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_trial from public.free_trials where class_id = v_class.id;
  select * into v_learner from public.academy_learner_contact(v_class.id);
  select * into v_window from public.academy_join_window(v_class);

  return jsonb_build_object(
    'session', jsonb_build_object(
      'id', v_class.id, 'session_type', v_class.session_type, 'status', v_class.status, 'version', v_class.version,
      'class_date', v_class.class_date, 'start_time', v_class.start_time, 'timezone', v_class.timezone, 'starts_at', v_class.starts_at,
      'duration_minutes', v_class.duration_minutes, 'program', (select name from public.programs where id = v_class.program_id),
      'program_id', v_class.program_id, 'teacher_id', v_class.teacher_id,
      'teacher_name', (select teacher_name from public.academy_teacher_contact(v_class.teacher_id)),
      'teacher_timezone', (select timezone from public.teachers where id = v_class.teacher_id),
      'learner_name', v_learner.learner_name, 'learner_email_on_file', v_learner.email is not null,
      'lead_id', v_class.lead_id, 'student_id', v_class.student_id,
      'link_status', public.academy_link_status(v_class.meeting_link),
      'meeting_link', case when v_can_trials or v_can_classes then v_class.meeting_link end,
      'join_opens_at', v_window.opens_at, 'join_closes_at', v_window.closes_at,
      'cancellation_kind', v_class.cancellation_kind, 'cancellation_reason', v_class.cancellation_reason,
      'reschedule_reason', v_class.reschedule_reason,
      'completed_minutes', v_class.completed_minutes, 'payable_minutes_override', v_class.payable_minutes_override,
      'outcome_recorded_at', v_class.outcome_recorded_at, 'outcome_note', v_class.outcome_note,
      'lesson_covered', v_class.lesson_covered, 'progress_note', v_class.progress_note, 'homework', v_class.homework,
      'next_lesson_plan', v_class.next_lesson_plan, 'student_summary', v_class.student_summary,
      'report_submitted_at', v_class.report_submitted_at, 'package_status', v_class.package_status,
      'internal_note', case when v_can_classes then (select note from public.class_internal_notes where class_id = v_class.id) end,
      'legacy', v_class.class_date < public.academy_cutover_date()
    ),
    'trial', case when v_trial.id is null then null else jsonb_build_object(
      'id', v_trial.id, 'status', v_trial.status, 'teacher_id', v_trial.teacher_id,
      'preparation_notes', v_trial.preparation_notes,
      'recitation_level', v_trial.recitation_level, 'tajweed_level', v_trial.tajweed_level, 'arabic_level', v_trial.arabic_level,
      'engagement', v_trial.engagement, 'recommended_level', v_trial.recommended_level,
      'recommended_program', (select name from public.programs where id = v_trial.recommended_program_id),
      'recommendation', v_trial.recommendation, 'session_notes', v_trial.session_notes,
      'feedback_submitted_at', v_trial.feedback_submitted_at,
      'family_decision', v_trial.family_decision, 'decline_reason', v_trial.decline_reason, 'decision_note', v_trial.decision_note,
      'decision_recorded_at', v_trial.decision_recorded_at, 'follow_up_at', v_trial.follow_up_at,
      'follow_up_owner', (select full_name from public.profiles where id = v_trial.follow_up_owner_id),
      'student_id', v_trial.student_id
    ) end,
    'invitation_status', case when v_class.session_type = 'trial' then public.academy_invitation_status(v_class.id) end,
    'manual_status', public.academy_manual_delivery_status(v_class.id),
    'manual_deliveries', public.academy_manual_deliveries_json(v_class.id),
    'student_account_status', case when v_class.student_id is not null then public.academy_student_account_status(v_class.student_id) end,
    'notifications', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'event_type', e.event_type, 'recipient', e.recipient_role, 'status', e.status, 'version', e.session_version,
        'scheduled_for', e.scheduled_for, 'sent_at', e.sent_at, 'attempt_count', e.attempt_count, 'max_attempts', e.max_attempts,
        'next_attempt_at', e.next_attempt_at, 'last_error', e.last_error, 'cancel_reason', e.cancel_reason,
        'offset_minutes', e.metadata -> 'offset_minutes'
      ) order by coalesce(e.scheduled_for, e.created_at))
      from public.notification_events e where e.related_entity_id = v_class.id and e.event_type like 'academy.%'
    ), '[]'::jsonb),
    'joins', coalesce((
      select jsonb_agg(jsonb_build_object('role', j.participant_role, 'via', j.via, 'clicked_at', j.clicked_at, 'version', j.class_version)
        order by j.clicked_at)
      from public.session_join_events j where j.class_id = v_class.id
    ), '[]'::jsonb),
    'attendance', coalesce((
      select jsonb_agg(jsonb_build_object('status', a.status, 'marked_at', a.marked_at, 'marked_by', (select full_name from public.profiles where id = a.marked_by),
        'review', a.admin_review_status, 'note', a.notes))
      from public.attendance a where a.class_id = v_class.id
    ), '[]'::jsonb),
    'teacher_checkin', (
      select jsonb_build_object('joined_at', t.joined_at, 'started_at', t.started_at, 'ended_at', t.ended_at, 'status', t.status, 'late_minutes', t.late_minutes)
      from public.teacher_session_checkins t where t.class_id = v_class.id and t.teacher_id = v_class.teacher_id
    ),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('event_type', h.event_type, 'old', h.old_values, 'new', h.new_values, 'reason', h.reason,
        'actor', (select full_name from public.profiles where id = h.actor_id), 'created_at', h.created_at) order by h.created_at)
      from public.class_occurrence_events h where h.class_id = v_class.id
    ), '[]'::jsonb),
    'package_usage', case when v_can_finance or v_can_classes then coalesce((
      select jsonb_agg(jsonb_build_object('payment_id', u.payment_id, 'reason', u.reason, 'created_at', u.created_at,
        'reversed_at', u.reversed_at, 'reversal_reason', u.reversal_reason, 'sessions_remaining', p.sessions_remaining) order by u.created_at)
      from public.payment_session_usage u join public.payments p on p.id = u.payment_id where u.class_id = v_class.id
    ), '[]'::jsonb) end,
    'earning', case when v_can_finance then (
      select jsonb_build_object('outcome', e.outcome, 'payable_minutes', e.payable_minutes, 'hourly_rate', e.hourly_rate,
        'currency', e.currency, 'amount', e.amount, 'flag', e.flag, 'settlement', e.settlement,
        'approved_amount', e.approved_amount, 'approved_statement_id', e.approved_statement_id)
      from public.teacher_earning_entries e where e.class_id = v_class.id
    ) end,
    'can', jsonb_build_object(
      'change', case when v_class.session_type = 'trial' then v_can_trials or v_can_classes else v_can_classes end,
      'correct_outcome', v_can_classes or (v_class.session_type = 'trial' and v_can_trials),
      'see_finance', v_can_finance
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Lead record: trials, invitation and decision state
-- ---------------------------------------------------------------------------
create or replace function public.get_lead_operations(p_lead_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead public.leads%rowtype;
begin
  if not (public.academy_can_manage_trials() or public.academy_can_enroll()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_lead from public.leads where id = p_lead_id;
  if v_lead.id is null then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'lead_id', v_lead.id,
    'email', v_lead.email,
    'converted_student_id', v_lead.converted_student_id,
    'student_account_status', case when v_lead.converted_student_id is not null then public.academy_student_account_status(v_lead.converted_student_id) end,
    'follow_up_owner', (select full_name from public.profiles where id = v_lead.assigned_to),
    'trials', coalesce((
      select jsonb_agg(jsonb_build_object(
        'trial_id', ft.id, 'class_id', ft.class_id, 'status', ft.status,
        'starts_at', c.starts_at, 'timezone', coalesce(c.timezone, ft.timezone), 'duration_minutes', coalesce(c.duration_minutes, ft.duration_minutes),
        'trial_date', ft.trial_date, 'trial_time', ft.trial_time,
        'teacher_id', ft.teacher_id, 'teacher_name', (select teacher_name from public.academy_teacher_contact(ft.teacher_id)),
        'program', (select name from public.programs where id = ft.program_id),
        'class_status', c.status, 'link_status', public.academy_link_status(coalesce(c.meeting_link, ft.meeting_link)),
        'invitation_status', case when c.id is not null then public.academy_invitation_status(c.id) end,
        -- Manual (WhatsApp) delivery, separate from email delivery.
        'manual_status', case when c.id is not null then public.academy_manual_delivery_status(c.id) end,
        'manual_last_shared', (select jsonb_build_object('recorded_at', d.recorded_at, 'recorded_by', (select full_name from public.profiles where id = d.recorded_by),
            'shared_starts_at', d.shared_starts_at, 'shared_timezone', d.shared_timezone, 'class_version', d.class_version)
          from public.session_manual_deliveries d where d.class_id = c.id order by d.recorded_at desc limit 1),
        'learner_joined', exists (select 1 from public.session_join_events j where j.class_id = c.id and j.participant_role = 'learner'),
        'feedback_submitted_at', ft.feedback_submitted_at, 'recommendation', ft.recommendation,
        'recommended_level', ft.recommended_level,
        'family_decision', ft.family_decision, 'decline_reason', ft.decline_reason, 'decision_note', ft.decision_note,
        'follow_up_at', ft.follow_up_at, 'preparation_notes', ft.preparation_notes,
        'stage', case
          when ft.status = 'converted' then 'enrolled'
          when ft.status = 'cancelled' then 'cancelled'
          when ft.status = 'no_show' then 'no_show'
          when ft.status in ('scheduled', 'rescheduled') and c.id is not null and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) < now() then 'feedback_due'
          when ft.status in ('scheduled', 'rescheduled') then 'scheduled'
          when ft.feedback_submitted_at is null then 'feedback_due'
          when ft.family_decision = 'declined' then 'declined'
          when ft.family_decision = 'follow_up_required' then 'follow_up'
          else 'awaiting_decision'
        end
      ) order by ft.created_at desc)
      from public.free_trials ft left join public.classes c on c.id = ft.class_id
      where ft.lead_id = v_lead.id
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- "My sessions" for teachers and students/guardians
-- ---------------------------------------------------------------------------
create or replace function public.list_my_academy_sessions(p_from timestamptz, p_to timestamptz)
returns table (
  class_id uuid, session_type text, my_role text, starts_at timestamptz, timezone text, duration_minutes integer, status text,
  program text, teacher_name text, learner_name text, student_id uuid, trial_id uuid,
  link_status text, join_opens_at timestamptz, join_closes_at timestamptz,
  outcome_recorded boolean, report_submitted boolean, feedback_submitted boolean,
  student_summary text, homework text, progress_note text, preparation_notes text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_teacher_id uuid := public.current_teacher_id();
begin
  if p_to - p_from > interval '120 days' then
    raise exception 'Ask for at most 120 days.' using errcode = '22023';
  end if;
  return query
    select c.id, c.session_type,
      case when v_teacher_id is not null and c.teacher_id = v_teacher_id then 'teacher' else 'learner' end,
      c.starts_at, c.timezone, coalesce(c.duration_minutes, 30), c.status::text,
      pr.name, (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
      coalesce(s.student_name, l.full_name), c.student_id, ft.id,
      public.academy_link_status(c.meeting_link), w.opens_at, w.closes_at,
      c.status in ('completed', 'student_absent', 'teacher_absent'),
      c.report_submitted_at is not null,
      ft.feedback_submitted_at is not null,
      c.student_summary, c.homework, c.progress_note,
      case when v_teacher_id is not null and c.teacher_id = v_teacher_id then ft.preparation_notes end
    from public.classes c
    left join public.programs pr on pr.id = c.program_id
    left join public.students s on s.id = c.student_id
    left join public.leads l on l.id = c.lead_id
    left join public.free_trials ft on ft.class_id = c.id
    cross join lateral public.academy_join_window(c) w
    where c.starts_at >= p_from and c.starts_at < p_to
      and (
        (v_teacher_id is not null and c.teacher_id = v_teacher_id)
        or exists (select 1 from public.students s2 where s2.id = c.student_id and s2.profile_id = auth.uid())
      )
    order by c.starts_at;
end;
$$;

-- Student/guardian home: each linked learner's next session, balance and next due date.
create or replace function public.get_my_learners_overview()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'student_id', s.id,
    'student_name', s.student_name,
    'program', (select name from public.programs where id = s.program_id),
    'teacher_name', (select teacher_name from public.academy_teacher_contact(s.assigned_teacher_id)),
    'timezone', s.timezone,
    'next_session', (
      select jsonb_build_object('class_id', c.id, 'starts_at', c.starts_at, 'timezone', c.timezone, 'duration_minutes', c.duration_minutes,
        'status', c.status, 'teacher_name', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
        'link_status', public.academy_link_status(c.meeting_link), 'join_opens_at', w.opens_at, 'join_closes_at', w.closes_at,
        'rescheduled', c.status = 'rescheduled')
      from public.classes c cross join lateral public.academy_join_window(c) w
      where c.student_id = s.id and c.status in ('scheduled', 'rescheduled', 'live') and w.closes_at > now()
      order by c.starts_at limit 1
    ),
    'remaining_sessions', (select sum(p.sessions_remaining) from public.payments p where p.student_id = s.id and p.status = 'paid'),
    'next_payment_due', (select min(p.next_due_date) from public.payments p where p.student_id = s.id and p.status in ('pending', 'overdue', 'paid') and p.next_due_date >= current_date - 60),
    'overdue_payments', (select count(*) from public.payments p where p.student_id = s.id and p.status = 'overdue'),
    'latest_summary', (
      select jsonb_build_object('class_id', c.id, 'starts_at', c.starts_at, 'student_summary', c.student_summary, 'homework', c.homework,
        'progress_note', c.progress_note, 'lesson_covered', c.lesson_covered)
      from public.classes c where c.student_id = s.id and c.report_submitted_at is not null
      order by c.starts_at desc limit 1
    ),
    'recent_changes', coalesce((
      select jsonb_agg(x order by x ->> 'created_at' desc) from (
        select jsonb_build_object('class_id', h.class_id, 'event_type', h.event_type, 'created_at', h.created_at,
          'new_starts_at', h.new_values ->> 'starts_at', 'old_starts_at', h.old_values ->> 'starts_at') as x
        from public.class_occurrence_events h join public.classes c on c.id = h.class_id
        where c.student_id = s.id and h.event_type in ('rescheduled', 'cancelled') and h.created_at > now() - interval '14 days'
        order by h.created_at desc limit 5
      ) recent
    ), '[]'::jsonb)
  ) order by s.created_at), '[]'::jsonb)
  from public.students s
  where s.profile_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- Teacher metrics
-- ---------------------------------------------------------------------------
-- Trial attribution: a trial belongs to the teacher who delivered it
-- (free_trials.teacher_id; it only moves while the trial is upcoming).
-- Conversion rate = trials that led to enrollment / trials held, in the month
-- of the trial. Only one trial per lead can be 'converted', so a lead with
-- repeat trials counts as one win, credited to the trial named at enrollment.
create or replace function public.teacher_operational_metrics(p_teacher_id uuid, p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_next date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_held integer;
  v_enrolled integer;
begin
  if not (public.academy_can_manage_finance() or public.academy_can_manage_classes()
          or (public.current_teacher_id() is not null and public.current_teacher_id() = p_teacher_id)) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  select count(*) filter (where ft.status in ('completed', 'converted', 'not_converted')),
         count(*) filter (where ft.status = 'converted')
  into v_held, v_enrolled
  from public.free_trials ft left join public.classes c on c.id = ft.class_id
  where ft.teacher_id = p_teacher_id and coalesce(c.class_date, ft.trial_date) >= v_month and coalesce(c.class_date, ft.trial_date) < v_next;

  return jsonb_build_object(
    'month', v_month,
    'active_students', (select count(*) from public.students s where s.assigned_teacher_id = p_teacher_id and coalesce(s.status, 'active') in ('active', 'pending_start')),
    'scheduled_minutes', (select coalesce(sum(coalesce(c.duration_minutes, 30)), 0) from public.classes c
      where c.teacher_id = p_teacher_id and c.class_date >= v_month and c.class_date < v_next and c.status <> 'cancelled'),
    'completed_minutes', (select coalesce(sum(coalesce(c.completed_minutes, c.duration_minutes, 30)), 0) from public.classes c
      where c.teacher_id = p_teacher_id and c.class_date >= v_month and c.class_date < v_next and c.status = 'completed'),
    'payable_minutes', (select coalesce(sum(coalesce(case when e.approved_statement_id is not null then e.approved_payable_minutes else e.payable_minutes end, 0)), 0)
      from public.teacher_earning_entries e where e.teacher_id = p_teacher_id and e.period_month = v_month),
    'trials_held', v_held,
    'trials_enrolled', v_enrolled,
    'trials_declined', (select count(*) from public.free_trials ft left join public.classes c on c.id = ft.class_id
      where ft.teacher_id = p_teacher_id and ft.family_decision = 'declined' and coalesce(c.class_date, ft.trial_date) >= v_month and coalesce(c.class_date, ft.trial_date) < v_next),
    'trials_pending_decision', (select count(*) from public.free_trials ft left join public.classes c on c.id = ft.class_id
      where ft.teacher_id = p_teacher_id and ft.status = 'completed' and coalesce(ft.family_decision, 'awaiting_decision') in ('awaiting_decision', 'follow_up_required')
        and coalesce(c.class_date, ft.trial_date) >= v_month and coalesce(c.class_date, ft.trial_date) < v_next),
    'trial_no_shows', (select count(*) from public.free_trials ft left join public.classes c on c.id = ft.class_id
      where ft.teacher_id = p_teacher_id and ft.status = 'no_show' and coalesce(c.class_date, ft.trial_date) >= v_month and coalesce(c.class_date, ft.trial_date) < v_next),
    'conversion_rate', case when v_held > 0 then round(v_enrolled::numeric * 100 / v_held, 1) end,
    'conversion_definition', 'Trials that led to enrollment / trials held by this teacher in the month (no-shows and cancellations excluded).'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Operations overview (what needs doing next, by role)
-- ---------------------------------------------------------------------------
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
    v_result := v_result || jsonb_build_object(
      'enrollment_incomplete', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('student_id', s.id, 'student_name', s.student_name, 'lead_id', s.lead_id, 'missing', array_remove(array[
          case when s.assigned_teacher_id is null then 'teacher' end,
          case when not exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active') then 'schedule' end,
          case when public.academy_link_status(coalesce(s.meeting_link, (select cs.meeting_link from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active' limit 1))) <> 'ready' then 'meeting_link' end,
          case when not exists (select 1 from public.payments p where p.student_id = s.id) then 'payment' end,
          case when s.profile_id is null then 'dashboard_access' end
        ], null)) as x
        from public.students s
        where s.enrolled_at is not null and coalesce(s.status, 'active') in ('active', 'pending_start')
        order by s.enrolled_at desc limit 100) q where jsonb_array_length(x -> 'missing') > 0), '[]'::jsonb)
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
        where p.status in ('pending', 'overdue') and (p.next_due_date is null or p.next_due_date <= current_date + 7)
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
        from public.classes c where c.package_status in ('no_package', 'review_required')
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

-- ---------------------------------------------------------------------------
-- Student enrollment status (staff student record)
-- ---------------------------------------------------------------------------
create or replace function public.get_student_operations(p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
begin
  if not (public.academy_can_enroll() or public.academy_can_manage_finance()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student_id;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'student_id', v_student.id, 'learner_type', v_student.learner_type, 'email', v_student.email, 'timezone', v_student.timezone,
    'account_status', public.academy_student_account_status(v_student.id),
    'guardian', (select jsonb_build_object('id', g.id, 'full_name', g.full_name, 'email', g.email, 'phone', g.phone,
      'siblings', (select jsonb_agg(jsonb_build_object('student_id', s2.id, 'student_name', s2.student_name)) from public.students s2 where s2.guardian_id = g.id and s2.id <> v_student.id))
      from public.guardians g where g.id = v_student.guardian_id),
    'trial', (select jsonb_build_object('trial_id', ft.id, 'class_id', ft.class_id, 'teacher_name', (select teacher_name from public.academy_teacher_contact(ft.teacher_id)),
      'trial_date', ft.trial_date, 'recommendation', ft.recommendation) from public.free_trials ft where ft.id = v_student.enrolled_from_trial_id),
    'permanent_teacher', (select teacher_name from public.academy_teacher_contact(v_student.assigned_teacher_id)),
    'schedules', coalesce((select jsonb_agg(jsonb_build_object('day_of_week', cs.day_of_week, 'start_time', cs.start_time, 'duration_minutes', cs.duration_minutes,
      'timezone', cs.timezone, 'link_status', public.academy_link_status(cs.meeting_link))) from public.class_schedules cs where cs.student_id = v_student.id and cs.status = 'active'), '[]'::jsonb),
    'remaining_sessions', (select sum(p.sessions_remaining) from public.payments p where p.student_id = v_student.id and p.status = 'paid'),
    'next_payment_due', (select min(p.next_due_date) from public.payments p where p.student_id = v_student.id and p.status in ('pending', 'overdue'))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Reconciliation
-- ---------------------------------------------------------------------------

-- Link legacy trials to their legacy calendar rows when exactly one candidate
-- matches on both sides (teacher, date, time, "Free trial class", no student).
-- Linking is not an edit, so updated_at is left as it was.
alter table public.classes disable trigger classes_set_updated_at;
with candidates as (
  select ft.id as trial_id, c.id as class_id, ft.lead_id
  from public.free_trials ft
  join public.classes c on c.teacher_id = ft.teacher_id and c.class_date = ft.trial_date and c.start_time = ft.trial_time
    and c.student_id is null and c.lesson_title = 'Free trial class'
  where ft.class_id is null
    and not exists (select 1 from public.free_trials f2 where f2.class_id = c.id)
),
unique_pairs as (
  select trial_id, class_id, lead_id from candidates c1
  where (select count(*) from candidates c2 where c2.trial_id = c1.trial_id) = 1
    and (select count(*) from candidates c3 where c3.class_id = c1.class_id) = 1
),
linked as (
  update public.free_trials ft set class_id = u.class_id
  from unique_pairs u where ft.id = u.trial_id
  returning ft.id, u.class_id, u.lead_id
)
update public.classes c set session_type = 'trial', lead_id = linked.lead_id
from linked where c.id = linked.class_id;
alter table public.classes enable trigger classes_set_updated_at;

create or replace function public.academy_reconciliation_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators can view reconciliation.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'cutover_date', public.academy_cutover_date(),
    'trials_without_session', (select jsonb_agg(jsonb_build_object('trial_id', ft.id, 'lead_id', ft.lead_id, 'trial_date', ft.trial_date, 'status', ft.status))
      from public.free_trials ft where ft.class_id is null),
    'unlinked_trial_like_classes', (select jsonb_agg(jsonb_build_object('class_id', c.id, 'class_date', c.class_date, 'teacher_id', c.teacher_id, 'status', c.status))
      from public.classes c where c.student_id is null and c.session_type = 'regular' and c.lesson_title = 'Free trial class'),
    'leads_with_several_students', (select jsonb_agg(jsonb_build_object('lead_id', lead_id, 'students', n))
      from (select lead_id, count(*) n from public.students where lead_id is not null group by lead_id having count(*) > 1) d),
    'leads_with_several_converted_trials', (select jsonb_agg(jsonb_build_object('lead_id', lead_id, 'trials', n))
      from (select lead_id, count(*) n from public.free_trials where status = 'converted' group by lead_id having count(*) > 1) d),
    'superseded_rescheduled_occurrences', (select jsonb_agg(jsonb_build_object('class_id', c.id, 'student_id', c.student_id, 'class_date', c.class_date))
      from public.classes c join public.class_schedules cs on cs.id = c.schedule_id
      where cs.status = 'archived' and c.status = 'rescheduled' and c.class_date >= current_date),
    'classes_with_unknown_timezone', (select jsonb_agg(jsonb_build_object('class_id', c.id, 'timezone', c.timezone))
      from public.classes c where not public.academy_valid_timezone(c.timezone)),
    'classes_with_several_deductions', (select jsonb_agg(jsonb_build_object('class_id', class_id, 'rows', n))
      from (select class_id, count(*) n from public.payment_session_usage where reversed_at is null group by class_id having count(*) > 1) d),
    'teachers_with_legacy_hourly_rate_only', (select jsonb_agg(jsonb_build_object('teacher_id', t.id, 'full_name', t.full_name, 'legacy_hourly_rate', t.hourly_rate))
      from public.teachers t where t.hourly_rate is not null and not exists (select 1 from public.teacher_pay_rates r where r.teacher_id = t.id)),
    'students_without_teacher_or_schedule', (select jsonb_agg(jsonb_build_object('student_id', s.id, 'student_name', s.student_name))
      from public.students s where coalesce(s.status, 'active') = 'active'
        and (s.assigned_teacher_id is null or not exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active'))),
    'pre_cutover_sessions_without_outcome', (select count(*) from public.classes c
      where c.class_date < public.academy_cutover_date() and c.status in ('scheduled', 'rescheduled', 'live'))
  );
end;
$$;

-- Finance view of teachers: name, status and current rate only (no HR fields).
create or replace function public.list_payroll_teachers()
returns table (teacher_id uuid, full_name text, status text, hourly_rate numeric, currency text, effective_from date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators can list teacher pay.' using errcode = '42501';
  end if;
  return query
    select t.id, coalesce(p.full_name, t.full_name), coalesce(t.status, 'active'), r.hourly_rate, r.currency, r.effective_from
    from public.teachers t
    left join public.profiles p on p.id = t.profile_id
    left join lateral (
      select hourly_rate, currency, effective_from from public.teacher_pay_rates
      where teacher_id = t.id and effective_from <= current_date order by effective_from desc limit 1
    ) r on true
    order by 2;
end;
$$;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'academy_cutover_date()', 'academy_invitation_status(uuid)', 'academy_student_account_status(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_name);
  end loop;
  foreach v_name in array array[
    'get_session_detail(uuid)', 'get_lead_operations(uuid)', 'list_my_academy_sessions(timestamptz, timestamptz)',
    'get_my_learners_overview()', 'teacher_operational_metrics(uuid, date)', 'academy_ops_overview()',
    'get_student_operations(uuid)', 'academy_reconciliation_report()', 'set_academy_setting(text, jsonb)', 'list_payroll_teachers()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', v_name);
    execute format('grant execute on function public.%s to authenticated', v_name);
  end loop;
end $$;

-- The earlier one-off reschedule/cancel RPCs now run the same occurrence
-- operations (history, version, reminders, role checks). Previously any role
-- passing is_admin(), including finance, could call them.
create or replace function public.reschedule_class_occurrence(
  p_class_id uuid,
  p_class_date date,
  p_start_time time,
  p_duration_minutes integer,
  p_meeting_link text default null,
  p_reason text default null
)
returns public.classes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
begin
  perform public.reschedule_session(p_class_id, p_class_date, p_start_time, null, p_duration_minutes,
    nullif(btrim(coalesce(p_meeting_link, '')), ''), coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Rescheduled from the classes page.'), null);
  select * into v_class from public.classes where id = p_class_id;
  return v_class;
end;
$$;

create or replace function public.cancel_class_occurrence(p_class_id uuid, p_reason text default null)
returns public.classes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
begin
  perform public.cancel_session(p_class_id, 'academy', coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Cancelled from the classes page.'));
  select * into v_class from public.classes where id = p_class_id;
  return v_class;
end;
$$;

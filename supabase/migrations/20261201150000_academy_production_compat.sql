-- Production behaviour kept on top of Academy Operations (baseline: production export of 2026-12-02).
-- Requires 20261201085000_academy_production_baseline.sql and the Academy migrations before it.

-- 1. Package usage, with production's ledger semantics.
create or replace function public.academy_sync_package_usage(p_class_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_rule text;
  v_usage public.payment_session_usage%rowtype;
  v_payment public.payments%rowtype;
  v_reason text;
  v_status text;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if v_class.id is null then
    return null;
  end if;
  v_rule := public.academy_package_rule(v_class);
  -- Production keeps one usage row per class (unique class_id).
  select * into v_usage from public.payment_session_usage where class_id = v_class.id for update;
  v_reason := case when v_class.status = 'student_absent' then 'student_absent' else 'completed' end;

  if v_rule = 'deduct' then
    if v_usage.id is not null and v_usage.reversed_at is null then
      v_status := 'deducted';
    elsif v_usage.id is not null then
      -- Re-apply only to the original package, as production does; nothing changes when it has no session left.
      select * into v_payment from public.payments where id = v_usage.payment_id for update;
      if v_payment.id is null or coalesce(v_payment.sessions_remaining, 0) <= 0 then
        v_status := 'blocked';
      else
        update public.payments set sessions_remaining = greatest(coalesce(sessions_remaining, 0) - v_usage.sessions_used, 0), updated_at = now()
        where id = v_payment.id;
        update public.payment_session_usage
        set reason = v_reason, reversed_at = null, reversed_by = null, reversal_reason = null, updated_at = now()
        where id = v_usage.id;
        insert into public.payment_session_usage_adjustments (usage_id, payment_id, class_id, student_id, adjustment_type, sessions_delta, reason, created_by)
        values (v_usage.id, v_usage.payment_id, v_usage.class_id, v_usage.student_id, 'reapplied', -v_usage.sessions_used, v_reason, auth.uid());
        v_status := 'deducted';
      end if;
    else
      select * into v_payment from public.payments
      where student_id = v_class.student_id and status = 'paid' and coalesce(sessions_remaining, 0) > 0
      order by coalesce(payment_date, created_at::date), created_at
      limit 1 for update;
      if v_payment.id is null then
        v_status := 'no_package';
      else
        insert into public.payment_session_usage (payment_id, student_id, class_id, sessions_used, reason, created_by)
        values (v_payment.id, v_class.student_id, v_class.id, 1, v_reason, auth.uid());
        update public.payments set sessions_remaining = greatest(coalesce(sessions_remaining, 0) - 1, 0), updated_at = now()
        where id = v_payment.id;
        v_status := 'deducted';
      end if;
    end if;
  else
    if v_usage.id is not null and v_usage.reversed_at is null then
      v_reason := format('Session is now %s (%s).', v_class.status, v_rule);
      update public.payment_session_usage
      set reversed_at = now(), reversed_by = auth.uid(), reversal_reason = v_reason, updated_at = now()
      where id = v_usage.id;
      update public.payments
      set sessions_remaining = case when sessions_included is null then coalesce(sessions_remaining, 0) + v_usage.sessions_used
                                    else least(coalesce(sessions_remaining, 0) + v_usage.sessions_used, sessions_included) end,
          updated_at = now()
      where id = v_usage.payment_id;
      insert into public.payment_session_usage_adjustments (usage_id, payment_id, class_id, student_id, adjustment_type, sessions_delta, reason, created_by)
      values (v_usage.id, v_usage.payment_id, v_usage.class_id, v_usage.student_id, 'reversed', v_usage.sessions_used, v_reason, auth.uid());
    end if;
    v_status := case v_rule when 'review' then 'review_required' when 'pending' then 'pending'
      when 'not_applicable' then 'not_applicable' else 'not_consumed' end;
  end if;

  if v_class.package_status is distinct from v_status then
    update public.classes set package_status = v_status where id = v_class.id;
  end if;
  return v_status;
end;
$$;
-- 2. record_payment_session_usage: production's source and access (no API role may call it).
create or replace function public.record_payment_session_usage(p_class_id uuid)
returns public.payment_session_usage
language plpgsql
security definer
set search_path = public
as $prod$
declare
  v_result jsonb;
  v_usage public.payment_session_usage%rowtype;
begin
  v_result := public.try_record_payment_session_usage(p_class_id, true);

  if v_result->>'status' <> 'consumed' and v_result->>'status' <> 'already_consumed' then
    raise exception 'Class session usage was not consumed: %.', v_result->>'reason';
  end if;

  select * into v_usage
  from public.payment_session_usage
  where class_id = p_class_id
  order by created_at asc
  limit 1;

  if v_usage.id is null then
    raise exception 'Payment session usage ledger row was not found.';
  end if;

  return v_usage;
end;
$prod$;
revoke all on function public.record_payment_session_usage(uuid) from public, anon, authenticated;
grant execute on function public.record_payment_session_usage(uuid) to service_role;

-- 3. Teacher check-in: production's checks (signed-in teacher; no cancelled or teacher-absent classes) and package call.
create or replace function public.update_teacher_class_lifecycle(
  p_class_id uuid,
  p_action text,
  p_notes text default null,
  p_scheduled_start_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ops text;
  v_teacher_id uuid;
  v_class public.classes%rowtype;
  v_status text;
  v_scheduled_start_at timestamptz;
  v_usage jsonb := null;
begin
  v_teacher_id := public.current_teacher_id();
  if auth.uid() is null or v_teacher_id is null then
    raise exception 'Teacher session is required before class check-in.';
  end if;

  select * into v_class from public.classes where id = p_class_id and teacher_id = v_teacher_id;
  if v_class.id is null then
    raise exception 'A valid assigned concrete class record is required before class check-in.';
  end if;
  if v_class.status in ('cancelled', 'teacher_absent') then
    raise exception 'Cancelled or teacher-absent classes cannot be started or ended.';
  end if;
  if p_action not in ('ready', 'joined', 'live', 'completed') then
    raise exception 'Unsupported class lifecycle action: %.', p_action;
  end if;

  v_scheduled_start_at := coalesce(v_class.starts_at, p_scheduled_start_at, public.class_scheduled_start_at(v_class));
  v_status := p_action;

  insert into public.teacher_session_checkins (class_id, teacher_id, scheduled_start_at, ready_at, joined_at, started_at, ended_at, status, notes)
  values (
    v_class.id, v_teacher_id, v_scheduled_start_at,
    case when p_action = 'ready' then now() end,
    case when p_action = 'joined' then now() end,
    case when p_action = 'live' then now() end,
    case when p_action = 'completed' then now() end,
    v_status, p_notes
  )
  on conflict (class_id, teacher_id) do update
    set ready_at = coalesce(public.teacher_session_checkins.ready_at, excluded.ready_at),
        joined_at = coalesce(public.teacher_session_checkins.joined_at, excluded.joined_at),
        started_at = coalesce(public.teacher_session_checkins.started_at, excluded.started_at),
        ended_at = coalesce(public.teacher_session_checkins.ended_at, excluded.ended_at),
        status = excluded.status,
        notes = coalesce(excluded.notes, public.teacher_session_checkins.notes),
        updated_at = now();

  v_ops := public.academy_ops_enter();
  if p_action = 'live' then
    update public.classes set status = 'live', updated_at = now()
    where id = v_class.id and status in ('scheduled', 'rescheduled');
  elsif p_action = 'completed' then
    if v_class.starts_at > now() then
      perform public.academy_ops_exit(v_ops);
      raise exception 'A session cannot be completed before it starts.';
    end if;
    update public.classes
    set status = 'completed', completed_at = coalesce(completed_at, now()), completed_by = coalesce(completed_by, auth.uid()),
        outcome_recorded_at = coalesce(outcome_recorded_at, now()), outcome_recorded_by = coalesce(outcome_recorded_by, auth.uid()),
        updated_at = now()
    where id = v_class.id and status in ('scheduled', 'rescheduled', 'live');
    if found then
      perform public.academy_log_class_event(v_class.id, 'outcome_recorded', null, jsonb_build_object('status', 'completed', 'via', 'lifecycle'), null);
    end if;
  end if;
  perform public.academy_ops_exit(v_ops);

  if p_action = 'completed' then
    -- Production: completing consumes a package session (or reports why not) and fails when no paid package has a session left.
    v_usage := public.try_record_payment_session_usage(v_class.id, true);
  end if;

  select * into v_class from public.classes where id = p_class_id;
  return jsonb_build_object('classId', v_class.id, 'classStatus', v_class.status, 'checkinStatus', v_status, 'paymentSessionUsage', v_usage);
end;
$$;

-- 4. Classes page reschedule/cancel: production's roles and live/completed restriction.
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
  if not public.current_user_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Only academic admin roles can reschedule classes.';
  end if;
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    raise exception 'Class not found.';
  end if;
  if v_class.status in ('completed', 'live') then
    raise exception 'Live or completed classes cannot be rescheduled.';
  end if;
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
  if not public.current_user_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Only academic admin roles can cancel classes.';
  end if;
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    raise exception 'Class not found.';
  end if;
  if v_class.status in ('completed', 'live') then
    raise exception 'Live or completed classes cannot be cancelled.';
  end if;
  perform public.cancel_session(p_class_id, 'academy', coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Cancelled from the classes page.'));
  select * into v_class from public.classes where id = p_class_id;
  return v_class;
end;
$$;

-- 5. Trial conversion: production's roles.
create or replace function public.convert_trial_to_student(p_trial_id uuid)
returns public.students
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_trial public.free_trials%rowtype;
  v_lead public.leads%rowtype;
  v_result jsonb;
  v_student public.students%rowtype;
begin
  if not public.current_user_has_role(array['super_admin', 'admin', 'admissions']) then
    raise exception 'Only admissions roles can convert trials.';
  end if;
  select * into v_trial from public.free_trials where id = p_trial_id;
  if v_trial.id is null then
    raise exception 'Trial not found.';
  end if;
  select * into v_lead from public.leads where id = v_trial.lead_id;
  v_result := public.enroll_learner(v_trial.lead_id, v_trial.id, jsonb_build_object(
    'student_name', v_lead.full_name, 'learner_type', 'adult', 'student_email', v_lead.email,
    'whatsapp', v_lead.whatsapp, 'student_phone', v_lead.whatsapp, 'program_id', v_trial.program_id
  ));
  select * into v_student from public.students where id = (v_result ->> 'student_id')::uuid;
  return v_student;
end;
$$;

-- 6. Schedule replacement: production's role check. Future classes of the replaced schedule are cancelled
--    (Academy); production marked them 'rescheduled'. Owner decision pending, see DASHBOARD_SETUP.md.
create or replace function public.replace_student_class_schedules(
  p_student_id uuid,
  p_program_id uuid,
  p_teacher_profile_id uuid,
  p_timezone text default 'Africa/Cairo',
  p_schedules jsonb default '[]'::jsonb,
  p_from_date date default current_date,
  p_to_date date default (current_date + interval '46 weeks')::date
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ops text;
  v_schedule record;
  v_internal_conflict record;
  v_teacher_id uuid;
  v_old_schedule_ids uuid[];
  v_materialized integer;
begin
  if not public.current_user_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Only academic admin roles can replace student schedules.';
  end if;
  if p_student_id is null or p_program_id is null or p_teacher_profile_id is null then
    raise exception 'Student, program, and teacher are required before setting a schedule.';
  end if;
  if jsonb_typeof(p_schedules) <> 'array' or jsonb_array_length(p_schedules) = 0 then
    raise exception 'Please provide at least one class schedule row.';
  end if;
  if not public.academy_valid_timezone(coalesce(nullif(p_timezone, ''), 'Africa/Cairo')) then
    raise exception 'Unknown time zone: %.', p_timezone;
  end if;

  select id into v_teacher_id from public.teachers where profile_id = p_teacher_profile_id limit 1;
  if v_teacher_id is null then
    raise exception 'Selected teacher profile is not linked to an operational teacher record.';
  end if;

  with parsed as (
    select row_number() over () as row_number, x."dayOfWeek" as day_of_week, x."startTime"::time as start_time,
      greatest(coalesce(x."durationMinutes", 30), 1) as duration_minutes
    from jsonb_to_recordset(p_schedules) as x("dayOfWeek" text, "startTime" text, "durationMinutes" integer, "platform" text, "meetingLink" text)
  )
  select a.day_of_week, a.start_time, a.duration_minutes into v_internal_conflict
  from parsed a join parsed b on b.row_number > a.row_number
  where public.weekday_index(a.day_of_week) = public.weekday_index(b.day_of_week)
    and public.time_overlaps(a.start_time, a.duration_minutes, b.start_time, b.duration_minutes)
  limit 1;
  if v_internal_conflict.day_of_week is not null then
    raise exception 'Student schedule contains overlapping classes from % to % on %.',
      to_char(v_internal_conflict.start_time, 'HH24:MI'),
      to_char(v_internal_conflict.start_time + make_interval(mins => coalesce(v_internal_conflict.duration_minutes, 30)), 'HH24:MI'),
      v_internal_conflict.day_of_week;
  end if;

  for v_schedule in
    select x."dayOfWeek" as day_of_week, x."startTime"::time as start_time, greatest(coalesce(x."durationMinutes", 30), 1) as duration_minutes
    from jsonb_to_recordset(p_schedules) as x("dayOfWeek" text, "startTime" text, "durationMinutes" integer, "platform" text, "meetingLink" text)
  loop
    perform public.assert_schedule_slot_available(p_student_id, p_teacher_profile_id, v_schedule.day_of_week, v_schedule.start_time, v_schedule.duration_minutes);
  end loop;

  v_ops := public.academy_ops_enter();

  select array_agg(id) into v_old_schedule_ids from public.class_schedules where student_id = p_student_id and status = 'active';
  update public.class_schedules set status = 'archived', updated_at = now() where student_id = p_student_id and status = 'active';

  if coalesce(array_length(v_old_schedule_ids, 1), 0) > 0 then
    insert into public.class_occurrence_events (class_id, event_type, old_values, new_values, reason, actor_id)
    select id, 'cancelled', jsonb_build_object('status', status, 'starts_at', starts_at), jsonb_build_object('status', 'cancelled', 'cancellation_kind', 'academy'),
      'Recurring schedule replaced.', auth.uid()
    from public.classes
    where schedule_id = any(v_old_schedule_ids) and class_date >= current_date and status = 'scheduled';

    update public.classes
    set status = 'cancelled', cancellation_kind = 'academy', cancellation_reason = 'Recurring schedule replaced.',
        cancelled_by = auth.uid(), cancelled_at = now(), updated_at = now()
    where schedule_id = any(v_old_schedule_ids) and class_date >= current_date and status = 'scheduled';
  end if;

  insert into public.class_schedules (student_id, program_id, teacher_profile_id, day_of_week, start_time, duration_minutes, timezone, platform, meeting_link, status)
  select p_student_id, p_program_id, p_teacher_profile_id, x."dayOfWeek", x."startTime"::time, greatest(coalesce(x."durationMinutes", 30), 1),
    coalesce(nullif(p_timezone, ''), 'Africa/Cairo'), coalesce(nullif(x."platform", ''), 'Zoom'), nullif(x."meetingLink", ''), 'active'
  from jsonb_to_recordset(p_schedules) as x("dayOfWeek" text, "startTime" text, "durationMinutes" integer, "platform" text, "meetingLink" text);

  update public.students
  set program_id = p_program_id, assigned_teacher_id = v_teacher_id,
      timezone = coalesce(nullif(p_timezone, ''), timezone, 'Africa/Cairo'), updated_at = now()
  where id = p_student_id;

  v_materialized := public.materialize_scheduled_classes(p_from_date, p_to_date);
  perform public.academy_ops_exit(v_ops);
  return v_materialized;
end;
$$;

-- 7. SQL notification processor: production's in-app processor (row locks, in-app only, due events only),
--    plus the Academy/Training exclusion.
create or replace function public.process_scheduled_notification_events(p_limit integer default 50)
returns integer
language plpgsql
security definer
set search_path = public
as $prod$
declare
  v_event record;
  v_template record;
  v_message text;
  v_count integer := 0;
begin
  for v_event in
    select *
    from public.notification_events
    where status = 'pending'
      and channel = 'in_app'
      -- Academy and Training emails have their own workers.
      and coalesce(event_type, '') not like 'academy.%'
      and coalesce(event_type, '') not like 'training.%'
      and scheduled_for is not null
      and scheduled_for <= now()
    order by scheduled_for, created_at
    limit p_limit
    for update skip locked
  loop
    update public.notification_events set status = 'processing' where id = v_event.id;

    select * into v_template
    from public.notification_templates
    where template_key = v_event.template_key
      and channel = v_event.channel
      and is_active = true
    limit 1;

    if v_template.id is null then
      update public.notification_events set status = 'failed', processed_at = now() where id = v_event.id;
      insert into public.notification_logs(event_id, recipient_id, recipient_role, channel, template_key, provider, status, error_message, created_at)
      values (v_event.id, v_event.recipient_id, v_event.recipient_role, v_event.channel, v_event.template_key, 'database', 'failed', 'Template not found or inactive.', now());
      continue;
    end if;

    v_message := public.render_notification_template(v_template.body, v_event.payload);

    insert into public.in_app_notifications(
      event_id,
      recipient_id,
      recipient_role,
      title,
      message,
      type,
      related_entity_type,
      related_entity_id,
      related_url
    )
    values (
      v_event.id,
      v_event.recipient_id,
      v_event.recipient_role,
      coalesce(v_template.title, v_event.event_type),
      v_message,
      case
        when v_event.event_type like '%warning%' then 'warning'
        when v_event.event_type like '%alert%' or v_event.event_type like '%missing%' then 'alert'
        when v_event.event_type like '%reminder%' then 'reminder'
        else 'system'
      end,
      v_event.related_entity_type,
      v_event.related_entity_id,
      null
    );

    update public.notification_events set status = 'sent', processed_at = now() where id = v_event.id;
    insert into public.notification_logs(event_id, recipient_id, recipient_role, channel, template_key, provider, status, sent_at, created_at)
    values (v_event.id, v_event.recipient_id, v_event.recipient_role, v_event.channel, v_event.template_key, 'in_app', 'sent', now(), now());
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$prod$;

-- 8. Compliance check: fix the failing cast (it stopped the whole SQL notification cycle once a class was due).
create or replace function public.run_teacher_compliance_check()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rule public.teacher_compliance_rules%rowtype;
  v_class record;
  v_start timestamptz;
  v_late_count integer := 0;
  v_no_show_count integer := 0;
  v_reminder_count integer := 0;
  v_admin record;
  v_channel text;
  v_warning_id uuid;
  v_warning_count integer;
begin
  select * into v_rule
  from public.teacher_compliance_rules
  where is_active = true
  order by created_at desc
  limit 1;

  if v_rule.id is null then
    insert into public.teacher_compliance_rules(rule_name) values ('Default Teacher Compliance') returning * into v_rule;
  end if;

  for v_class in
    select
      c.*,
      tp.full_name as teacher_name,
      t.profile_id as teacher_profile_id,
      s.student_name,
      s.profile_id as student_profile_id,
      s.whatsapp as student_whatsapp,
      pr.name as program_name
    from public.classes c
    left join public.teachers t on t.id = c.teacher_id
    left join public.profiles tp on tp.id = t.profile_id
    left join public.students s on s.id = c.student_id
    left join public.programs pr on pr.id = c.program_id
    where c.status in ('scheduled', 'rescheduled')
      and c.teacher_id is not null
      and c.class_date between current_date - interval '1 day' and current_date + interval '2 days'
  loop
    -- v_class is a joined record, not a classes row: read the stored start, or compute it from the row.
    v_start := coalesce(v_class.starts_at, public.class_scheduled_start_at((select c from public.classes c where c.id = v_class.id)));

    insert into public.teacher_session_checkins(class_id, teacher_id, scheduled_start_at, status)
    values (v_class.id, v_class.teacher_id, v_start, 'scheduled')
    on conflict (class_id, teacher_id) do nothing;

    if now() >= v_start - interval '10 minutes' and now() < v_start + interval '1 day' then
      foreach v_channel in array array['in_app', 'email', 'whatsapp'] loop
        perform public.enqueue_notification_event(
          'class_reminder',
          'class',
          v_class.id,
          v_class.teacher_id,
          'teacher',
          v_channel,
          'teacher_class_reminder_10_min',
          jsonb_build_object(
            'teacher_name', coalesce(v_class.teacher_name, 'Teacher'),
            'student_name', coalesce(v_class.student_name, 'student'),
            'program_name', coalesce(v_class.program_name, v_class.lesson_title, 'academy'),
            'class_time', to_char(v_start, 'YYYY-MM-DD HH24:MI')
          ),
          v_start - interval '10 minutes'
        );
      end loop;
      v_reminder_count := v_reminder_count + 1;
    end if;

    if now() >= v_start - interval '1 hour' and now() < v_start + interval '1 day' then
      foreach v_channel in array array['in_app', 'email', 'whatsapp'] loop
        if v_channel <> 'in_app' or v_class.student_profile_id is not null then
          perform public.enqueue_notification_event(
            'class_reminder',
            'class',
            v_class.id,
            v_class.student_profile_id,
            'student',
            v_channel,
            'student_class_reminder_1_hour',
            jsonb_build_object(
              'student_name', coalesce(v_class.student_name, 'student'),
              'teacher_name', coalesce(v_class.teacher_name, 'teacher'),
              'program_name', coalesce(v_class.program_name, v_class.lesson_title, 'academy'),
              'class_time', to_char(v_start, 'YYYY-MM-DD HH24:MI'),
              'recipient_phone', v_class.student_whatsapp
            ),
            v_start - interval '1 hour'
          );
        end if;
      end loop;
    end if;

    if now() >= v_start + (v_rule.late_grace_minutes || ' minutes')::interval
      and not exists (
        select 1 from public.teacher_session_checkins tsc
        where tsc.class_id = v_class.id
          and tsc.teacher_id = v_class.teacher_id
          and (tsc.ready_at is not null or tsc.joined_at is not null)
      )
    then
      update public.teacher_session_checkins
      set status = 'late',
          late_minutes = greatest(0, floor(extract(epoch from (now() - scheduled_start_at)) / 60)::integer)
      where class_id = v_class.id and teacher_id = v_class.teacher_id and status not in ('missed', 'excused', 'cancelled');

      foreach v_channel in array array['in_app', 'email', 'whatsapp'] loop
        perform public.enqueue_notification_event(
          'teacher_no_checkin',
          'class',
          v_class.id,
          v_class.teacher_id,
          'teacher',
          v_channel,
          'teacher_no_checkin_urgent',
          jsonb_build_object(
            'teacher_name', coalesce(v_class.teacher_name, 'Teacher'),
            'student_name', coalesce(v_class.student_name, 'student')
          ),
          now()
        );
      end loop;

      for v_admin in select id from public.profiles where role in ('super_admin', 'admin', 'academic_manager') and status = 'active' loop
        foreach v_channel in array array['in_app', 'email'] loop
          perform public.enqueue_notification_event(
            'teacher_missing',
            'class',
            v_class.id,
            v_admin.id,
            'admin',
            v_channel,
            'admin_teacher_missing_alert',
            jsonb_build_object(
              'teacher_name', coalesce(v_class.teacher_name, 'Teacher'),
              'class_name', coalesce(v_class.lesson_title, 'Class'),
              'student_name', coalesce(v_class.student_name, 'student'),
              'class_time', to_char(v_start, 'YYYY-MM-DD HH24:MI')
            ),
            now()
          );
        end loop;
      end loop;

      v_late_count := v_late_count + 1;
    end if;

    if now() >= v_start + (v_rule.no_show_after_minutes || ' minutes')::interval
      and not exists (
        select 1 from public.teacher_session_checkins tsc
        where tsc.class_id = v_class.id
          and tsc.teacher_id = v_class.teacher_id
          and (tsc.ready_at is not null or tsc.joined_at is not null)
      )
    then
      update public.teacher_session_checkins
      set status = 'missed',
          late_minutes = greatest(0, floor(extract(epoch from (now() - scheduled_start_at)) / 60)::integer)
      where class_id = v_class.id and teacher_id = v_class.teacher_id and status not in ('excused', 'cancelled');

      insert into public.teacher_warnings(teacher_id, class_id, warning_type, severity, reason, points)
      values (
        v_class.teacher_id,
        v_class.id,
        'no_show',
        'high',
        'Teacher did not check in or join before the no-show threshold.',
        2
      )
      on conflict do nothing
      returning id into v_warning_id;

      if v_warning_id is not null then
        v_no_show_count := v_no_show_count + 1;

        foreach v_channel in array array['in_app', 'email', 'whatsapp'] loop
          perform public.enqueue_notification_event(
            'teacher_warning_created',
            'class',
            v_class.id,
            v_class.teacher_id,
            'teacher',
            v_channel,
            'teacher_warning_created',
            jsonb_build_object(
              'reason', 'Teacher did not check in or join before the no-show threshold.',
              'class_name', coalesce(v_class.lesson_title, 'Class'),
              'class_time', to_char(v_start, 'YYYY-MM-DD HH24:MI')
            ),
            now()
          );
        end loop;

        select count(*) into v_warning_count
        from public.teacher_warnings tw
        where tw.teacher_id = v_class.teacher_id
          and tw.created_at >= now() - (v_rule.period_days || ' days')::interval
          and tw.status in ('pending_review', 'approved');

        if v_warning_count >= v_rule.max_warnings then
          if v_rule.action_after_limit = 'auto_suspend' then
            update public.teachers set status = 'suspended' where id = v_class.teacher_id;
            update public.profiles set status = 'suspended' where id = v_class.teacher_profile_id and role = 'teacher';
          end if;

          for v_admin in select id from public.profiles where role in ('super_admin', 'admin', 'academic_manager') and status = 'active' loop
            perform public.enqueue_notification_event(
              'teacher_warning_limit_exceeded',
              'teacher',
              v_class.teacher_id,
              v_admin.id,
              'admin',
              'in_app',
              'admin_teacher_missing_alert',
              jsonb_build_object(
                'teacher_name', coalesce(v_class.teacher_name, 'Teacher'),
                'class_name', 'Warning limit exceeded',
                'student_name', v_warning_count::text || ' warnings in period',
                'class_time', to_char(now(), 'YYYY-MM-DD HH24:MI')
              ),
              now()
            );
          end loop;
        end if;
      end if;
    end if;
  end loop;

  perform public.process_scheduled_notification_events(100);

  return jsonb_build_object(
    'reminders_checked', v_reminder_count,
    'late_checkins', v_late_count,
    'no_shows', v_no_show_count
  );
end;
$$;

-- 9. Access as in production (C1 containment): never wider than the export of 2026-12-02.
--    The SQL processor, compliance check and cycle are for server code only; schedule replacement needs a session.
revoke all on function public.process_scheduled_notification_events(integer) from public, anon, authenticated;
grant execute on function public.process_scheduled_notification_events(integer) to service_role;
revoke all on function public.run_teacher_compliance_check() from public, anon, authenticated;
grant execute on function public.run_teacher_compliance_check() to service_role;
revoke all on function public.run_dashboard_notification_cycle() from public, anon, authenticated;
grant execute on function public.run_dashboard_notification_cycle() to service_role;
revoke all on function public.replace_student_class_schedules(uuid, uuid, uuid, text, jsonb, date, date) from public, anon;
grant execute on function public.replace_student_class_schedules(uuid, uuid, uuid, text, jsonb, date, date) to authenticated, service_role;

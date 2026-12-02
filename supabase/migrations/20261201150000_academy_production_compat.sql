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

-- 6. Schedule replacement: production's role check. Superseded future classes are cancelled with the
--    reason (owner decision 2026-12-02), and their pending Academy and legacy reminders are cancelled too.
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
  v_cancelled uuid[];
  v_cancelled_id uuid;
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

    with cancelled as (
      update public.classes
      set status = 'cancelled', cancellation_kind = 'academy', cancellation_reason = 'Recurring schedule replaced.',
          cancelled_by = auth.uid(), cancelled_at = now(), updated_at = now()
      where schedule_id = any(v_old_schedule_ids) and class_date >= current_date and status = 'scheduled'
      returning id
    )
    select array_agg(id) into v_cancelled from cancelled;

    -- Superseded classes send nothing: their Academy and legacy reminders are cancelled with the reason.
    foreach v_cancelled_id in array coalesce(v_cancelled, '{}'::uuid[]) loop
      perform public.academy_cancel_session_notifications(v_cancelled_id, 'Recurring schedule replaced.', null);
    end loop;
    update public.notification_events
    set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Recurring schedule replaced.'
    where related_entity_id = any(coalesce(v_cancelled, '{}'::uuid[])) and coalesce(event_type, '') not like 'academy.%' and status = 'pending';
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

-- 8. Compliance check: fix the failing cast (it stopped the whole SQL notification cycle once a class was due),
--    and no legacy teacher/student reminders for Academy sessions (owner decision 2026-12-02).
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
  v_academy boolean;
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

    -- Academy sessions (trials, and classes Academy queued its own emails for) get Academy reminders only.
    v_academy := v_class.session_type = 'trial'
      or exists (select 1 from public.notification_events e where e.related_entity_id = v_class.id and e.event_type like 'academy.%');

    if not v_academy and now() >= v_start - interval '10 minutes' and now() < v_start + interval '1 day' then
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

    if not v_academy and now() >= v_start - interval '1 hour' and now() < v_start + interval '1 day' then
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

-- 10. Sessions page cancel: live sessions cannot be cancelled (owner decision 2026-12-02), as on the classes page.
create or replace function public.cancel_session(p_class_id uuid, p_kind text, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_class public.classes%rowtype;
  v_before public.classes%rowtype;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  perform public.academy_assert_can_change_session(v_class);
  v_before := v_class;

  if v_class.status = 'cancelled' then
    return jsonb_build_object('class_id', v_class.id, 'changed', false);
  end if;
  if v_class.status = 'live' then
    raise exception 'Live sessions cannot be cancelled. End the session and record its outcome instead.' using errcode = 'P0001';
  end if;
  if v_class.status not in ('scheduled', 'rescheduled') then
    raise exception 'Only upcoming sessions can be cancelled (this one is %). Use an outcome correction instead.', v_class.status using errcode = 'P0001';
  end if;
  if p_kind not in ('academy', 'teacher', 'student_advance', 'student_late') then
    raise exception 'Choose who cancelled: academy, teacher, student in advance or student late.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required to cancel.' using errcode = '22023';
  end if;

  v_ops := public.academy_ops_enter();
  update public.classes
  set status = 'cancelled', cancellation_kind = p_kind, cancellation_reason = btrim(p_reason),
      cancelled_by = auth.uid(), cancelled_at = now(), updated_at = now()
  where id = v_class.id
  returning * into v_class;

  if v_class.session_type = 'trial' then
    update public.free_trials set status = 'cancelled', updated_at = now() where class_id = v_class.id;
    update public.leads set status = 'follow_up_later', updated_at = now()
    where id = v_class.lead_id and status = 'trial_scheduled';
    perform public.academy_lead_log(v_class.lead_id, 'trial_cancelled', 'Trial cancelled: ' || btrim(p_reason), null, p_kind);
  end if;

  perform public.academy_log_class_event(v_class.id, 'cancelled', public.academy_class_snapshot(v_before),
    public.academy_class_snapshot(v_class) || jsonb_build_object('cancellation_kind', p_kind), p_reason);
  perform public.academy_cancel_session_notifications(v_class.id, 'Session cancelled.', null);
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'changed', true);
end;
$$;

-- 11. Blocked deductions are listed with the other package decisions and retried when the policy is saved.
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

create or replace function public.save_academy_operations_policy(p_value jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_key text;
  v_value text;
  v_class_id uuid;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators change academy policies.' using errcode = '42501';
  end if;
  for v_key, v_value in select key, value #>> '{}' from jsonb_each(coalesce(p_value -> 'student_package', '{}'::jsonb)) loop
    if v_value is not null and v_value not in ('deduct', 'no_deduct') then
      raise exception 'Package rule % must be deduct, no_deduct or unset.', v_key using errcode = '22023';
    end if;
  end loop;
  for v_key, v_value in select key, value #>> '{}' from jsonb_each(coalesce(p_value -> 'teacher_pay', '{}'::jsonb)) loop
    if v_value is not null and v_value not in ('completed_minutes', 'scheduled_minutes', 'regular_rate', 'unpaid') then
      raise exception 'Pay rule % must be completed_minutes, scheduled_minutes, regular_rate, unpaid or unset.', v_key using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements_text(coalesce(p_value #> '{reminders,offsets_minutes}', '[]'::jsonb)) o where o.value !~ '^\d+$' or o.value::integer not between 5 and 10080) then
    raise exception 'Reminder offsets must be between 5 minutes and 7 days.' using errcode = '22023';
  end if;

  perform public.set_academy_setting('academy_operations_policy', p_value);

  v_ops := public.academy_ops_enter();
  for v_class_id in
    select e.class_id from public.teacher_earning_entries e
    where e.approved_statement_id is null and e.settlement = 'statement'
      and not public.academy_statement_locked(e.teacher_id, e.period_month)
    union
    select c.id from public.classes c where c.package_status in ('review_required', 'not_consumed', 'deducted', 'no_package', 'blocked')
      and c.class_date >= (current_date - 120)
    union
    select c.id from public.classes c
    where c.status in ('completed', 'student_absent', 'cancelled') and c.class_date >= (current_date - 120)
      and not exists (select 1 from public.teacher_earning_entries e where e.class_id = c.id)
  loop
    perform public.academy_sync_session_finance(v_class_id);
  end loop;
  perform public.academy_ops_exit(v_ops);
  return p_value;
end;
$$;

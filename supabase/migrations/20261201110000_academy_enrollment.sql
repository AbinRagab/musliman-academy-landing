-- Academy operations, step 3: one enrollment operation for every entry point.
--
-- enroll_learner() is used by both the CRM "Enroll" action and the Free Trials
-- page. It locks the lead, so a retry, a double click or the other entry point
-- returns the existing student instead of creating a second one. It writes the
-- records the real schedule and payment pages read: students (with guardian
-- for children), class_schedules + materialized classes, and payments.
-- convert_trial_to_student() is kept for compatibility and delegates to it.
-- Requires 20261201100000_academy_sessions_core.sql.

-- ---------------------------------------------------------------------------
-- Materialize one student's recurring schedule (same rules as
-- materialize_scheduled_classes, limited to that student).
-- ---------------------------------------------------------------------------
create or replace function public.academy_materialize_student_schedule(p_student_id uuid, p_from date, p_to date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schedule record;
  v_date date;
  v_count integer := 0;
  v_rows integer;
begin
  if p_to < p_from or p_to > p_from + 120 then
    raise exception 'Materialize at most 120 days at a time.' using errcode = '22023';
  end if;

  for v_schedule in
    select cs.*, t.id as operational_teacher_id
    from public.class_schedules cs
    join public.teachers t on t.profile_id = cs.teacher_profile_id
    where cs.student_id = p_student_id and cs.status = 'active'
  loop
    v_date := p_from;
    while v_date <= p_to loop
      if extract(dow from v_date)::integer = public.weekday_index(v_schedule.day_of_week) then
        insert into public.classes (
          schedule_id, student_id, teacher_id, program_id, class_date, start_time, duration_minutes,
          meeting_link, lesson_title, status, timezone, platform, session_type
        )
        values (
          v_schedule.id, v_schedule.student_id, v_schedule.operational_teacher_id, v_schedule.program_id, v_date,
          v_schedule.start_time, greatest(coalesce(v_schedule.duration_minutes, 30), 1), v_schedule.meeting_link,
          'Scheduled class', 'scheduled', coalesce(v_schedule.timezone, 'Africa/Cairo'), coalesce(v_schedule.platform, 'Zoom'), 'regular'
        )
        on conflict (schedule_id, class_date) do nothing;
        get diagnostics v_rows = row_count;
        v_count := v_count + v_rows;
      end if;
      v_date := v_date + 1;
    end loop;
  end loop;

  return v_count;
end;
$$;

-- Replacing a schedule no longer leaves superseded future occurrences behind as
-- "rescheduled": they are cancelled by the academy, with a history entry.
-- Also fixes the students.timezone write (the column now exists).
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
  if not public.is_admin_role() then
    raise exception 'Only admin roles can replace student schedules.';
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

-- ---------------------------------------------------------------------------
-- Enrollment
-- ---------------------------------------------------------------------------

create or replace function public.enroll_learner(p_lead_id uuid, p_trial_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_lead public.leads%rowtype;
  v_trial public.free_trials%rowtype;
  v_student public.students%rowtype;
  v_guardian public.guardians%rowtype;
  v_teacher public.teachers%rowtype;
  v_lead_id uuid := p_lead_id;
  v_type text := coalesce(nullif(v_payload ->> 'learner_type', ''), 'child');
  v_name text := nullif(btrim(coalesce(v_payload ->> 'student_name', '')), '');
  v_program_id uuid;
  v_teacher_id uuid := nullif(v_payload ->> 'teacher_id', '')::uuid;
  v_timezone text := coalesce(nullif(v_payload ->> 'timezone', ''), 'Africa/Cairo');
  v_start date := nullif(v_payload ->> 'start_date', '')::date;
  v_status text := coalesce(nullif(v_payload ->> 'status', ''), 'active');
  v_link text := nullif(btrim(coalesce(v_payload ->> 'meeting_link', '')), '');
  v_schedule jsonb := coalesce(v_payload -> 'schedule', '[]'::jsonb);
  v_package jsonb := v_payload -> 'package';
  v_guardian_in jsonb := coalesce(v_payload -> 'guardian', '{}'::jsonb);
  v_guardian_email text := lower(nullif(btrim(coalesce(v_guardian_in ->> 'email', '')), ''));
  v_student_email text := lower(nullif(btrim(coalesce(v_payload ->> 'student_email', '')), ''));
  v_row jsonb;
  v_materialized integer := 0;
  v_payment_id uuid;
  v_conflict public.classes%rowtype;
  v_existing_conversion uuid;
begin
  if not public.academy_can_enroll() then
    raise exception 'Only admissions and administrators can enroll learners.' using errcode = '42501';
  end if;

  if p_trial_id is not null then
    select * into v_trial from public.free_trials where id = p_trial_id;
    if v_trial.id is null then
      raise exception 'Trial not found.' using errcode = 'P0002';
    end if;
    if v_lead_id is not null and v_trial.lead_id is distinct from v_lead_id then
      raise exception 'This trial belongs to a different lead.' using errcode = '22023';
    end if;
    v_lead_id := coalesce(v_lead_id, v_trial.lead_id);
  end if;
  if v_lead_id is null then
    raise exception 'A lead is required to enroll.' using errcode = '22023';
  end if;

  -- Serializes every enrollment attempt for this lead (CRM, Free Trials, retries).
  select * into v_lead from public.leads where id = v_lead_id for update;
  if v_lead.id is null then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;

  if v_lead.converted_student_id is null then
    select id into v_lead.converted_student_id from public.students where lead_id = v_lead.id order by created_at limit 1;
    if v_lead.converted_student_id is not null then
      update public.leads set converted_student_id = v_lead.converted_student_id, status = 'enrolled', updated_at = now() where id = v_lead.id;
    end if;
  end if;
  if v_lead.converted_student_id is not null then
    return jsonb_build_object('student_id', v_lead.converted_student_id, 'created', false);
  end if;

  if v_trial.id is null then
    -- The trial that led to enrollment: the latest held one, else the latest booked.
    select * into v_trial from public.free_trials
    where lead_id = v_lead.id and status in ('completed', 'not_converted')
    order by coalesce(trial_date, created_at::date) desc, created_at desc limit 1;
  end if;

  -- Validation
  if v_type not in ('adult', 'child') then
    raise exception 'Learner type must be adult or child.' using errcode = '22023';
  end if;
  if v_name is null then
    raise exception 'Student name is required.' using errcode = '22023';
  end if;
  v_program_id := coalesce(nullif(v_payload ->> 'program_id', '')::uuid, v_trial.program_id, v_lead.program_id);
  if v_program_id is null then
    raise exception 'Program is required.' using errcode = '22023';
  end if;
  if v_type = 'child' and (nullif(btrim(coalesce(v_guardian_in ->> 'full_name', '')), '') is null
      or (v_guardian_email is null and nullif(btrim(coalesce(v_guardian_in ->> 'phone', '')), '') is null)) then
    raise exception 'A child needs a guardian name and a guardian email or phone.' using errcode = '22023';
  end if;
  if v_type = 'adult' and v_student_email is null and nullif(btrim(coalesce(v_payload ->> 'student_phone', v_payload ->> 'whatsapp', '')), '') is null then
    raise exception 'An adult learner needs an email or phone.' using errcode = '22023';
  end if;
  if v_guardian_email is not null and v_guardian_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Guardian email is not valid.' using errcode = '22023';
  end if;
  if v_student_email is not null and v_student_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Student email is not valid.' using errcode = '22023';
  end if;
  if not public.academy_valid_timezone(v_timezone) then
    raise exception 'Unknown time zone: %.', v_timezone using errcode = '22023';
  end if;
  if v_status not in ('active', 'pending_start') then
    raise exception 'Enrollment status must be active or pending_start.' using errcode = '22023';
  end if;
  if v_link is not null and not public.is_allowed_meeting_url(v_link) then
    raise exception 'INVALID_LINK: Use a Zoom, Google Meet or Teams participant join link.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_schedule) <> 'array' then
    raise exception 'Schedule must be a list.' using errcode = '22023';
  end if;

  -- Permanent teacher defaults to the trial teacher.
  v_teacher_id := coalesce(v_teacher_id, v_trial.teacher_id, v_lead.assigned_teacher_id);
  if v_teacher_id is not null then
    select * into v_teacher from public.teachers where id = v_teacher_id;
    if v_teacher.id is null or coalesce(v_teacher.status, 'active') <> 'active' then
      raise exception 'Select an active permanent teacher.' using errcode = '22023';
    end if;
  end if;
  if jsonb_array_length(v_schedule) > 0 then
    if v_teacher.id is null or v_teacher.profile_id is null then
      raise exception 'The permanent teacher needs a dashboard account before a recurring schedule can be created.' using errcode = '22023';
    end if;
    if v_start is null then
      raise exception 'Start date is required with a schedule.' using errcode = '22023';
    end if;
    for v_row in select * from jsonb_array_elements(v_schedule) loop
      if public.weekday_index(v_row ->> 'dayOfWeek') is null then
        raise exception 'Unsupported class day: %.', v_row ->> 'dayOfWeek' using errcode = '22023';
      end if;
      if (v_row ->> 'startTime') !~ '^\d{2}:\d{2}(:\d{2})?$' then
        raise exception 'Class time must be HH:MM.' using errcode = '22023';
      end if;
      if coalesce((v_row ->> 'durationMinutes')::integer, 30) not between 10 and 240 then
        raise exception 'Class duration must be between 10 and 240 minutes.' using errcode = '22023';
      end if;
    end loop;
  end if;

  v_ops := public.academy_ops_enter();

  if v_type = 'child' then
    if v_guardian_email is not null then
      select * into v_guardian from public.guardians where lower(email) = v_guardian_email for update;
    end if;
    if v_guardian.id is null then
      insert into public.guardians (full_name, email, phone, relationship, created_by)
      values (btrim(v_guardian_in ->> 'full_name'), v_guardian_email, nullif(btrim(coalesce(v_guardian_in ->> 'phone', '')), ''),
        nullif(btrim(coalesce(v_guardian_in ->> 'relationship', '')), ''), auth.uid())
      returning * into v_guardian;
    else
      update public.guardians
      set phone = coalesce(phone, nullif(btrim(coalesce(v_guardian_in ->> 'phone', '')), '')), updated_at = now()
      where id = v_guardian.id
      returning * into v_guardian;
    end if;
  end if;

  insert into public.students (
    lead_id, student_name, parent_name, whatsapp, country, age, program_id, level, assigned_teacher_id, schedule_notes,
    start_date, status, timezone, learner_type, email, phone, guardian_id, meeting_link, enrolled_from_trial_id, enrolled_by, enrolled_at,
    profile_id
  )
  values (
    v_lead.id, v_name, v_guardian.full_name,
    coalesce(nullif(btrim(coalesce(v_payload ->> 'whatsapp', '')), ''), v_lead.whatsapp),
    coalesce(nullif(btrim(coalesce(v_payload ->> 'country', '')), ''), v_lead.country),
    coalesce(nullif(btrim(coalesce(v_payload ->> 'age', '')), ''), v_lead.student_age),
    v_program_id, nullif(btrim(coalesce(v_payload ->> 'level', '')), ''), v_teacher_id,
    nullif(btrim(coalesce(v_payload ->> 'notes', '')), ''),
    v_start, v_status, v_timezone, v_type, v_student_email,
    nullif(btrim(coalesce(v_payload ->> 'student_phone', '')), ''), v_guardian.id, v_link, v_trial.id, auth.uid(), now(),
    -- A sibling of an already-linked guardian account shares that account.
    case when v_type = 'child' then v_guardian.profile_id end
  )
  returning * into v_student;

  if jsonb_array_length(v_schedule) > 0 then
    insert into public.class_schedules (student_id, program_id, teacher_profile_id, day_of_week, start_time, duration_minutes, timezone, platform, meeting_link, status)
    select v_student.id, v_program_id, v_teacher.profile_id, initcap(lower(x ->> 'dayOfWeek')), (x ->> 'startTime')::time,
      coalesce((x ->> 'durationMinutes')::integer, 30), v_timezone,
      case when v_link like 'https://meet.google.com/%' then 'Google Meet' when v_link like 'https://teams.%' then 'Teams' else 'Zoom' end,
      v_link, 'active'
    from jsonb_array_elements(v_schedule) x;

    v_materialized := public.academy_materialize_student_schedule(v_student.id, greatest(v_start, current_date), greatest(v_start, current_date) + 56);

    -- Every materialized class must fit the teacher's and student's calendars.
    select c2.* into v_conflict
    from public.classes c1
    join public.classes c2 on c2.teacher_id = c1.teacher_id and c2.id <> c1.id
      and c2.status in ('scheduled', 'rescheduled', 'live')
      and c2.starts_at < c1.starts_at + make_interval(mins => c1.duration_minutes)
      and c1.starts_at < c2.starts_at + make_interval(mins => coalesce(c2.duration_minutes, 30))
    where c1.student_id = v_student.id and c1.status = 'scheduled'
    limit 1;
    if v_conflict.id is not null then
      raise exception 'TEACHER_CONFLICT: The schedule overlaps the teacher''s session at % (%).',
        to_char(v_conflict.starts_at at time zone v_conflict.timezone, 'YYYY-MM-DD HH24:MI'), v_conflict.timezone
        using errcode = 'P0001', hint = v_conflict.id::text;
    end if;
  end if;

  if v_package is not null and jsonb_typeof(v_package) = 'object' and nullif(v_package ->> 'amount', '') is not null then
    if (v_package ->> 'amount')::numeric < 0 then
      raise exception 'Agreed amount cannot be negative.' using errcode = '22023';
    end if;
    if coalesce(nullif(v_package ->> 'currency', ''), 'USD') !~ '^[A-Z]{3}$' then
      raise exception 'Currency must be a three-letter code.' using errcode = '22023';
    end if;
    insert into public.payments (
      student_id, program_id, package_id, currency, amount, payment_method, payment_date, next_due_date, status,
      sessions_included, sessions_remaining, notes
    )
    values (
      v_student.id, v_program_id, nullif(v_package ->> 'package_id', '')::uuid,
      coalesce(nullif(v_package ->> 'currency', ''), 'USD'), (v_package ->> 'amount')::numeric,
      nullif(v_package ->> 'payment_method', ''), nullif(v_package ->> 'payment_date', '')::date,
      nullif(v_package ->> 'next_due_date', '')::date,
      coalesce(nullif(v_package ->> 'payment_status', ''), 'pending')::public.payment_status,
      nullif(v_package ->> 'sessions', '')::integer, nullif(v_package ->> 'sessions', '')::integer,
      coalesce(nullif(btrim(coalesce(v_package ->> 'name', '')), ''), 'Package recorded at enrollment')
    )
    returning id into v_payment_id;
  end if;

  update public.leads
  set converted_student_id = v_student.id, status = 'enrolled',
      email = coalesce(email, case when v_type = 'adult' then v_student_email else v_guardian_email end), updated_at = now()
  where id = v_lead.id;

  if v_trial.id is not null then
    select id into v_existing_conversion from public.free_trials where lead_id = v_lead.id and status = 'converted' limit 1;
    if v_existing_conversion is null then
      update public.free_trials
      set student_id = v_student.id, status = 'converted', family_decision = 'enrolled',
          decision_recorded_at = now(), decision_recorded_by = auth.uid(), updated_at = now()
      where id = v_trial.id;
    end if;
  end if;

  perform public.academy_lead_log(v_lead.id, 'converted_to_student',
    format('Enrolled %s (%s) in program; permanent teacher %s.', v_name, v_type, coalesce(v_teacher.full_name, 'not yet assigned')),
    null, v_student.id::text);

  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object(
    'student_id', v_student.id, 'created', true, 'guardian_id', v_guardian.id,
    'materialized_classes', v_materialized, 'payment_id', v_payment_id, 'trial_id', v_trial.id
  );
end;
$$;

-- Compatibility wrapper for the earlier Free Trials action: same operation,
-- minimal details from the lead. Staff complete the setup afterwards.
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

-- ---------------------------------------------------------------------------
-- Family decision after a trial (separate from the teacher's recommendation)
-- ---------------------------------------------------------------------------
create or replace function public.record_trial_decision(
  p_trial_id uuid,
  p_decision text,
  p_decline_reason text default null,
  p_note text default null,
  p_follow_up_at timestamptz default null,
  p_follow_up_owner_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_trial public.free_trials%rowtype;
  v_before public.free_trials%rowtype;
  v_owner uuid := coalesce(p_follow_up_owner_id, auth.uid());
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only admissions and administrators record family decisions.' using errcode = '42501';
  end if;
  select * into v_trial from public.free_trials where id = p_trial_id for update;
  if v_trial.id is null then
    raise exception 'Trial not found.' using errcode = 'P0002';
  end if;
  v_before := v_trial;

  if p_decision = 'enrolled' then
    raise exception 'Use Enroll to record an enrollment.' using errcode = '22023';
  end if;
  if p_decision not in ('awaiting_decision', 'declined', 'follow_up_required') then
    raise exception 'Unsupported decision.' using errcode = '22023';
  end if;
  if v_trial.status = 'converted' then
    raise exception 'This trial already led to an enrollment.' using errcode = 'P0001';
  end if;
  if v_trial.status in ('scheduled', 'rescheduled') then
    raise exception 'Record whether the trial took place before recording the family decision.' using errcode = 'P0001';
  end if;
  if p_decision = 'declined' and p_decline_reason is null then
    raise exception 'Choose a reason for declining.' using errcode = '22023';
  end if;
  if p_decision = 'follow_up_required' and p_follow_up_at is null then
    raise exception 'Choose a follow-up date.' using errcode = '22023';
  end if;

  v_ops := public.academy_ops_enter();
  update public.free_trials
  set family_decision = p_decision,
      decline_reason = case when p_decision = 'declined' then p_decline_reason end,
      decision_note = nullif(btrim(coalesce(p_note, '')), ''),
      decision_recorded_at = now(), decision_recorded_by = auth.uid(),
      follow_up_at = case when p_decision = 'follow_up_required' then p_follow_up_at end,
      follow_up_owner_id = case when p_decision = 'follow_up_required' then v_owner end,
      -- Held trials record the decision in the legacy status; a no-show stays a no-show.
      status = case
        when v_trial.status in ('no_show', 'cancelled') then v_trial.status
        when p_decision = 'declined' then 'not_converted'::public.trial_status
        else 'completed'::public.trial_status
      end,
      updated_at = now()
  where id = v_trial.id
  returning * into v_trial;

  update public.leads
  set status = case p_decision when 'declined' then 'lost'::public.lead_status when 'follow_up_required' then 'follow_up_later'::public.lead_status else 'trial_completed'::public.lead_status end,
      lost_reason = case when p_decision = 'declined' then concat_ws(': ', p_decline_reason, nullif(btrim(coalesce(p_note, '')), '')) else lost_reason end,
      next_follow_up_at = case when p_decision = 'follow_up_required' then p_follow_up_at else next_follow_up_at end,
      assigned_to = case when p_decision = 'follow_up_required' then v_owner else assigned_to end,
      updated_at = now()
  where id = v_trial.lead_id and converted_student_id is null;

  perform public.academy_lead_log(v_trial.lead_id, 'trial_decision',
    concat_ws(' ', 'Family decision:', p_decision, case when p_decline_reason is not null then '(' || p_decline_reason || ')' end,
      case when p_follow_up_at is not null then 'follow up ' || to_char(p_follow_up_at, 'YYYY-MM-DD') end,
      nullif(btrim(coalesce(p_note, '')), '')),
    v_before.family_decision, p_decision);
  perform public.academy_ops_exit(v_ops);
  return to_jsonb(v_trial);
end;
$$;

-- ---------------------------------------------------------------------------
-- Dashboard account linking (no duplicate accounts; siblings share a guardian account)
-- ---------------------------------------------------------------------------
create or replace function public.link_student_account(p_student_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
  v_guardian public.guardians%rowtype;
  v_email text;
  v_name text;
  v_profile public.profiles%rowtype;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators manage dashboard accounts.' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  select * into v_guardian from public.guardians where id = v_student.guardian_id;

  if v_student.profile_id is not null then
    return jsonb_build_object('status', 'linked', 'profile_id', v_student.profile_id);
  end if;

  if coalesce(v_student.learner_type, 'child') = 'adult' or v_guardian.id is null then
    v_email := lower(nullif(btrim(coalesce(v_student.email, '')), ''));
    v_name := v_student.student_name;
  else
    v_email := lower(nullif(btrim(coalesce(v_guardian.email, '')), ''));
    v_name := v_guardian.full_name;
  end if;
  if v_email is null then
    return jsonb_build_object('status', 'no_email');
  end if;

  select * into v_profile from public.profiles where lower(email) = v_email;
  if v_profile.id is null then
    return jsonb_build_object('status', 'needs_account', 'email', v_email, 'full_name', v_name);
  end if;
  if v_profile.role <> 'student' then
    raise exception 'An account with this email already exists with the % role.', v_profile.role using errcode = 'P0001';
  end if;

  update public.students set profile_id = v_profile.id, updated_at = now() where id = v_student.id;
  if v_guardian.id is not null and coalesce(v_student.learner_type, 'child') <> 'adult' then
    update public.guardians set profile_id = v_profile.id, updated_at = now() where id = v_guardian.id and profile_id is null;
  end if;
  perform public.academy_lead_log(v_student.lead_id, 'account_linked', 'Dashboard account linked to the student record.', null, v_profile.id::text);
  return jsonb_build_object('status', 'linked', 'profile_id', v_profile.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.guardians enable row level security;

drop policy if exists "Enrollment staff manage guardians" on public.guardians;
create policy "Enrollment staff manage guardians" on public.guardians
  for all to authenticated using (public.academy_can_enroll()) with check (public.academy_can_enroll());
drop policy if exists "Finance reads guardians" on public.guardians;
create policy "Finance reads guardians" on public.guardians
  for select to authenticated using (public.academy_can_manage_finance());
drop policy if exists "Guardians read own record" on public.guardians;
create policy "Guardians read own record" on public.guardians
  for select to authenticated using (profile_id = auth.uid());

-- Admissions sees the students its enrollments created (read-only).
drop policy if exists "Admissions view enrolled students" on public.students;
create policy "Admissions view enrolled students" on public.students
  for select to authenticated using (lead_id is not null and public.academy_can_manage_trials());

revoke all on function public.academy_materialize_student_schedule(uuid, date, date) from public, anon, authenticated;
revoke all on function public.enroll_learner(uuid, uuid, jsonb) from public, anon;
grant execute on function public.enroll_learner(uuid, uuid, jsonb) to authenticated;
revoke all on function public.record_trial_decision(uuid, text, text, text, timestamptz, uuid) from public, anon;
grant execute on function public.record_trial_decision(uuid, text, text, text, timestamptz, uuid) to authenticated;
revoke all on function public.link_student_account(uuid) from public, anon;
grant execute on function public.link_student_account(uuid) to authenticated;
revoke all on function public.convert_trial_to_student(uuid) from public, anon;
grant execute on function public.convert_trial_to_student(uuid) to authenticated;

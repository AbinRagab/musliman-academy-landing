-- Phase 5F: "Assign later" at enrolment never assigns the trial teacher (owner, 2026-12-25).
--
-- enroll_learner used coalesce(chosen teacher, trial teacher, lead's teacher), so choosing "Assign later" silently
-- made the trial teacher the permanent teacher. Now an empty teacher_id in the payload means no teacher yet; the
-- trial teacher remains available as an explicit choice in the form. Weekly classes still need a teacher, with a
-- clear message when none was chosen. Everything else in the function is unchanged (body copied from
-- 20261201110000, which matches local, staging and production: md5 22309f4ea7e9d41042a581bf7b00232d).
-- No data is changed: students enrolled earlier keep their teacher.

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

  -- Permanent teacher: only the teacher staff chose (owner, 2026-12-25). "Assign later" sends teacher_id empty and
  -- leaves the student without a teacher; the trial teacher is used only when it is selected explicitly. Callers
  -- that do not send teacher_id at all (the legacy trial-conversion helper, not used by the dashboard) keep the
  -- previous default.
  if not (v_payload ? 'teacher_id') then
    v_teacher_id := coalesce(v_teacher_id, v_trial.teacher_id, v_lead.assigned_teacher_id);
  end if;
  if v_teacher_id is not null then
    select * into v_teacher from public.teachers where id = v_teacher_id;
    if v_teacher.id is null or coalesce(v_teacher.status, 'active') <> 'active' then
      raise exception 'Select an active permanent teacher.' using errcode = '22023';
    end if;
  end if;
  if jsonb_array_length(v_schedule) > 0 then
    if v_teacher.id is null then
      raise exception 'Choose a permanent teacher before adding weekly classes, or enrol without a schedule.' using errcode = '22023';
    end if;
    if v_teacher.profile_id is null then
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

revoke all on function public.enroll_learner(uuid, uuid, jsonb) from public, anon;
grant execute on function public.enroll_learner(uuid, uuid, jsonb) to authenticated;

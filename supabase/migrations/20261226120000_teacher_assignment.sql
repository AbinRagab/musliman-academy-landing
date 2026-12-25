-- Phase 5D: teacher assignment by eligibility (owner decisions D5, D6; clarifications 3, 4).
--
-- Eligibility (academy_student_teacher_eligibility, read through get_student_teacher_options)
--   A teacher can be newly assigned to a student only when all of these hold:
--     - the teacher record is active, and the teacher's dashboard account exists and is active;
--     - the teacher is set up for the student's program in the student's teaching language
--       (teacher_program_languages, the same rule as academy_teacher_qualified);
--     - teacher readiness is complete: a valid time zone and weekly availability
--       (academy_teacher_readiness_missing, Phase 5B);
--     - for every active weekly class of the student, the next two weeks fall inside the teacher's hours and do not
--       overlap another of the teacher's classes, trials or weekly schedules (academy_schedule_occurrence_issues,
--       which converts each slot from the schedule's time zone).
--   Each failed rule is a reason (severity 'blocking') with its code, the first affected class and the number of
--   affected classes. Time off inside those two weeks is never a reason: it is a warning (severity 'temporary')
--   with the same details, because it ends by itself and the teacher's regular hours still fit.
--   The student's program and teaching language are required; without them no teacher is offered.
--
-- Assignment (assign_student_teacher)
--   Academic roles only (super admin, admin, academic manager). A reason of at least 10 characters is required.
--   Ineligible teachers are refused with TEACHER_NOT_ELIGIBLE and the reasons. Unassigning is allowed with a reason.
--   Only students.assigned_teacher_id changes: existing class schedules, classes, trials and sessions are never
--   changed or cancelled (clarification 4).
--
-- Every other path that newly assigns or changes a student's teacher (safeguard 1)
--   The trigger academy_students_teacher_record_change runs after any insert or update that sets a different,
--   non-empty assigned_teacher_id: enrolment (enroll_learner), Complete Setup (direct update) and any other direct
--   update. When the change is made by a signed-in user (auth.uid() is set), it applies the same eligibility function
--   and refuses an ineligible teacher with TEACHER_NOT_ELIGIBLE and the reasons. assign_student_teacher has already
--   checked, so it is not checked twice. Its name sorts after academy_students_teacher_match, so the existing teacher
--   guard still answers first with its own errors.
--   Preparation Mode keeps its tested behaviour (safeguard 2), in two places only:
--     - booked weekly classes: when the new teacher already holds the student's active weekly schedule (Set Schedule
--       through replace_student_class_schedules, which applies the booking rules and Preparation Mode), recording that
--       teacher on the student is not re-checked;
--     - enrolment (a new student saved with a teacher) while scheduling is in Preparation Mode: an incompletely set-up
--       teacher is still accepted, as the onboarding release defined. With scheduling enforced, enrolment is checked.
--   Every other path (the assignment drawer, Complete Setup, any direct update) is checked in both modes.
--   Changes without a signed-in user (database owner maintenance, migrations) are recorded but not checked.
--   Not covered, deliberately: the teacher of a single session (reassign_session_teacher) and of a trial, which follow
--   the booking rules, and a lead's preferred teacher, which is not an assignment. Booking rules, the existing teacher
--   guard trigger and Preparation Mode (academy_scheduling_mode, academy_scheduling_enforced) are untouched.
--   Existing assignments are never re-checked: only a change of teacher is validated (clarification 4).
--
-- History (student_teacher_assignments)
--   Append-only for API roles. The same trigger records every change of assigned_teacher_id from any path with the
--   actor, and the reason and source when the writing function provides them (transaction-local settings
--   academy.teacher_assign_reason / academy.teacher_assign_source). Rows that existed before are not back-filled.

-- Table ------------------------------------------------------------------------------------------------------
create table public.student_teacher_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  from_teacher_id uuid references public.teachers(id) on delete set null,
  to_teacher_id uuid references public.teachers(id) on delete set null,
  actor_id uuid references public.profiles(id) on delete set null,
  reason text,
  source text not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint student_teacher_assignments_source check (source in ('assignment', 'enrolment', 'other'))
);
create index student_teacher_assignments_student on public.student_teacher_assignments (student_id, created_at desc);

alter table public.student_teacher_assignments enable row level security;
revoke all on public.student_teacher_assignments from public, anon, authenticated;
grant select on public.student_teacher_assignments to authenticated;
create policy student_teacher_assignments_read on public.student_teacher_assignments
  for select to authenticated
  using ((select public.academy_has_role(array['super_admin', 'admin', 'academic_manager'])));

-- Validation and history trigger -----------------------------------------------------------------------------
create or replace function public.academy_students_teacher_record_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old uuid := case when tg_op = 'UPDATE' then old.assigned_teacher_id end;
  v_source text := nullif(current_setting('academy.teacher_assign_source', true), '');
  v_check jsonb;
begin
  if new.assigned_teacher_id is not distinct from v_old then
    return null;
  end if;
  -- Same rule on every path (safeguard 1): a signed-in user may only give a student an eligible teacher.
  if new.assigned_teacher_id is not null and auth.uid() is not null and v_source is distinct from 'assignment'
     -- Enrolment in Preparation Mode keeps its tested behaviour.
     and not (tg_op = 'INSERT' and not public.academy_scheduling_enforced())
     -- The teacher of the student's booked weekly classes: the booking rules and Preparation Mode already applied.
     and not exists (select 1 from public.class_schedules cs join public.teachers t on t.profile_id = cs.teacher_profile_id
                     where cs.student_id = new.id and cs.status = 'active' and t.id = new.assigned_teacher_id) then
    v_check := public.academy_student_teacher_eligibility(new.id, new.assigned_teacher_id);
    if not (v_check ->> 'eligible')::boolean then
      raise exception 'TEACHER_NOT_ELIGIBLE: %', (select string_agg(r ->> 'code', ', ') from jsonb_array_elements(v_check -> 'reasons') r)
        using errcode = '22023', hint = (v_check -> 'reasons')::text;
    end if;
  end if;
  insert into public.student_teacher_assignments (student_id, from_teacher_id, to_teacher_id, actor_id, reason, source)
  values (new.id, v_old, new.assigned_teacher_id, auth.uid(),
    nullif(current_setting('academy.teacher_assign_reason', true), ''),
    case when v_source in ('assignment', 'enrolment', 'other') then v_source
         when tg_op = 'INSERT' then 'enrolment' else 'other' end);
  return null;
end;
$$;

create trigger academy_students_teacher_record_change
  after insert or update of assigned_teacher_id on public.students
  for each row execute function public.academy_students_teacher_record_change();

-- Eligibility ------------------------------------------------------------------------------------------------
-- One teacher for one student: {eligible, reasons: [{code, ...}], warnings: [{code, ...}]}. Internal.
create or replace function public.academy_student_teacher_eligibility(p_student_id uuid, p_teacher_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student record;
  v_teacher record;
  v_missing text[];
  v_reasons jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_tz record;
  v_issue record;
begin
  select s.id, s.program_id, s.teaching_language into v_student from public.students s where s.id = p_student_id;
  select t.id, t.status, t.profile_id into v_teacher from public.teachers t where t.id = p_teacher_id;
  if v_student.id is null or v_teacher.id is null then
    return jsonb_build_object('eligible', false, 'reasons', jsonb_build_array(jsonb_build_object('code', 'not_found')), 'warnings', '[]'::jsonb);
  end if;
  if v_student.program_id is null or v_student.teaching_language is null then
    return jsonb_build_object('eligible', false, 'reasons', jsonb_build_array(jsonb_build_object('code', 'student_context')), 'warnings', '[]'::jsonb);
  end if;

  if v_teacher.status is distinct from 'active' then
    v_reasons := v_reasons || jsonb_build_object('code', 'teacher_inactive', 'severity', 'blocking');
  end if;
  v_missing := coalesce(public.academy_teacher_readiness_missing(p_teacher_id), array[]::text[]);
  if 'account' = any(v_missing) then
    v_reasons := v_reasons || jsonb_build_object('code', 'account', 'severity', 'blocking');
  end if;
  if not public.academy_teacher_qualified(p_teacher_id, v_student.program_id, v_student.teaching_language) then
    v_reasons := v_reasons || jsonb_build_object('code', 'not_qualified', 'severity', 'blocking');
  end if;
  if 'timezone' = any(v_missing) then
    v_reasons := v_reasons || jsonb_build_object('code', 'timezone', 'severity', 'blocking');
  end if;
  if 'availability' = any(v_missing) then
    v_reasons := v_reasons || jsonb_build_object('code', 'availability', 'severity', 'blocking');
  end if;

  -- Relevant availability: the student's active weekly classes over the next two weeks, in each schedule's zone.
  if not ('availability' = any(v_missing)) then
    for v_tz in
      select coalesce(cs.timezone, 'Africa/Cairo') as tz,
        jsonb_agg(jsonb_build_object('dayOfWeek', cs.day_of_week, 'startTime', to_char(cs.start_time, 'HH24:MI'),
          'durationMinutes', coalesce(cs.duration_minutes, 30))) as slots
      from public.class_schedules cs
      where cs.student_id = p_student_id and cs.status = 'active'
      group by 1
    loop
      for v_issue in
        select distinct on (i.problem) i.problem, i.starts_at, count(*) over (partition by i.problem) as occurrences
        from public.academy_schedule_occurrence_issues(p_student_id, p_teacher_id, v_tz.tz, v_tz.slots, current_date, current_date + 13) i
        where i.problem in ('TEACHER_CONFLICT', 'OUTSIDE_TEACHER_HOURS', 'TEACHER_TIME_OFF')
        order by i.problem, i.starts_at
      loop
        if v_issue.problem = 'TEACHER_TIME_OFF' then
          -- Temporary: the regular weekly hours fit; only time off covers these classes. Never blocks.
          v_warnings := v_warnings || jsonb_build_object('code', 'time_off', 'severity', 'temporary',
            'starts_at', v_issue.starts_at, 'timezone', v_tz.tz, 'occurrences', v_issue.occurrences);
        elsif not exists (select 1 from jsonb_array_elements(v_reasons) r
                          where r ->> 'code' = case v_issue.problem when 'TEACHER_CONFLICT' then 'schedule_conflict' else 'outside_hours' end) then
          v_reasons := v_reasons || jsonb_build_object(
            'code', case v_issue.problem when 'TEACHER_CONFLICT' then 'schedule_conflict' else 'outside_hours' end,
            'severity', 'blocking', 'starts_at', v_issue.starts_at, 'timezone', v_tz.tz, 'occurrences', v_issue.occurrences);
        end if;
      end loop;
    end loop;
  end if;

  return jsonb_build_object('eligible', jsonb_array_length(v_reasons) = 0, 'reasons', v_reasons, 'warnings', v_warnings);
end;
$$;

-- Every active teacher (and the current teacher, whatever their state) with eligibility and reasons.
create or replace function public.get_student_teacher_options(p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student record;
  v_teachers jsonb;
  v_history jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select s.id, s.program_id, s.teaching_language, s.assigned_teacher_id into v_student from public.students s where s.id = p_student_id;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(x.item order by (x.item ->> 'eligible')::boolean desc, x.item ->> 'full_name'), '[]'::jsonb) into v_teachers
  from (
    select jsonb_build_object('teacher_id', t.id, 'full_name', t.full_name, 'current', t.id = v_student.assigned_teacher_id,
      'active_students', (select count(*) from public.students s2 where s2.assigned_teacher_id = t.id and s2.status = 'active'))
      || public.academy_student_teacher_eligibility(p_student_id, t.id) as item
    from public.teachers t
    where t.status = 'active' or t.id = v_student.assigned_teacher_id
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object('at', a.created_at, 'from_teacher', ft.full_name, 'to_teacher', tt.full_name,
      'actor', p.full_name, 'reason', a.reason, 'source', a.source) order by a.created_at desc), '[]'::jsonb) into v_history
  from public.student_teacher_assignments a
  left join public.teachers ft on ft.id = a.from_teacher_id
  left join public.teachers tt on tt.id = a.to_teacher_id
  left join public.profiles p on p.id = a.actor_id
  where a.student_id = p_student_id;

  return jsonb_build_object(
    'student_id', v_student.id,
    'current_teacher_id', v_student.assigned_teacher_id,
    'missing_context', to_jsonb(array_remove(array[
      case when v_student.program_id is null then 'program' end,
      case when v_student.teaching_language is null then 'teaching_language' end], null)),
    'active_slots', (select count(*) from public.class_schedules cs where cs.student_id = p_student_id and cs.status = 'active'),
    'teachers', v_teachers,
    'history', v_history);
end;
$$;

-- Assignment -------------------------------------------------------------------------------------------------
create or replace function public.assign_student_teacher(p_student_id uuid, p_teacher_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text;
  v_current uuid;
  v_check jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  v_reason := public.academy_require_reason(p_reason);
  select s.assigned_teacher_id into v_current from public.students s where s.id = p_student_id for update;
  if not found then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  if p_teacher_id is not distinct from v_current then
    raise exception 'NO_CHANGE: This teacher is already assigned.' using errcode = '22023';
  end if;
  if p_teacher_id is not null then
    v_check := public.academy_student_teacher_eligibility(p_student_id, p_teacher_id);
    if not (v_check ->> 'eligible')::boolean then
      raise exception 'TEACHER_NOT_ELIGIBLE: %', (select string_agg(r ->> 'code', ', ') from jsonb_array_elements(v_check -> 'reasons') r)
        using errcode = '22023', hint = (v_check -> 'reasons')::text;
    end if;
  end if;

  perform set_config('academy.teacher_assign_reason', v_reason, true);
  perform set_config('academy.teacher_assign_source', 'assignment', true);
  update public.students set assigned_teacher_id = p_teacher_id, updated_at = now() where id = p_student_id;
  perform set_config('academy.teacher_assign_reason', '', true);
  perform set_config('academy.teacher_assign_source', '', true);

  return jsonb_build_object('student_id', p_student_id, 'from_teacher_id', v_current, 'to_teacher_id', p_teacher_id,
    'warnings', coalesce(v_check -> 'warnings', '[]'::jsonb));
end;
$$;

-- Privileges -------------------------------------------------------------------------------------------------
revoke all on function public.academy_students_teacher_record_change() from public, anon, authenticated;
revoke all on function public.academy_student_teacher_eligibility(uuid, uuid) from public, anon, authenticated;
revoke all on function public.get_student_teacher_options(uuid) from public, anon;
revoke all on function public.assign_student_teacher(uuid, uuid, text) from public, anon;
grant execute on function public.get_student_teacher_options(uuid) to authenticated;
grant execute on function public.assign_student_teacher(uuid, uuid, text) to authenticated;

comment on table public.student_teacher_assignments is 'Phase 5D: append-only history of students.assigned_teacher_id changes from every path, with actor, reason and source.';

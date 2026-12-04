-- Teacher onboarding: one save for a teacher's scheduling setup, and clearer
-- matching results.
--
-- * save_teacher_setup saves the time zone, weekly hours and program–language
--   qualifications in one transaction, using the validation of
--   save_teacher_weekly_availability and save_teacher_qualifications (#47). Either
--   everything is saved or nothing changes. It never creates an account or a
--   teacher: create-user does that, and a retry saves onto the same teacher.
-- * find_eligible_teachers additionally reports, for teachers who do not match
--   the requested program and language, what they ARE qualified for and which
--   general setup items they lack, so staff can tell "not qualified for this
--   request" from "setup incomplete". Matching itself is unchanged.
-- * academy_valid_timezone (Academy Operations) scanned pg_timezone_names on
--   every call (about 20-50 ms), and teacher search calls it several times per
--   teacher, so search time grew with every teacher added. It now looks the name
--   up in a private copy of pg_timezone_names first and falls back to
--   pg_timezone_names for any name not found: the answer is unchanged.
-- * One teacher-matching rule for the dashboard and the server, in both modes:
--   a teacher whose setup is complete (time zone, hours, at least one
--   qualification) can be given a learner only for a program and teaching
--   language they are set up for. Preparation mode keeps the labelled manual
--   choice for teachers whose setup is incomplete. The rule applies to trial and
--   regular booking and teacher reassignment (academy_assert_bookable), and to
--   every write that sets or changes a teacher on students, leads, legacy free
--   trials and weekly schedules (enrollment, recurring schedules, assignment), by
--   triggers that fire only when the teacher changes. Reschedules keep their
--   teacher and are not affected. Existing rows are never touched.
-- * No appointment, teacher record or mode changes. Re-runnable.
-- Requires 20261204100000_academy_timetable_availability.

-- Time zone names, copied from pg_timezone_names (reference data, read only by
-- academy_valid_timezone). A zone added by a later tzdata update is still
-- accepted through the fallback.
create table if not exists public.academy_timezone_names (name text primary key);
alter table public.academy_timezone_names enable row level security;
revoke all on table public.academy_timezone_names from public, anon, authenticated;
insert into public.academy_timezone_names (name) select name from pg_timezone_names on conflict (name) do nothing;

create or replace function public.academy_valid_timezone(p_timezone text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_timezone is not null and (
    exists (select 1 from public.academy_timezone_names where name = p_timezone)
    or exists (select 1 from pg_timezone_names where name = p_timezone)
  );
$$;

create or replace function public.save_teacher_setup(p_teacher_id uuid, p_timezone text, p_windows jsonb, p_qualifications jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_weekly jsonb;
  v_zone text := nullif(btrim(coalesce(p_timezone, '')), '');
begin
  if not public.academy_can_manage_teacher_hours() then
    raise exception 'Only academic administrators can change teacher setup.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.teachers where id = p_teacher_id) then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  if p_windows is not null and jsonb_typeof(p_windows) <> 'array' then
    raise exception 'Hours must be a list.' using errcode = '22023';
  end if;
  if v_zone is null and jsonb_array_length(coalesce(p_windows, '[]'::jsonb)) > 0 then
    raise exception 'Choose the teacher''s time zone before entering weekly hours.' using errcode = '22023';
  end if;

  -- Each part reuses the #47 function, with its own validation; one transaction.
  if p_qualifications is not null then
    perform public.save_teacher_qualifications(p_teacher_id, p_qualifications);
  end if;
  if v_zone is not null then
    v_weekly := public.save_teacher_weekly_availability(p_teacher_id, v_zone, coalesce(p_windows, '[]'::jsonb));
  end if;

  return jsonb_build_object(
    'saved', true,
    'missing', to_jsonb(public.academy_teacher_setup_missing(p_teacher_id)),
    'attention', coalesce(v_weekly -> 'attention', '[]'::jsonb),
    'profile', public.get_teacher_scheduling_profile(p_teacher_id)
  );
end;
$$;

create or replace function public.find_eligible_teachers(
  p_program_id uuid, p_language text, p_from timestamptz, p_to timestamptz, p_duration_minutes integer,
  p_student_id uuid default null, p_lead_id uuid default null, p_exclude_class_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_can_book() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_program_id is null or p_language is null then
    raise exception 'Choose the program and the teaching language first.' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '15 days' then
    raise exception 'Search at most 15 days at a time.' using errcode = '22023';
  end if;

  return (
    with qualified as (
      select t.id, t.profile_id, coalesce(p.full_name, t.full_name) as full_name, t.timezone,
        public.academy_teacher_available_ranges(t.id, p_from, p_to) is not null as configured
      from public.teachers t
      join public.teacher_program_languages q on q.teacher_id = t.id and q.program_id = p_program_id and q.language_code = p_language
      left join public.profiles p on p.id = t.profile_id
      where coalesce(t.status, 'active') = 'active' and (p.id is null or p.status = 'active')
    ),
    ranked as (
      select q.*, (
        select c.starts_at from public.academy_slot_candidates(q.id, p_student_id, p_lead_id, p_from, p_to, p_duration_minutes, p_exclude_class_id) c limit 1
      ) as next_slot
      from qualified q
    )
    select jsonb_build_object(
      'mode', case when public.academy_scheduling_enforced() then 'enforced' else 'prepare' end,
      'qualified_count', (select count(*) from ranked),
      'configured_count', (select count(*) from ranked where configured),
      'with_slot_count', (select count(*) from ranked where next_slot is not null),
      'teachers', coalesce((select jsonb_agg(jsonb_build_object(
          'id', r.id, 'profile_id', r.profile_id, 'full_name', r.full_name, 'timezone', r.timezone, 'configured', r.configured, 'next_slot', r.next_slot,
          'program_id', p_program_id, 'language_code', p_language, 'missing', to_jsonb(public.academy_teacher_setup_missing(r.id, p_program_id, p_language))
        ) order by r.next_slot nulls last, r.full_name) from ranked r), '[]'::jsonb),
      -- Active teachers not set up for this program and language: offered only
      -- as a labelled manual choice while the academy is in prepare mode.
      -- qualified_for and setup_missing tell "not qualified for this request"
      -- apart from "setup incomplete".
      -- (They lack this pair by construction, so the pair's gaps are the general
      -- gaps with 'qualification' added: computed once per teacher.)
      'unqualified', coalesce((select jsonb_agg(jsonb_build_object(
          'id', t.id, 'profile_id', t.profile_id, 'full_name', coalesce(p.full_name, t.full_name), 'timezone', t.timezone,
          'configured', public.academy_teacher_available_ranges(t.id, p_from, p_to) is not null,
          'missing', to_jsonb(array_append(array_remove(g.missing, 'qualification'), 'qualification')),
          'setup_missing', to_jsonb(g.missing),
          'qualified_for', coalesce((select jsonb_agg(jsonb_build_object('program_id', q.program_id, 'program_name', pr.name, 'language_code', q.language_code)
              order by pr.name, q.language_code)
            from public.teacher_program_languages q join public.programs pr on pr.id = q.program_id where q.teacher_id = t.id), '[]'::jsonb)
        ) order by coalesce(p.full_name, t.full_name))
        from public.teachers t left join public.profiles p on p.id = t.profile_id
        cross join lateral (select public.academy_teacher_setup_missing(t.id) as missing) g
        where coalesce(t.status, 'active') = 'active' and (p.id is null or p.status = 'active')
          and not exists (select 1 from ranked r where r.id = t.id)), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- One teacher-matching rule
-- ---------------------------------------------------------------------------

-- 'TEACHER_NOT_QUALIFIED' when the teacher's setup is complete but they are not
-- set up for this program and language (any language of the program when the
-- language was never recorded); null otherwise, including incomplete setup.
create or replace function public.academy_teacher_assignment_problem(p_teacher_id uuid, p_program_id uuid, p_language text)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when p_teacher_id is not null and p_program_id is not null
      and cardinality(coalesce(public.academy_teacher_setup_missing(p_teacher_id), array['unknown'])) = 0
      and not public.academy_teacher_qualified(p_teacher_id, p_program_id, nullif(p_language, ''))
    then 'TEACHER_NOT_QUALIFIED' end;
$$;

create or replace function public.academy_assert_teacher_assignable(p_teacher_id uuid, p_program_id uuid, p_language text)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
begin
  if public.academy_teacher_assignment_problem(p_teacher_id, p_program_id, p_language) is null then
    return;
  end if;
  select coalesce(p.full_name, t.full_name) into v_name
  from public.teachers t left join public.profiles p on p.id = t.profile_id where t.id = p_teacher_id;
  raise exception 'TEACHER_NOT_QUALIFIED: % is not set up to teach % in %.', coalesce(v_name, 'This teacher'),
    coalesce((select name from public.programs where id = p_program_id), 'this program'),
    coalesce((select name_en from public.teaching_languages where code = nullif(p_language, '')), 'any language')
    using errcode = 'P0001', hint = p_teacher_id::text;
end;
$$;

create or replace function public.academy_assert_bookable(
  p_teacher_id uuid, p_program_id uuid, p_language text, p_student_id uuid, p_lead_id uuid,
  p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid, p_require_language boolean default true
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_teacher public.teachers%rowtype;
  v_name text;
  v_program text;
begin
  select * into v_teacher from public.teachers where id = p_teacher_id;
  if v_teacher.id is null or coalesce(v_teacher.status, 'active') <> 'active'
     or exists (select 1 from public.profiles p where p.id = v_teacher.profile_id and p.status <> 'active') then
    raise exception 'Select an active teacher.' using errcode = '22023';
  end if;
  if p_language is not null and not exists (select 1 from public.teaching_languages where code = p_language and active) then
    raise exception 'Unknown teaching language: %.', p_language using errcode = '22023';
  end if;
  if not public.academy_scheduling_enforced() then
    -- Preparation: manual choice only for incomplete setup; a fully configured
    -- teacher must be set up for this program and language (new in onboarding).
    perform public.academy_assert_teacher_assignable(p_teacher_id, p_program_id, p_language);
    perform public.academy_assert_teacher_free(p_teacher_id, p_starts_at, p_duration, p_exclude_class_id);
    perform public.academy_assert_learner_free(p_student_id, p_lead_id, p_starts_at, p_duration, p_exclude_class_id);
    return;
  end if;
  if p_program_id is null then
    raise exception 'PROGRAM_REQUIRED: Choose the program first.' using errcode = '22023';
  end if;
  if p_language is null and p_require_language then
    raise exception 'LANGUAGE_REQUIRED: Choose the teaching language first.' using errcode = '22023';
  end if;
  if not public.academy_teacher_qualified(p_teacher_id, p_program_id, p_language) then
    select coalesce(p.full_name, v_teacher.full_name) into v_name from public.profiles p where p.id = v_teacher.profile_id;
    select name into v_program from public.programs where id = p_program_id;
    raise exception 'TEACHER_NOT_QUALIFIED: % is not set up to teach % in %.', coalesce(v_name, v_teacher.full_name), coalesce(v_program, 'this program'),
      coalesce((select name_en from public.teaching_languages where code = p_language), 'any language')
      using errcode = 'P0001', hint = p_teacher_id::text;
  end if;
  perform public.academy_assert_teacher_hours(p_teacher_id, p_starts_at, p_duration);
  perform public.academy_assert_teacher_free(p_teacher_id, p_starts_at, p_duration, p_exclude_class_id);
  perform public.academy_assert_learner_free(p_student_id, p_lead_id, p_starts_at, p_duration, p_exclude_class_id);
end;
$$;

-- Writes that set or change a teacher outside the booking functions.
create or replace function public.academy_teacher_change_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_teacher uuid;
  v_old uuid;
  v_program uuid;
  v_language text;
begin
  if tg_table_name = 'students' then
    v_teacher := new.assigned_teacher_id;
    v_old := case when tg_op = 'UPDATE' then old.assigned_teacher_id end;
    v_program := new.program_id; v_language := new.teaching_language;
  elsif tg_table_name = 'leads' then
    v_teacher := new.assigned_teacher_id;
    v_old := case when tg_op = 'UPDATE' then old.assigned_teacher_id end;
    v_program := new.program_id; v_language := new.teaching_language;
  elsif tg_table_name = 'free_trials' then
    v_teacher := new.teacher_id;
    v_old := case when tg_op = 'UPDATE' then old.teacher_id end;
    v_program := new.program_id;
    -- A trial with a calendar session uses that session's language (null for
    -- sessions booked before the timetable release); older trials the lead's.
    v_language := case when new.class_id is not null then (select c.teaching_language from public.classes c where c.id = new.class_id)
      else (select l.teaching_language from public.leads l where l.id = new.lead_id) end;
  elsif tg_table_name = 'class_schedules' then
    select t.id into v_teacher from public.teachers t where t.profile_id = new.teacher_profile_id limit 1;
    if tg_op = 'UPDATE' then
      select t.id into v_old from public.teachers t where t.profile_id = old.teacher_profile_id limit 1;
    end if;
    v_program := new.program_id; v_language := new.teaching_language;
  end if;
  if v_teacher is not null and v_teacher is distinct from v_old then
    perform public.academy_assert_teacher_assignable(v_teacher, v_program, v_language);
  end if;
  return null;
end;
$$;

drop trigger if exists academy_students_teacher_match on public.students;
create trigger academy_students_teacher_match after insert or update of assigned_teacher_id on public.students
  for each row execute function public.academy_teacher_change_guard();
drop trigger if exists academy_leads_teacher_match on public.leads;
create trigger academy_leads_teacher_match after insert or update of assigned_teacher_id on public.leads
  for each row execute function public.academy_teacher_change_guard();
drop trigger if exists academy_free_trials_teacher_match on public.free_trials;
create trigger academy_free_trials_teacher_match after insert or update of teacher_id on public.free_trials
  for each row execute function public.academy_teacher_change_guard();
drop trigger if exists academy_class_schedules_teacher_match on public.class_schedules;
create trigger academy_class_schedules_teacher_match after insert or update of teacher_profile_id on public.class_schedules
  for each row execute function public.academy_teacher_change_guard();

-- The dashboard's teacher pickers ask the same question before saving.
create or replace function public.get_teacher_setup_status(p_teacher_id uuid, p_program_id uuid default null, p_language text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_can_book() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'mode', case when public.academy_scheduling_enforced() then 'enforced' else 'prepare' end,
    'teacher_id', p_teacher_id,
    'missing', coalesce(to_jsonb(public.academy_teacher_setup_missing(p_teacher_id, p_program_id, p_language)), '[]'::jsonb),
    'not_qualified', public.academy_teacher_assignment_problem(p_teacher_id, p_program_id, p_language) is not null
  );
end;
$$;

revoke all on function public.academy_teacher_assignment_problem(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.academy_assert_teacher_assignable(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.academy_teacher_change_guard() from public, anon, authenticated;
revoke all on function public.save_teacher_setup(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_teacher_setup(uuid, text, jsonb, jsonb) to authenticated;
revoke all on function public.find_eligible_teachers(uuid, text, timestamptz, timestamptz, integer, uuid, uuid, uuid) from public, anon;
grant execute on function public.find_eligible_teachers(uuid, text, timestamptz, timestamptz, integer, uuid, uuid, uuid) to authenticated;

comment on function public.save_teacher_setup(uuid, text, jsonb, jsonb) is
  'Saves a teacher''s time zone, weekly hours and program–language qualifications in one transaction (academic administrators).';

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

revoke all on function public.save_teacher_setup(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_teacher_setup(uuid, text, jsonb, jsonb) to authenticated;
revoke all on function public.find_eligible_teachers(uuid, text, timestamptz, timestamptz, integer, uuid, uuid, uuid) from public, anon;
grant execute on function public.find_eligible_teachers(uuid, text, timestamptz, timestamptz, integer, uuid, uuid, uuid) to authenticated;

comment on function public.save_teacher_setup(uuid, text, jsonb, jsonb) is
  'Saves a teacher''s time zone, weekly hours and program–language qualifications in one transaction (academic administrators).';

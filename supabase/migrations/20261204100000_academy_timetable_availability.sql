-- Academy timetable, availability and qualified-teacher booking.
--
-- * Teaching languages are stable codes (public.teaching_languages). A teacher's
--   qualification is a (program, language of instruction) pair; nothing is
--   inferred from the free-text specialization or languages fields.
-- * Teachers' weekly hours are wall-clock windows in the teacher's own IANA zone
--   (teachers.timezone), plus dated exceptions (time off, part-day time off,
--   extra window) on the teacher's local calendar.
-- * Learner availability is a preference (lead or student), never a booking.
--   It is copied to the student when a lead enrolls.
-- * public.academy_appointments() is the one de-duplicated list of dated
--   appointments: every classes row (regular and trial) plus legacy free_trials
--   that predate Academy Operations and have no classes row.
-- * One rule decides whether a slot is bookable: the teacher's available ranges
--   (academy_teacher_available_ranges) and no overlapping active appointment for
--   the teacher or the learner (academy_find_slot_conflict). Slot search and
--   every booking entry point use these same functions; a trigger on classes
--   applies the conflict rule to any other write as well.
-- * Bookings are serialized per teacher and per learner with transaction
--   advisory locks, so two concurrent bookings cannot both pass.
-- * Existing appointments are never changed or hidden by this migration.
-- * The migration installs PREPARE mode: hours and qualifications are recorded
--   and shown but do not block bookings until an administrator switches to
--   enforced (set_scheduling_mode). Double-booking is refused in both modes.
-- * Re-runnable: applying this file to a database that already has an earlier
--   revision of it upgrades that database in place (staging) without touching
--   appointments, teacher setup or guest links.
-- Requires the Academy Operations migrations (20261201085000..20261201150000).

-- ---------------------------------------------------------------------------
-- 1. Reference data and columns
-- ---------------------------------------------------------------------------

create table if not exists public.teaching_languages (
  code text primary key check (code ~ '^[a-z]{2,3}$'),
  name_en text not null,
  name_ar text not null,
  sort_order integer not null default 100,
  active boolean not null default true
);

insert into public.teaching_languages (code, name_en, name_ar, sort_order) values
  ('ar', 'Arabic', 'العربية', 10),
  ('en', 'English', 'الإنجليزية', 20),
  ('fr', 'French', 'الفرنسية', 30),
  ('ur', 'Urdu', 'الأردية', 40),
  ('tr', 'Turkish', 'التركية', 50),
  ('de', 'German', 'الألمانية', 60),
  ('es', 'Spanish', 'الإسبانية', 70),
  ('it', 'Italian', 'الإيطالية', 80)
on conflict (code) do nothing;

alter table public.leads
  add column if not exists teaching_language text references public.teaching_languages(code),
  add column if not exists timezone text;
alter table public.students
  add column if not exists teaching_language text references public.teaching_languages(code);
alter table public.classes
  add column if not exists teaching_language text references public.teaching_languages(code);
alter table public.class_schedules
  add column if not exists teaching_language text references public.teaching_languages(code);

comment on column public.leads.teaching_language is 'Requested language of instruction (teaching_languages.code), distinct from the subject.';
comment on column public.students.teaching_language is 'Language of instruction (teaching_languages.code); copied from the lead on enrollment.';
comment on column public.classes.teaching_language is 'Language of instruction booked for this session; null for sessions booked before the timetable release.';

-- Which programs a teacher teaches, and in which language of instruction.
create table if not exists public.teacher_program_languages (
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  program_id uuid not null references public.programs(id) on delete cascade,
  language_code text not null references public.teaching_languages(code),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (teacher_id, program_id, language_code)
);
create index if not exists teacher_program_languages_match_idx on public.teacher_program_languages(program_id, language_code);

-- Normal weekly teaching hours, in the teacher's own zone (teachers.timezone).
-- weekday: 0 = Sunday ... 6 = Saturday. end_time may be 24:00.
create table if not exists public.teacher_weekly_availability (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint teacher_weekly_availability_order check (end_time > start_time)
);
create index if not exists teacher_weekly_availability_teacher_idx on public.teacher_weekly_availability(teacher_id, weekday);

-- One-date changes on the teacher's local calendar. time_off without times is
-- the whole day; time_off with times is a part day (a shortened day); extra
-- adds a window outside the weekly pattern.
create table if not exists public.teacher_availability_exceptions (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  exception_date date not null,
  kind text not null check (kind in ('time_off', 'extra')),
  start_time time,
  end_time time,
  note text check (note is null or length(note) <= 500),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint teacher_availability_exceptions_times check (
    (start_time is null) = (end_time is null)
    and (start_time is null or end_time > start_time)
    and (kind = 'time_off' or start_time is not null)
  )
);
create index if not exists teacher_availability_exceptions_teacher_idx on public.teacher_availability_exceptions(teacher_id, exception_date);

-- Learner preferences (never bookings). Exactly one owner: a lead or a student.
create table if not exists public.learner_availability (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references public.leads(id) on delete cascade,
  student_id uuid references public.students(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  timezone text not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint learner_availability_one_owner check (num_nonnulls(lead_id, student_id) = 1),
  constraint learner_availability_order check (end_time > start_time)
);
create index if not exists learner_availability_lead_idx on public.learner_availability(lead_id) where lead_id is not null;
create index if not exists learner_availability_student_idx on public.learner_availability(student_id) where student_id is not null;

-- Recurring occurrences that the rolling horizon extension could not create
-- because the slot was already taken. Listed for staff; never silently dropped.
create table if not exists public.schedule_occurrence_skips (
  schedule_id uuid not null references public.class_schedules(id) on delete cascade,
  class_date date not null,
  reason text not null,
  conflict_class_id uuid references public.classes(id) on delete set null,
  detected_at timestamptz not null default now(),
  primary key (schedule_id, class_date)
);

alter table public.teaching_languages enable row level security;
alter table public.teacher_program_languages enable row level security;
alter table public.teacher_weekly_availability enable row level security;
alter table public.teacher_availability_exceptions enable row level security;
alter table public.learner_availability enable row level security;
alter table public.schedule_occurrence_skips enable row level security;

-- Reads only; every write goes through the RPCs below.
revoke all on table public.teaching_languages, public.teacher_program_languages, public.teacher_weekly_availability,
  public.teacher_availability_exceptions, public.learner_availability, public.schedule_occurrence_skips from anon, authenticated;
grant select on table public.teaching_languages, public.teacher_program_languages, public.teacher_weekly_availability,
  public.teacher_availability_exceptions, public.learner_availability, public.schedule_occurrence_skips to authenticated;

drop policy if exists "Signed-in users read teaching languages" on public.teaching_languages;
create policy "Signed-in users read teaching languages" on public.teaching_languages for select to authenticated using (true);

drop policy if exists "Operations staff read teacher qualifications" on public.teacher_program_languages;
create policy "Operations staff read teacher qualifications" on public.teacher_program_languages for select to authenticated
  using (public.academy_can_view_operations() or teacher_id = public.current_teacher_id());
drop policy if exists "Operations staff read teacher hours" on public.teacher_weekly_availability;
create policy "Operations staff read teacher hours" on public.teacher_weekly_availability for select to authenticated
  using (public.academy_can_view_operations() or teacher_id = public.current_teacher_id());
drop policy if exists "Operations staff read teacher exceptions" on public.teacher_availability_exceptions;
create policy "Operations staff read teacher exceptions" on public.teacher_availability_exceptions for select to authenticated
  using (public.academy_can_view_operations() or teacher_id = public.current_teacher_id());
drop policy if exists "Booking staff read learner availability" on public.learner_availability;
create policy "Booking staff read learner availability" on public.learner_availability for select to authenticated
  using (public.academy_can_manage_trials() or public.academy_can_manage_classes() or public.academy_can_enroll());
drop policy if exists "Academic staff read schedule skips" on public.schedule_occurrence_skips;
create policy "Academic staff read schedule skips" on public.schedule_occurrence_skips for select to authenticated
  using (public.academy_can_manage_classes());

-- ---------------------------------------------------------------------------
-- 2. Roles
-- ---------------------------------------------------------------------------

-- Teacher hours and qualifications: academic administrators.
create or replace function public.academy_can_manage_teacher_hours()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'academic_manager']); $$;

-- Slot search and booking: admissions (trials) and academic administrators (classes).
create or replace function public.academy_can_book()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_can_manage_trials() or public.academy_can_manage_classes() or public.academy_can_enroll(); $$;

-- ---------------------------------------------------------------------------
-- 2b. Scheduling rules mode: prepare, then enforced
-- ---------------------------------------------------------------------------

-- prepare (the state this migration installs): teacher hours, program and
--   teaching-language qualifications are recorded, shown and checked, but do
--   not block a booking; staff make an explicit manual choice instead.
-- enforced: they block every booking entry point.
-- Teacher and learner double-booking is refused in both modes. Only an
-- administrator changes the mode (set_scheduling_mode), and every change is
-- logged. A missing row means prepare.
create table if not exists public.academy_scheduling_mode (
  id boolean primary key default true check (id),
  mode text not null default 'prepare' check (mode in ('prepare', 'enforced')),
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now(),
  note text
);
insert into public.academy_scheduling_mode (id, mode, note) values (true, 'prepare', 'Installed by the timetable migration')
on conflict (id) do nothing;

create table if not exists public.academy_scheduling_mode_history (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('prepare', 'enforced')),
  previous_mode text,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now(),
  note text,
  open_items jsonb
);

alter table public.academy_scheduling_mode enable row level security;
alter table public.academy_scheduling_mode_history enable row level security;
revoke all on table public.academy_scheduling_mode, public.academy_scheduling_mode_history from public, anon, authenticated;
grant select on table public.academy_scheduling_mode, public.academy_scheduling_mode_history to authenticated;
drop policy if exists "Signed-in users read the scheduling mode" on public.academy_scheduling_mode;
create policy "Signed-in users read the scheduling mode" on public.academy_scheduling_mode for select to authenticated using (true);
drop policy if exists "Administrators read scheduling mode history" on public.academy_scheduling_mode_history;
create policy "Administrators read scheduling mode history" on public.academy_scheduling_mode_history for select to authenticated
  using (public.academy_has_role(array['super_admin', 'admin']));

create or replace function public.academy_scheduling_enforced()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce((select m.mode = 'enforced' from public.academy_scheduling_mode m where m.id), false); $$;

-- ---------------------------------------------------------------------------
-- 3. Time ranges
-- ---------------------------------------------------------------------------

-- A wall-clock window on one local date as an instant range. Empty when the
-- window does not exist on that date (inside a daylight-saving gap).
create or replace function public.academy_local_range(p_date date, p_start time, p_end time, p_timezone text)
returns tstzrange
language sql
stable
set search_path = public, pg_temp
as $$
  select case when x.l < x.u then tstzrange(x.l, x.u, '[)') else 'empty'::tstzrange end
  from (select (p_date + coalesce(p_start, time '00:00')) at time zone p_timezone as l,
               (p_date + coalesce(p_end, time '24:00')) at time zone p_timezone as u) x;
$$;

-- When the teacher can teach between two instants, or null when hours were
-- never configured (no zone, or neither weekly hours nor an extra window).
create or replace function public.academy_teacher_available_ranges(
  p_teacher_id uuid, p_from timestamptz, p_to timestamptz, p_apply_exceptions boolean default true
)
returns tstzmultirange
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_tz text;
  v_first date;
  v_last date;
  v_weekly tstzmultirange;
  v_off tstzmultirange;
  v_extra tstzmultirange;
begin
  select timezone into v_tz from public.teachers where id = p_teacher_id;
  if v_tz is null or not public.academy_valid_timezone(v_tz) then
    return null;
  end if;
  if not exists (select 1 from public.teacher_weekly_availability where teacher_id = p_teacher_id)
     and not exists (select 1 from public.teacher_availability_exceptions where teacher_id = p_teacher_id and kind = 'extra') then
    return null;
  end if;

  v_first := (p_from at time zone v_tz)::date - 1;
  v_last := (p_to at time zone v_tz)::date + 1;

  select coalesce(range_agg(public.academy_local_range(v_first + i, w.start_time, w.end_time, v_tz)), '{}'::tstzmultirange)
  into v_weekly
  from generate_series(0, v_last - v_first) i
  join public.teacher_weekly_availability w on w.teacher_id = p_teacher_id and w.weekday = extract(dow from v_first + i)::integer;

  if p_apply_exceptions then
    select coalesce(range_agg(public.academy_local_range(e.exception_date, e.start_time, e.end_time, v_tz)) filter (where e.kind = 'time_off'), '{}'::tstzmultirange),
           coalesce(range_agg(public.academy_local_range(e.exception_date, e.start_time, e.end_time, v_tz)) filter (where e.kind = 'extra'), '{}'::tstzmultirange)
    into v_off, v_extra
    from public.teacher_availability_exceptions e
    where e.teacher_id = p_teacher_id and e.exception_date between v_first and v_last;
    -- An explicit extra window wins over time off on the same date.
    v_weekly := (v_weekly - v_off) + v_extra;
  end if;

  return v_weekly * tstzmultirange(tstzrange(p_from, p_to, '[)'));
end;
$$;

-- The learner's preferred times, or null when unknown. A student without its
-- own rows falls back to its lead's rows.
create or replace function public.academy_learner_available_ranges(p_student_id uuid, p_lead_id uuid, p_from timestamptz, p_to timestamptz)
returns tstzmultirange
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead uuid := p_lead_id;
  v_use_student boolean := false;
  v_result tstzmultirange;
begin
  if p_student_id is not null then
    v_use_student := exists (select 1 from public.learner_availability where student_id = p_student_id);
    if not v_use_student and v_lead is null then
      select lead_id into v_lead from public.students where id = p_student_id;
    end if;
  end if;
  if not v_use_student and (v_lead is null or not exists (select 1 from public.learner_availability where lead_id = v_lead)) then
    return null;
  end if;

  select coalesce(range_agg(public.academy_local_range(d.local_date, w.start_time, w.end_time, w.timezone)), '{}'::tstzmultirange)
  into v_result
  from public.learner_availability w
  cross join lateral (
    select ((p_from at time zone w.timezone)::date - 1 + i) as local_date
    from generate_series(0, ((p_to at time zone w.timezone)::date - (p_from at time zone w.timezone)::date) + 2) i
  ) d
  where (case when v_use_student then w.student_id = p_student_id else w.lead_id = v_lead end)
    and public.academy_valid_timezone(w.timezone)
    and w.weekday = extract(dow from d.local_date)::integer;

  return v_result * tstzmultirange(tstzrange(p_from, p_to, '[)'));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Identity and the de-duplicated appointment list
-- ---------------------------------------------------------------------------

-- The same learner across the lead -> student transition (students.lead_id).
-- For a student: that student plus its lead's appointments not yet tied to
-- another student. For a lead: the lead plus the student(s) it became.
create or replace function public.academy_learner_scope(
  p_student_id uuid, p_lead_id uuid, out student_ids uuid[], out lead_ids uuid[], out lock_key text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead uuid := p_lead_id;
begin
  if p_student_id is not null and v_lead is null then
    select lead_id into v_lead from public.students where id = p_student_id;
  end if;
  lead_ids := case when v_lead is null then '{}'::uuid[] else array[v_lead] end;
  if p_student_id is not null then
    student_ids := array[p_student_id];
  else
    select coalesce(array_agg(id), '{}'::uuid[]) into student_ids from public.students where v_lead is not null and lead_id = v_lead;
  end if;
  lock_key := case when coalesce(v_lead, p_student_id) is null then null
    else 'academy-learner-slot:' || coalesce(v_lead, p_student_id)::text end;
end;
$$;

-- Every dated appointment overlapping [p_from, p_to): one row per booking.
create or replace function public.academy_appointments(p_from timestamptz, p_to timestamptz)
returns table (
  appointment_id text, source text, class_id uuid, trial_id uuid, session_type text, status text, active boolean,
  teacher_id uuid, student_id uuid, lead_id uuid, program_id uuid, teaching_language text,
  starts_at timestamptz, ends_at timestamptz, timezone text, duration_minutes integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select 'class:' || c.id::text, 'class', c.id, ft.id, c.session_type, c.status::text,
    c.status::text in ('scheduled', 'rescheduled', 'live'),
    c.teacher_id, coalesce(c.student_id, ft.student_id), coalesce(c.lead_id, ft.lead_id), c.program_id, c.teaching_language,
    c.starts_at, c.starts_at + make_interval(mins => greatest(coalesce(c.duration_minutes, 30), 1)), c.timezone,
    greatest(coalesce(c.duration_minutes, 30), 1)
  from public.classes c
  left join public.free_trials ft on ft.class_id = c.id
  where c.starts_at is not null
    and c.starts_at < p_to
    and c.starts_at > p_from - interval '10 hours'
    and c.starts_at + make_interval(mins => greatest(coalesce(c.duration_minutes, 30), 1)) > p_from
  union all
  -- Trials booked before Academy Operations have no classes row.
  select 'trial:' || x.id::text, 'legacy_trial', null::uuid, x.id, 'trial', x.status_text, x.status_text in ('scheduled', 'rescheduled'),
    x.teacher_id, x.student_id, x.lead_id, x.program_id, null::text, x.starts_at, x.starts_at + make_interval(mins => x.duration), x.tz, x.duration
  from (
    select ft.id, ft.teacher_id, ft.student_id, ft.lead_id, ft.program_id, ft.status::text as status_text,
      ((ft.trial_date + ft.trial_time) at time zone (case when public.academy_valid_timezone(ft.timezone) then ft.timezone else 'Africa/Cairo' end)) as starts_at,
      greatest(coalesce(ft.duration_minutes, 30), 1) as duration,
      case when public.academy_valid_timezone(ft.timezone) then ft.timezone else 'Africa/Cairo' end as tz
    from public.free_trials ft
    where ft.class_id is null and ft.trial_date is not null and ft.trial_time is not null
      and ft.trial_date between (p_from at time zone 'UTC')::date - 2 and (p_to at time zone 'UTC')::date + 2
  ) x
  where x.starts_at < p_to and x.starts_at + make_interval(mins => x.duration) > p_from;
$$;

-- ---------------------------------------------------------------------------
-- 5. The conflict rule
-- ---------------------------------------------------------------------------

-- The first active appointment that overlaps [p_starts_at, +duration) for the
-- teacher (kind 'teacher') or the learner (kind 'learner'). Takes the teacher
-- lock, then the learner lock, so concurrent bookings are serialized.
create or replace function public.academy_find_slot_conflict(
  p_teacher_id uuid, p_student_id uuid, p_lead_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid,
  p_lock boolean default true
)
returns table (kind text, class_id uuid, trial_id uuid, starts_at timestamptz, timezone text, session_type text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_scope record;
  v_end timestamptz := p_starts_at + make_interval(mins => greatest(coalesce(p_duration, 30), 1));
begin
  select * into v_scope from public.academy_learner_scope(p_student_id, p_lead_id);

  if p_lock then
    if p_teacher_id is not null then
      perform pg_advisory_xact_lock(hashtextextended('academy-teacher-slot:' || p_teacher_id::text, 0));
    end if;
    if v_scope.lock_key is not null and (p_student_id is not null or p_lead_id is not null) then
      perform pg_advisory_xact_lock(hashtextextended(v_scope.lock_key, 0));
    end if;
  end if;

  if p_teacher_id is not null then
    return query
      select 'teacher'::text, a.class_id, a.trial_id, a.starts_at, a.timezone, a.session_type
      from public.academy_appointments(p_starts_at, v_end) a
      where a.active and a.teacher_id = p_teacher_id and (p_exclude_class_id is null or a.class_id is distinct from p_exclude_class_id)
      order by a.starts_at limit 1;
    if found then
      return;
    end if;
  end if;

  if p_student_id is not null or p_lead_id is not null then
    return query
      select 'learner'::text, a.class_id, a.trial_id, a.starts_at, a.timezone, a.session_type
      from public.academy_appointments(p_starts_at, v_end) a
      where a.active and (p_exclude_class_id is null or a.class_id is distinct from p_exclude_class_id)
        and (a.student_id = any(v_scope.student_ids)
          or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))
      order by a.starts_at limit 1;
  end if;
end;
$$;

create or replace function public.academy_raise_slot_conflict(p_kind text, p_class_id uuid, p_trial_id uuid, p_starts_at timestamptz, p_timezone text)
returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if p_kind = 'teacher' then
    raise exception 'TEACHER_CONFLICT: The teacher already has a session at % (%).',
      to_char(p_starts_at at time zone p_timezone, 'YYYY-MM-DD HH24:MI'), p_timezone
      using errcode = 'P0001', hint = coalesce(p_class_id, p_trial_id)::text;
  end if;
  raise exception 'STUDENT_CONFLICT: The learner already has a session at % (%).',
    to_char(p_starts_at at time zone p_timezone, 'YYYY-MM-DD HH24:MI'), p_timezone
    using errcode = 'P0001', hint = coalesce(p_class_id, p_trial_id)::text;
end;
$$;

-- Kept signatures (used by the session RPCs): now on the shared rule, with
-- legacy trials and the lead -> student identity included.
create or replace function public.academy_assert_teacher_free(p_teacher_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_conflict record;
begin
  select * into v_conflict from public.academy_find_slot_conflict(p_teacher_id, null, null, p_starts_at, p_duration, p_exclude_class_id);
  if v_conflict.kind is not null then
    perform public.academy_raise_slot_conflict(v_conflict.kind, v_conflict.class_id, v_conflict.trial_id, v_conflict.starts_at, v_conflict.timezone);
  end if;
end;
$$;

create or replace function public.academy_assert_learner_free(p_student_id uuid, p_lead_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_conflict record;
begin
  if p_student_id is null and p_lead_id is null then
    return;
  end if;
  select * into v_conflict from public.academy_find_slot_conflict(null, p_student_id, p_lead_id, p_starts_at, p_duration, p_exclude_class_id);
  if v_conflict.kind is not null then
    perform public.academy_raise_slot_conflict('learner', v_conflict.class_id, v_conflict.trial_id, v_conflict.starts_at, v_conflict.timezone);
  end if;
end;
$$;

create or replace function public.academy_assert_student_free(p_student_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.academy_assert_learner_free(p_student_id, null, p_starts_at, p_duration, p_exclude_class_id);
end;
$$;

-- Teacher hours: 'AVAILABILITY_NOT_CONFIGURED', 'TEACHER_TIME_OFF',
-- 'OUTSIDE_TEACHER_HOURS' or null when the whole session fits.
create or replace function public.academy_teacher_hours_problem(p_teacher_id uuid, p_starts_at timestamptz, p_duration integer)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_slot tstzrange := tstzrange(p_starts_at, p_starts_at + make_interval(mins => greatest(coalesce(p_duration, 30), 1)), '[)');
  v_ranges tstzmultirange;
begin
  v_ranges := public.academy_teacher_available_ranges(p_teacher_id, lower(v_slot) - interval '1 day', upper(v_slot) + interval '1 day');
  if v_ranges is null then
    return 'AVAILABILITY_NOT_CONFIGURED';
  end if;
  if v_ranges @> v_slot then
    return null;
  end if;
  if coalesce(public.academy_teacher_available_ranges(p_teacher_id, lower(v_slot) - interval '1 day', upper(v_slot) + interval '1 day', false) @> v_slot, false) then
    return 'TEACHER_TIME_OFF';
  end if;
  return 'OUTSIDE_TEACHER_HOURS';
end;
$$;

create or replace function public.academy_assert_teacher_hours(p_teacher_id uuid, p_starts_at timestamptz, p_duration integer)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_problem text := public.academy_teacher_hours_problem(p_teacher_id, p_starts_at, p_duration);
  v_tz text;
  v_name text;
begin
  if v_problem is null then
    return;
  end if;
  select coalesce(p.full_name, t.full_name), coalesce(t.timezone, 'Africa/Cairo') into v_name, v_tz
  from public.teachers t left join public.profiles p on p.id = t.profile_id where t.id = p_teacher_id;
  if v_problem = 'AVAILABILITY_NOT_CONFIGURED' then
    raise exception 'AVAILABILITY_NOT_CONFIGURED: % has no teaching hours set up yet. Add their weekly hours on the teacher record first.', v_name
      using errcode = 'P0001', hint = p_teacher_id::text;
  end if;
  raise exception '%: % to % on % (%) is outside %''s %.', v_problem,
    to_char(p_starts_at at time zone v_tz, 'HH24:MI'),
    to_char((p_starts_at + make_interval(mins => greatest(coalesce(p_duration, 30), 1))) at time zone v_tz, 'HH24:MI'),
    to_char(p_starts_at at time zone v_tz, 'YYYY-MM-DD'), v_tz, v_name,
    case when v_problem = 'TEACHER_TIME_OFF' then 'availability for that date (time off)' else 'working hours' end
    using errcode = 'P0001', hint = p_teacher_id::text;
end;
$$;

create or replace function public.academy_teacher_qualified(p_teacher_id uuid, p_program_id uuid, p_language text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.teacher_program_languages q
    where q.teacher_id = p_teacher_id and q.program_id = p_program_id
      and (p_language is null or q.language_code = p_language)
  );
$$;

-- What a teacher's setup still lacks: 'timezone', 'hours' (no weekly window and
-- no extra window from today on) and 'qualification' (for this program and
-- language; with no program, no qualification at all). Empty when complete.
create or replace function public.academy_teacher_setup_missing(p_teacher_id uuid, p_program_id uuid default null, p_language text default null)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select array_remove(array[
    case when t.timezone is null or not public.academy_valid_timezone(t.timezone) then 'timezone' end,
    case when not exists (select 1 from public.teacher_weekly_availability w where w.teacher_id = t.id)
      and not exists (select 1 from public.teacher_availability_exceptions e where e.teacher_id = t.id and e.kind = 'extra' and e.exception_date >= current_date - 1)
      then 'hours' end,
    case when p_program_id is null and not exists (select 1 from public.teacher_program_languages q where q.teacher_id = t.id) then 'qualification'
      when p_program_id is not null and not public.academy_teacher_qualified(t.id, p_program_id, p_language) then 'qualification' end
  ], null)
  from public.teachers t where t.id = p_teacher_id;
$$;

-- Everything a new booking must satisfy, in the order staff would fix it.
-- p_language null with p_require_language false accepts any qualified language
-- (enrollment of a learner whose language was never recorded).
-- In prepare mode only the active teacher and the two calendars are checked.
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

-- ---------------------------------------------------------------------------
-- 6. The guard on every classes write
-- ---------------------------------------------------------------------------

-- Any insert or change that makes a session occupy a time is checked against
-- the shared conflict rule, whichever screen or function wrote it. Inside the
-- rolling horizon extension (materialize_scheduled_classes) a taken slot skips
-- that one occurrence and records it in schedule_occurrence_skips instead of
-- failing a page load; everywhere else it is an error.
create or replace function public.academy_classes_slot_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_conflict record;
begin
  if new.status::text not in ('scheduled', 'rescheduled', 'live') or new.starts_at is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status::text in ('scheduled', 'rescheduled', 'live')
     and (new.starts_at, new.duration_minutes, new.teacher_id, new.student_id, new.lead_id)
         is not distinct from (old.starts_at, old.duration_minutes, old.teacher_id, old.student_id, old.lead_id) then
    return new;
  end if;
  -- Upsert of an occurrence that already exists: the update that follows is checked.
  if tg_op = 'INSERT' and new.schedule_id is not null
     and exists (select 1 from public.classes c where c.schedule_id = new.schedule_id and c.class_date = new.class_date) then
    return new;
  end if;

  select * into v_conflict
  from public.academy_find_slot_conflict(new.teacher_id, new.student_id, new.lead_id, new.starts_at, coalesce(new.duration_minutes, 30),
    case when tg_op = 'UPDATE' then new.id end);
  if v_conflict.kind is null then
    return new;
  end if;

  if new.schedule_id is not null and current_setting('musliman.schedule_conflicts', true) = 'skip' then
    insert into public.schedule_occurrence_skips (schedule_id, class_date, reason, conflict_class_id, detected_at)
    values (new.schedule_id, new.class_date, case when v_conflict.kind = 'teacher' then 'TEACHER_CONFLICT' else 'STUDENT_CONFLICT' end, v_conflict.class_id, now())
    on conflict (schedule_id, class_date) do update
      set reason = excluded.reason, conflict_class_id = excluded.conflict_class_id, detected_at = excluded.detected_at;
    return null;
  end if;

  perform public.academy_raise_slot_conflict(v_conflict.kind, v_conflict.class_id, v_conflict.trial_id, v_conflict.starts_at, v_conflict.timezone);
  return null;
end;
$$;

-- Fires after academy_classes_before_write (alphabetical), which sets starts_at.
drop trigger if exists academy_classes_slot_guard on public.classes;
create trigger academy_classes_slot_guard before insert or update on public.classes
  for each row execute function public.academy_classes_slot_guard();

-- A new student keeps the lead's teaching language and availability.
create or replace function public.academy_students_carry_lead_preferences()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' and new.lead_id is not null then
    if not exists (select 1 from public.learner_availability where student_id = new.id) then
      insert into public.learner_availability (student_id, weekday, start_time, end_time, timezone, updated_by, updated_at)
      select new.id, weekday, start_time, end_time, timezone, auth.uid(), now()
      from public.learner_availability where lead_id = new.lead_id;
    end if;
  end if;
  return null;
end;
$$;

create or replace function public.academy_students_before_insert_language()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.lead_id is not null and (new.teaching_language is null or new.timezone is null) then
    select coalesce(new.teaching_language, l.teaching_language), coalesce(new.timezone, l.timezone)
    into new.teaching_language, new.timezone
    from public.leads l where l.id = new.lead_id;
  end if;
  return new;
end;
$$;

drop trigger if exists academy_students_before_insert_language on public.students;
create trigger academy_students_before_insert_language before insert on public.students
  for each row execute function public.academy_students_before_insert_language();
drop trigger if exists academy_students_carry_lead_preferences on public.students;
create trigger academy_students_carry_lead_preferences after insert on public.students
  for each row execute function public.academy_students_carry_lead_preferences();

-- ---------------------------------------------------------------------------
-- 7. Slot search
-- ---------------------------------------------------------------------------

-- Bookable starts for one teacher (and learner) between two instants, on a
-- p_step grid: the whole session inside the teacher's ranges, inside the
-- learner's preferred times when those are known, and overlapping no active
-- appointment of either. learner_confirmed is false when learner availability
-- is unknown. The same functions decide the final booking.
create or replace function public.academy_slot_candidates(
  p_teacher_id uuid, p_student_id uuid, p_lead_id uuid, p_from timestamptz, p_to timestamptz,
  p_duration integer, p_exclude_class_id uuid, p_step integer default 15
)
returns table (starts_at timestamptz, learner_confirmed boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_duration interval := make_interval(mins => greatest(coalesce(p_duration, 30), 1));
  v_step interval := make_interval(mins => greatest(coalesce(p_step, 15), 5));
  v_teacher tstzmultirange;
  v_learner tstzmultirange;
  v_busy tstzmultirange;
  v_scope record;
  v_from timestamptz := greatest(p_from, now());
  v_first timestamptz;
begin
  v_teacher := public.academy_teacher_available_ranges(p_teacher_id, p_from, p_to);
  if v_teacher is null or v_from >= p_to then
    return;
  end if;
  v_learner := public.academy_learner_available_ranges(p_student_id, p_lead_id, p_from, p_to);
  select * into v_scope from public.academy_learner_scope(p_student_id, p_lead_id);

  select coalesce(range_agg(tstzrange(a.starts_at, a.ends_at, '[)')), '{}'::tstzmultirange) into v_busy
  from public.academy_appointments(p_from, p_to) a
  where a.active and (p_exclude_class_id is null or a.class_id is distinct from p_exclude_class_id)
    and (a.teacher_id = p_teacher_id
      or ((p_student_id is not null or p_lead_id is not null)
        and (a.student_id = any(v_scope.student_ids)
          or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))));

  -- First grid point at or after v_from (the grid is aligned to UTC, which is
  -- aligned to every zone's quarter hours).
  v_first := to_timestamp(ceil(extract(epoch from v_from) / extract(epoch from v_step)) * extract(epoch from v_step));

  return query
    select g.s, v_learner is not null
    from generate_series(v_first, p_to - v_duration, v_step) as g(s)
    where v_teacher @> tstzrange(g.s, g.s + v_duration, '[)')
      and not (v_busy && tstzrange(g.s, g.s + v_duration, '[)'))
      and (v_learner is null or v_learner @> tstzrange(g.s, g.s + v_duration, '[)'))
    order by g.s;
end;
$$;

create or replace function public.find_available_slots(
  p_teacher_id uuid, p_from timestamptz, p_to timestamptz, p_duration_minutes integer,
  p_student_id uuid default null, p_lead_id uuid default null, p_exclude_class_id uuid default null, p_step_minutes integer default 15
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_teacher public.teachers%rowtype;
  v_ranges tstzmultirange;
  v_learner tstzmultirange;
  v_scope record;
  v_learner_tz text;
begin
  if not public.academy_can_book() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '15 days' then
    raise exception 'Search at most 15 days at a time.' using errcode = '22023';
  end if;
  if coalesce(p_duration_minutes, 0) not between 10 and 240 then
    raise exception 'Duration must be between 10 and 240 minutes.' using errcode = '22023';
  end if;
  select * into v_teacher from public.teachers where id = p_teacher_id;
  if v_teacher.id is null then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;

  v_ranges := public.academy_teacher_available_ranges(p_teacher_id, p_from, p_to);
  v_learner := public.academy_learner_available_ranges(p_student_id, p_lead_id, p_from, p_to);
  select * into v_scope from public.academy_learner_scope(p_student_id, p_lead_id);
  select coalesce(
    (select s.timezone from public.students s where s.id = p_student_id),
    (select l.timezone from public.leads l where l.id = coalesce(p_lead_id, (select lead_id from public.students where id = p_student_id))),
    (select la.timezone from public.learner_availability la
      where la.student_id = p_student_id or la.lead_id = coalesce(p_lead_id, (select lead_id from public.students where id = p_student_id)) limit 1)
  ) into v_learner_tz;

  return jsonb_build_object(
    'teacher_id', v_teacher.id,
    'teacher_timezone', v_teacher.timezone,
    'teacher_configured', v_ranges is not null,
    'teacher_missing', to_jsonb(array_remove(public.academy_teacher_setup_missing(v_teacher.id), 'qualification')),
    'mode', case when public.academy_scheduling_enforced() then 'enforced' else 'prepare' end,
    'learner_known', v_learner is not null,
    'learner_timezone', v_learner_tz,
    'duration_minutes', p_duration_minutes,
    'available', coalesce((select jsonb_agg(jsonb_build_array(lower(r), upper(r)) order by lower(r)) from unnest(v_ranges) r), '[]'::jsonb),
    'learner_available', coalesce((select jsonb_agg(jsonb_build_array(lower(r), upper(r)) order by lower(r)) from unnest(v_learner) r), '[]'::jsonb),
    -- Occupied times only: who the other learner is stays private here.
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object(
        'starts_at', a.starts_at, 'ends_at', a.ends_at, 'session_type', a.session_type,
        'teacher', a.teacher_id = p_teacher_id,
        'learner', (p_student_id is not null or p_lead_id is not null) and (a.student_id = any(v_scope.student_ids)
          or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))
      ) order by a.starts_at)
      from public.academy_appointments(p_from, p_to) a
      where a.active and (p_exclude_class_id is null or a.class_id is distinct from p_exclude_class_id)
        and (a.teacher_id = p_teacher_id
          or ((p_student_id is not null or p_lead_id is not null) and (a.student_id = any(v_scope.student_ids)
            or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))))
    ), '[]'::jsonb),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object('starts_at', c.starts_at, 'learner_confirmed', c.learner_confirmed) order by c.starts_at)
      from public.academy_slot_candidates(p_teacher_id, p_student_id, p_lead_id, p_from, p_to, p_duration_minutes, p_exclude_class_id, p_step_minutes) c
    ), '[]'::jsonb)
  );
end;
$$;

-- Active teachers qualified for the program in the language, with their next
-- bookable start in the window. Counts let the screen tell "no qualified
-- teacher" from "hours not configured" from "no shared time this week".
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
      'unqualified', coalesce((select jsonb_agg(jsonb_build_object(
          'id', t.id, 'profile_id', t.profile_id, 'full_name', coalesce(p.full_name, t.full_name), 'timezone', t.timezone,
          'configured', public.academy_teacher_available_ranges(t.id, p_from, p_to) is not null,
          'missing', to_jsonb(public.academy_teacher_setup_missing(t.id, p_program_id, p_language))
        ) order by coalesce(p.full_name, t.full_name))
        from public.teachers t left join public.profiles p on p.id = t.profile_id
        where coalesce(t.status, 'active') = 'active' and (p.id is null or p.status = 'active')
          and not exists (select 1 from ranked r where r.id = t.id)), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Unified weekly timetable
-- ---------------------------------------------------------------------------

-- Staff with operations access see every appointment; a teacher sees their
-- own; a student or guardian account sees its learners' appointments.
create or replace function public.list_timetable(
  p_from timestamptz, p_to timestamptz, p_teacher_id uuid default null, p_student_id uuid default null, p_lead_id uuid default null,
  p_program_id uuid default null, p_session_type text default null, p_status text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff boolean := public.academy_can_view_operations();
  v_teacher_id uuid := public.current_teacher_id();
  v_scope record;
  v_has_learner_filter boolean := p_student_id is not null or p_lead_id is not null;
begin
  if not v_staff and v_teacher_id is null and not public.academy_has_role(array['student']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '42 days' then
    raise exception 'Ask for at most 42 days.' using errcode = '22023';
  end if;
  if p_session_type is not null and p_session_type not in ('trial', 'regular') then
    raise exception 'Unknown appointment type.' using errcode = '22023';
  end if;
  select * into v_scope from public.academy_learner_scope(p_student_id, p_lead_id);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'appointment_id', a.appointment_id, 'source', a.source, 'class_id', a.class_id, 'trial_id', a.trial_id,
      'session_type', a.session_type, 'status', a.status, 'active', a.active,
      'starts_at', a.starts_at, 'ends_at', a.ends_at, 'duration_minutes', a.duration_minutes, 'timezone', a.timezone,
      'teacher_id', a.teacher_id, 'teacher_name', coalesce(tp.full_name, t.full_name), 'teacher_timezone', t.timezone,
      'student_id', a.student_id, 'lead_id', a.lead_id,
      'learner_name', coalesce(s.student_name, l.full_name),
      'learner_kind', case when a.student_id is not null then 'student' when a.lead_id is not null then 'lead' end,
      'learner_timezone', coalesce(s.timezone, l.timezone),
      'program_id', a.program_id, 'program_name', pr.name, 'teaching_language', a.teaching_language,
      'mine', v_teacher_id is not null and a.teacher_id = v_teacher_id
    ) order by a.starts_at, coalesce(tp.full_name, t.full_name))
    from public.academy_appointments(p_from, p_to) a
    left join public.teachers t on t.id = a.teacher_id
    left join public.profiles tp on tp.id = t.profile_id
    left join public.students s on s.id = a.student_id
    left join public.leads l on l.id = a.lead_id
    left join public.programs pr on pr.id = a.program_id
    where (v_staff
        or (v_teacher_id is not null and a.teacher_id = v_teacher_id)
        or exists (select 1 from public.students me where me.id = a.student_id and me.profile_id = auth.uid()))
      and (p_teacher_id is null or a.teacher_id = p_teacher_id)
      and (not v_has_learner_filter
        or a.student_id = any(v_scope.student_ids)
        or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))
      and (p_program_id is null or a.program_id = p_program_id)
      and (p_session_type is null or a.session_type = p_session_type)
      and (p_status is null
        or (p_status = 'active' and a.active)
        or (p_status = 'ended' and a.status in ('completed', 'student_absent', 'teacher_absent', 'no_show', 'converted', 'not_converted'))
        or a.status = p_status)
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Teacher hours, exceptions and qualifications
-- ---------------------------------------------------------------------------

-- Upcoming active appointments that no longer fit the teacher's availability.
-- They are never changed here: staff reschedule them with the usual workflow.
create or replace function public.academy_teacher_attention(p_teacher_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if public.academy_teacher_available_ranges(p_teacher_id, p_from, p_to) is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'appointment_id', a.appointment_id, 'class_id', a.class_id, 'trial_id', a.trial_id, 'session_type', a.session_type,
      'status', a.status, 'starts_at', a.starts_at, 'ends_at', a.ends_at, 'timezone', a.timezone,
      'learner_name', coalesce(s.student_name, l.full_name),
      'problem', public.academy_teacher_hours_problem(p_teacher_id, a.starts_at, a.duration_minutes)
    ) order by a.starts_at)
    from public.academy_appointments(greatest(p_from, now()), p_to) a
    left join public.students s on s.id = a.student_id
    left join public.leads l on l.id = a.lead_id
    where a.active and a.teacher_id = p_teacher_id and a.starts_at >= now()
      and public.academy_teacher_hours_problem(p_teacher_id, a.starts_at, a.duration_minutes) is not null
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_teacher_scheduling_profile(p_teacher_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_teacher public.teachers%rowtype;
begin
  select * into v_teacher from public.teachers where id = p_teacher_id;
  if v_teacher.id is null then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  if not (public.academy_can_view_operations() or public.current_teacher_id() = p_teacher_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'teacher_id', v_teacher.id,
    'full_name', coalesce((select full_name from public.profiles where id = v_teacher.profile_id), v_teacher.full_name),
    'status', coalesce(v_teacher.status, 'active'),
    'timezone', v_teacher.timezone,
    'configured', public.academy_teacher_available_ranges(v_teacher.id, now(), now() + interval '14 days') is not null,
    'can_manage', public.academy_can_manage_teacher_hours(),
    'weekly', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'weekday', w.weekday, 'start_time', to_char(w.start_time, 'HH24:MI'),
        'end_time', case when w.end_time = time '24:00' then '24:00' else to_char(w.end_time, 'HH24:MI') end) order by w.weekday, w.start_time)
      from public.teacher_weekly_availability w where w.teacher_id = v_teacher.id), '[]'::jsonb),
    'exceptions', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'date', e.exception_date, 'kind', e.kind,
        'start_time', to_char(e.start_time, 'HH24:MI'),
        'end_time', case when e.end_time = time '24:00' then '24:00' else to_char(e.end_time, 'HH24:MI') end, 'note', e.note) order by e.exception_date, e.start_time nulls first)
      from public.teacher_availability_exceptions e
      where e.teacher_id = v_teacher.id and e.exception_date >= (now() at time zone coalesce(v_teacher.timezone, 'Africa/Cairo'))::date - 7), '[]'::jsonb),
    'qualifications', coalesce((select jsonb_agg(jsonb_build_object('program_id', q.program_id, 'program_name', pr.name, 'language_code', q.language_code)
        order by pr.name, q.language_code)
      from public.teacher_program_languages q join public.programs pr on pr.id = q.program_id where q.teacher_id = v_teacher.id), '[]'::jsonb),
    -- Free-text fields from before, shown for reference only (never used to match).
    'legacy', jsonb_build_object('specialization', v_teacher.specialization, 'languages', v_teacher.languages, 'availability', v_teacher.availability),
    'attention', case when public.academy_can_view_operations()
      then public.academy_teacher_attention(v_teacher.id, now(), now() + interval '120 days') else '[]'::jsonb end
  );
end;
$$;

-- Replaces the weekly pattern (and the teacher's zone). Existing bookings are
-- kept; the ones that no longer fit are returned for rescheduling.
create or replace function public.save_teacher_weekly_availability(p_teacher_id uuid, p_timezone text, p_windows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_overlap record;
begin
  if not public.academy_can_manage_teacher_hours() then
    raise exception 'Only academic administrators can change teacher hours.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.teachers where id = p_teacher_id) then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  if not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_windows, '[]'::jsonb)) <> 'array' then
    raise exception 'Hours must be a list.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_windows, '[]'::jsonb)) x
    where (x ->> 'weekday') !~ '^[0-6]$'
       or (x ->> 'start_time') !~ '^([01]\d|2[0-3]):[0-5]\d$'
       or (x ->> 'end_time') !~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$'
       or (x ->> 'end_time')::time <= (x ->> 'start_time')::time
  ) then
    raise exception 'Each window needs a day and a start before its end (HH:MM, end up to 24:00).' using errcode = '22023';
  end if;

  with w as (
    select row_number() over () as n, (x ->> 'weekday')::smallint as weekday, (x ->> 'start_time')::time as s, (x ->> 'end_time')::time as e
    from jsonb_array_elements(coalesce(p_windows, '[]'::jsonb)) x
  )
  select a.weekday, a.s, a.e into v_overlap
  from w a join w b on b.n > a.n and b.weekday = a.weekday and a.s < b.e and b.s < a.e
  limit 1;
  if v_overlap.weekday is not null then
    raise exception 'Two windows overlap on the same day (%, from %). Merge them into one window.',
      (array['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'])[v_overlap.weekday + 1], to_char(v_overlap.s, 'HH24:MI')
      using errcode = '22023';
  end if;

  update public.teachers set timezone = p_timezone, updated_at = now() where id = p_teacher_id;
  delete from public.teacher_weekly_availability where teacher_id = p_teacher_id;
  insert into public.teacher_weekly_availability (teacher_id, weekday, start_time, end_time, updated_by, updated_at)
  select p_teacher_id, (x ->> 'weekday')::smallint, (x ->> 'start_time')::time, (x ->> 'end_time')::time, auth.uid(), now()
  from jsonb_array_elements(coalesce(p_windows, '[]'::jsonb)) x;

  return jsonb_build_object('saved', true, 'attention', public.academy_teacher_attention(p_teacher_id, now(), now() + interval '120 days'));
end;
$$;

-- One date only; the weekly pattern is untouched.
create or replace function public.add_teacher_availability_exception(
  p_teacher_id uuid, p_date date, p_kind text, p_start_time text default null, p_end_time text default null, p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_tz text;
begin
  if not public.academy_can_manage_teacher_hours() then
    raise exception 'Only academic administrators can change teacher hours.' using errcode = '42501';
  end if;
  select timezone into v_tz from public.teachers where id = p_teacher_id;
  if not found then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  if v_tz is null then
    raise exception 'AVAILABILITY_NOT_CONFIGURED: Set the teacher''s time zone and weekly hours first.' using errcode = 'P0001';
  end if;
  if p_date is null or p_kind not in ('time_off', 'extra') then
    raise exception 'Choose a date and whether it is time off or an extra window.' using errcode = '22023';
  end if;
  if (nullif(p_start_time, '') is null) <> (nullif(p_end_time, '') is null)
     or (nullif(p_start_time, '') is not null and (p_start_time !~ '^([01]\d|2[0-3]):[0-5]\d$' or p_end_time !~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$'
         or p_end_time::time <= p_start_time::time))
     or (p_kind = 'extra' and nullif(p_start_time, '') is null) then
    raise exception 'Give both times (start before end), or none for a whole day off.' using errcode = '22023';
  end if;

  insert into public.teacher_availability_exceptions (teacher_id, exception_date, kind, start_time, end_time, note, created_by)
  values (p_teacher_id, p_date, p_kind, nullif(p_start_time, '')::time, nullif(p_end_time, '')::time, nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_id;

  return jsonb_build_object('id', v_id,
    'attention', public.academy_teacher_attention(p_teacher_id, (p_date::timestamp at time zone v_tz) - interval '1 day', ((p_date + 1)::timestamp at time zone v_tz) + interval '1 day'));
end;
$$;

create or replace function public.delete_teacher_availability_exception(p_exception_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.teacher_availability_exceptions%rowtype;
begin
  if not public.academy_can_manage_teacher_hours() then
    raise exception 'Only academic administrators can change teacher hours.' using errcode = '42501';
  end if;
  delete from public.teacher_availability_exceptions where id = p_exception_id returning * into v_row;
  if v_row.id is null then
    raise exception 'Exception not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('deleted', true);
end;
$$;

create or replace function public.save_teacher_qualifications(p_teacher_id uuid, p_items jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_can_manage_teacher_hours() then
    raise exception 'Only academic administrators can change teacher qualifications.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.teachers where id = p_teacher_id) then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Qualifications must be a list.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x
    where not exists (select 1 from public.programs pr where pr.id::text = x ->> 'program_id')
       or not exists (select 1 from public.teaching_languages tl where tl.code = x ->> 'language_code' and tl.active)
  ) then
    raise exception 'Each qualification needs an existing program and teaching language.' using errcode = '22023';
  end if;

  delete from public.teacher_program_languages where teacher_id = p_teacher_id;
  insert into public.teacher_program_languages (teacher_id, program_id, language_code, created_by)
  select distinct p_teacher_id, (x ->> 'program_id')::uuid, x ->> 'language_code', auth.uid()
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x;
  return jsonb_build_object('saved', true, 'count', (select count(*) from public.teacher_program_languages where teacher_id = p_teacher_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Learner booking details and availability
-- ---------------------------------------------------------------------------

create or replace function public.academy_assert_can_edit_learner(p_student_id uuid, p_lead_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if num_nonnulls(p_student_id, p_lead_id) <> 1 then
    raise exception 'Choose one lead or one student.' using errcode = '22023';
  end if;
  if p_lead_id is not null and not (public.academy_can_manage_trials() or public.academy_can_enroll()) then
    raise exception 'Only admissions and administrators can change lead details.' using errcode = '42501';
  end if;
  if p_student_id is not null and not (public.academy_can_manage_classes() or public.academy_can_enroll()) then
    raise exception 'Only academic administrators can change student details.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.get_learner_scheduling_profile(p_student_id uuid default null, p_lead_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
  v_lead public.leads%rowtype;
  v_source text;
begin
  if not public.academy_can_book() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if num_nonnulls(p_student_id, p_lead_id) <> 1 then
    raise exception 'Choose one lead or one student.' using errcode = '22023';
  end if;
  if p_student_id is not null then
    select * into v_student from public.students where id = p_student_id;
    if v_student.id is null then
      raise exception 'Student not found.' using errcode = 'P0002';
    end if;
    select * into v_lead from public.leads where id = v_student.lead_id;
  else
    select * into v_lead from public.leads where id = p_lead_id;
    if v_lead.id is null then
      raise exception 'Lead not found.' using errcode = 'P0002';
    end if;
  end if;

  v_source := case
    when v_student.id is not null and exists (select 1 from public.learner_availability where student_id = v_student.id) then 'student'
    when v_lead.id is not null and exists (select 1 from public.learner_availability where lead_id = v_lead.id) then 'lead'
  end;

  return jsonb_build_object(
    'kind', case when v_student.id is not null then 'student' else 'lead' end,
    'student_id', v_student.id,
    'lead_id', v_lead.id,
    'full_name', coalesce(v_student.student_name, v_lead.full_name),
    'program_id', coalesce(v_student.program_id, v_lead.program_id),
    'program_name', (select name from public.programs where id = coalesce(v_student.program_id, v_lead.program_id)),
    'teaching_language', coalesce(v_student.teaching_language, v_lead.teaching_language),
    'timezone', coalesce(v_student.timezone, v_lead.timezone),
    'assigned_teacher_id', coalesce(v_student.assigned_teacher_id, v_lead.assigned_teacher_id),
    'preferred_time', v_lead.preferred_time,
    'meeting_link', v_student.meeting_link,
    'availability_source', v_source,
    'availability', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', w.weekday, 'start_time', to_char(w.start_time, 'HH24:MI'),
        'end_time', case when w.end_time = time '24:00' then '24:00' else to_char(w.end_time, 'HH24:MI') end, 'timezone', w.timezone)
        order by w.weekday, w.start_time)
      from public.learner_availability w
      where (v_source = 'student' and w.student_id = v_student.id) or (v_source = 'lead' and w.lead_id = v_lead.id)
    ), '[]'::jsonb),
    'active_schedule', coalesce((
      select jsonb_agg(jsonb_build_object('day_of_week', cs.day_of_week, 'start_time', to_char(cs.start_time, 'HH24:MI'),
        'duration_minutes', cs.duration_minutes, 'timezone', cs.timezone, 'teacher_profile_id', cs.teacher_profile_id) order by public.weekday_index(cs.day_of_week), cs.start_time)
      from public.class_schedules cs where v_student.id is not null and cs.student_id = v_student.id and cs.status = 'active'
    ), '[]'::jsonb)
  );
end;
$$;

-- Corrections made inside the booking flow (program, teaching language, zone).
create or replace function public.update_learner_booking_details(
  p_student_id uuid default null, p_lead_id uuid default null, p_program_id uuid default null,
  p_teaching_language text default null, p_timezone text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.academy_assert_can_edit_learner(p_student_id, p_lead_id);
  if p_program_id is not null and not exists (select 1 from public.programs where id = p_program_id) then
    raise exception 'Program not found.' using errcode = '22023';
  end if;
  if p_teaching_language is not null and not exists (select 1 from public.teaching_languages where code = p_teaching_language and active) then
    raise exception 'Unknown teaching language: %.', p_teaching_language using errcode = '22023';
  end if;
  if p_timezone is not null and not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;
  if p_lead_id is not null then
    update public.leads
    set program_id = coalesce(p_program_id, program_id),
        program_name = coalesce((select name from public.programs where id = p_program_id), program_name),
        teaching_language = coalesce(p_teaching_language, teaching_language),
        timezone = coalesce(p_timezone, timezone), updated_at = now()
    where id = p_lead_id;
    if not found then
      raise exception 'Lead not found.' using errcode = 'P0002';
    end if;
  else
    update public.students
    set program_id = coalesce(p_program_id, program_id),
        teaching_language = coalesce(p_teaching_language, teaching_language),
        timezone = coalesce(p_timezone, timezone), updated_at = now()
    where id = p_student_id;
    if not found then
      raise exception 'Student not found.' using errcode = 'P0002';
    end if;
  end if;
  return public.get_learner_scheduling_profile(p_student_id, p_lead_id);
end;
$$;

create or replace function public.save_learner_availability(p_student_id uuid, p_lead_id uuid, p_timezone text, p_windows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.academy_assert_can_edit_learner(p_student_id, p_lead_id);
  if not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_windows, '[]'::jsonb)) <> 'array' or exists (
    select 1 from jsonb_array_elements(coalesce(p_windows, '[]'::jsonb)) x
    where (x ->> 'weekday') !~ '^[0-6]$'
       or (x ->> 'start_time') !~ '^([01]\d|2[0-3]):[0-5]\d$'
       or (x ->> 'end_time') !~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$'
       or (x ->> 'end_time')::time <= (x ->> 'start_time')::time
  ) then
    raise exception 'Each window needs a day and a start before its end (HH:MM, end up to 24:00).' using errcode = '22023';
  end if;
  if p_lead_id is not null and not exists (select 1 from public.leads where id = p_lead_id) then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;
  if p_student_id is not null and not exists (select 1 from public.students where id = p_student_id) then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;

  delete from public.learner_availability where (p_lead_id is not null and lead_id = p_lead_id) or (p_student_id is not null and student_id = p_student_id);
  insert into public.learner_availability (lead_id, student_id, weekday, start_time, end_time, timezone, updated_by, updated_at)
  select p_lead_id, p_student_id, (x ->> 'weekday')::smallint, (x ->> 'start_time')::time, (x ->> 'end_time')::time, p_timezone, auth.uid(), now()
  from jsonb_array_elements(coalesce(p_windows, '[]'::jsonb)) x;

  if p_lead_id is not null then
    update public.leads set timezone = coalesce(timezone, p_timezone), updated_at = now() where id = p_lead_id;
  else
    update public.students set timezone = coalesce(timezone, p_timezone), updated_at = now() where id = p_student_id;
  end if;
  return public.get_learner_scheduling_profile(p_student_id, p_lead_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Booking entry points
-- ---------------------------------------------------------------------------

-- Free trial: as before, plus the teaching language, qualification, teacher
-- hours and learner conflicts. Same idempotency (booking key) and locks.
drop function if exists public.book_trial_session(uuid, uuid, uuid, date, time, text, integer, text, text, text);
create or replace function public.book_trial_session(
  p_lead_id uuid,
  p_teacher_id uuid,
  p_program_id uuid,
  p_class_date date,
  p_start_time time,
  p_timezone text,
  p_duration_minutes integer,
  p_meeting_link text,
  p_preparation_notes text,
  p_booking_key text,
  p_teaching_language text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_lead public.leads%rowtype;
  v_trial public.free_trials%rowtype;
  v_class public.classes%rowtype;
  v_starts_at timestamptz;
  v_link text := nullif(btrim(coalesce(p_meeting_link, '')), '');
  v_duration integer := coalesce(p_duration_minutes, 30);
  v_language text;
  v_program uuid;
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only admissions and administrators can book trials.' using errcode = '42501';
  end if;
  if p_booking_key is null or length(p_booking_key) not between 8 and 100 then
    raise exception 'A booking key is required.' using errcode = '22023';
  end if;

  -- Same key: same booking (double click, retry after a timeout).
  select * into v_trial from public.free_trials where booking_key = p_booking_key;
  if v_trial.id is not null then
    return jsonb_build_object('trial_id', v_trial.id, 'class_id', v_trial.class_id, 'created', false);
  end if;

  if p_lead_id is null or p_teacher_id is null or p_class_date is null or p_start_time is null then
    raise exception 'Lead, teacher, date and time are required.' using errcode = '22023';
  end if;
  if v_duration not between 10 and 240 then
    raise exception 'Duration must be between 10 and 240 minutes.' using errcode = '22023';
  end if;
  if not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;
  if v_link is not null and not public.is_allowed_meeting_url(v_link) then
    raise exception 'INVALID_LINK: Use a Zoom, Google Meet or Teams participant join link.' using errcode = '22023';
  end if;

  -- Serialize bookings for this lead.
  select * into v_lead from public.leads where id = p_lead_id for update;
  if v_lead.id is null then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;

  select * into v_trial from public.free_trials where booking_key = p_booking_key;
  if v_trial.id is not null then
    return jsonb_build_object('trial_id', v_trial.id, 'class_id', v_trial.class_id, 'created', false);
  end if;

  select ft.* into v_trial
  from public.free_trials ft
  left join public.classes c on c.id = ft.class_id
  where ft.lead_id = p_lead_id
    and ft.status in ('scheduled', 'rescheduled')
    and (c.id is null or (c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now()))
  order by ft.created_at desc
  limit 1;
  if v_trial.id is not null then
    raise exception 'TRIAL_ALREADY_BOOKED: This lead already has an upcoming trial. Reschedule it instead.'
      using errcode = 'P0001', hint = v_trial.id::text;
  end if;

  v_program := coalesce(p_program_id, v_lead.program_id);
  v_language := coalesce(nullif(btrim(coalesce(p_teaching_language, '')), ''), v_lead.teaching_language);
  v_starts_at := (p_class_date::timestamp + p_start_time) at time zone p_timezone;
  perform public.academy_assert_bookable(p_teacher_id, v_program, v_language, null, p_lead_id, v_starts_at, v_duration, null, true);

  v_ops := public.academy_ops_enter();

  insert into public.classes (
    session_type, lead_id, teacher_id, program_id, teaching_language, class_date, start_time, duration_minutes, timezone,
    meeting_link, platform, lesson_title, status, booking_key, created_by
  )
  values (
    'trial', p_lead_id, p_teacher_id, v_program, v_language, p_class_date, p_start_time, v_duration, p_timezone,
    v_link, case when v_link like 'https://meet.google.com/%' then 'Google Meet' when v_link like 'https://teams.%' then 'Teams' else 'Zoom' end,
    'Free trial class', 'scheduled', p_booking_key, auth.uid()
  )
  returning * into v_class;

  insert into public.free_trials (
    lead_id, teacher_id, program_id, class_id, trial_date, trial_time, timezone, duration_minutes, meeting_link,
    status, preparation_notes, booking_key, booked_by
  )
  values (
    p_lead_id, p_teacher_id, v_program, v_class.id, p_class_date, p_start_time, p_timezone, v_duration, v_link,
    'scheduled', nullif(btrim(coalesce(p_preparation_notes, '')), ''), p_booking_key, auth.uid()
  )
  returning * into v_trial;

  perform public.academy_ensure_guest_link(v_class.id);

  update public.leads
  set status = 'trial_scheduled',
      assigned_teacher_id = p_teacher_id,
      program_id = coalesce(program_id, v_program),
      teaching_language = coalesce(teaching_language, v_language),
      updated_at = now()
  where id = p_lead_id;

  perform public.academy_log_class_event(v_class.id, 'booked', null, public.academy_class_snapshot(v_class), null);
  perform public.academy_lead_log(p_lead_id, 'trial_scheduled',
    format('Free trial booked for %s %s (%s), %s minutes.', p_class_date, to_char(p_start_time, 'HH24:MI'), p_timezone, v_duration),
    null, v_trial.id::text);
  perform public.academy_enqueue_session_notifications(v_class.id, 'booked');

  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('trial_id', v_trial.id, 'class_id', v_class.id, 'created', true);
end;
$$;

-- One regular session for an enrolled student, with the same checks.
create or replace function public.book_regular_session(
  p_student_id uuid,
  p_teacher_id uuid,
  p_program_id uuid,
  p_teaching_language text,
  p_class_date date,
  p_start_time time,
  p_timezone text,
  p_duration_minutes integer,
  p_meeting_link text,
  p_booking_key text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_student public.students%rowtype;
  v_class public.classes%rowtype;
  v_starts_at timestamptz;
  v_duration integer := coalesce(p_duration_minutes, 30);
  v_link text;
  v_language text;
  v_program uuid;
begin
  if not public.academy_can_manage_classes() then
    raise exception 'Only academic administrators can book classes.' using errcode = '42501';
  end if;
  if p_booking_key is null or length(p_booking_key) not between 8 and 100 then
    raise exception 'A booking key is required.' using errcode = '22023';
  end if;
  select * into v_class from public.classes where booking_key = p_booking_key;
  if v_class.id is not null then
    return jsonb_build_object('class_id', v_class.id, 'created', false);
  end if;
  if p_student_id is null or p_teacher_id is null or p_class_date is null or p_start_time is null then
    raise exception 'Student, teacher, date and time are required.' using errcode = '22023';
  end if;
  if v_duration not between 10 and 240 then
    raise exception 'Duration must be between 10 and 240 minutes.' using errcode = '22023';
  end if;
  if not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;

  select * into v_student from public.students where id = p_student_id for update;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  select * into v_class from public.classes where booking_key = p_booking_key;
  if v_class.id is not null then
    return jsonb_build_object('class_id', v_class.id, 'created', false);
  end if;

  v_link := coalesce(nullif(btrim(coalesce(p_meeting_link, '')), ''), v_student.meeting_link);
  if v_link is not null and not public.is_allowed_meeting_url(v_link) then
    raise exception 'INVALID_LINK: Use a Zoom, Google Meet or Teams participant join link.' using errcode = '22023';
  end if;
  v_program := coalesce(p_program_id, v_student.program_id);
  v_language := coalesce(nullif(btrim(coalesce(p_teaching_language, '')), ''), v_student.teaching_language);
  v_starts_at := (p_class_date::timestamp + p_start_time) at time zone p_timezone;
  perform public.academy_assert_bookable(p_teacher_id, v_program, v_language, p_student_id, null, v_starts_at, v_duration, null, true);

  v_ops := public.academy_ops_enter();
  insert into public.classes (
    session_type, student_id, teacher_id, program_id, teaching_language, class_date, start_time, duration_minutes, timezone,
    meeting_link, platform, lesson_title, status, booking_key, created_by
  )
  values (
    'regular', p_student_id, p_teacher_id, v_program, v_language, p_class_date, p_start_time, v_duration, p_timezone,
    v_link, case when v_link like 'https://meet.google.com/%' then 'Google Meet' when v_link like 'https://teams.%' then 'Teams' else 'Zoom' end,
    'Scheduled class', 'scheduled', p_booking_key, auth.uid()
  )
  returning * into v_class;

  update public.students
  set teaching_language = coalesce(teaching_language, v_language), program_id = coalesce(program_id, v_program), updated_at = now()
  where id = p_student_id;

  perform public.academy_ensure_guest_link(v_class.id);
  perform public.academy_log_class_event(v_class.id, 'booked', null, public.academy_class_snapshot(v_class), null);
  perform public.academy_enqueue_session_notifications(v_class.id, 'booked');
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'created', true);
end;
$$;

-- Reschedule: as before (same id, history, reminders), now also inside the
-- teacher's hours and free for the learner across lead and student records.
create or replace function public.reschedule_session(
  p_class_id uuid,
  p_class_date date,
  p_start_time time,
  p_timezone text,
  p_duration_minutes integer,
  p_meeting_link text,
  p_reason text,
  p_expected_version integer default null
)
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
  v_timezone text;
  v_duration integer;
  v_link text;
  v_starts_at timestamptz;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  perform public.academy_assert_can_change_session(v_class);
  v_before := v_class;

  v_timezone := coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), v_class.timezone);
  v_duration := coalesce(p_duration_minutes, v_class.duration_minutes, 30);
  v_link := case when p_meeting_link is null then v_class.meeting_link else nullif(btrim(p_meeting_link), '') end;

  if not public.academy_valid_timezone(v_timezone) then
    raise exception 'Unknown time zone: %.', v_timezone using errcode = '22023';
  end if;
  if v_duration not between 10 and 240 then
    raise exception 'Duration must be between 10 and 240 minutes.' using errcode = '22023';
  end if;
  if v_link is not null and v_link is distinct from v_class.meeting_link and not public.is_allowed_meeting_url(v_link) then
    raise exception 'INVALID_LINK: Use a Zoom, Google Meet or Teams participant join link.' using errcode = '22023';
  end if;

  v_starts_at := (p_class_date::timestamp + p_start_time) at time zone v_timezone;

  -- A retry of a reschedule that already happened is a no-op.
  if v_starts_at = v_class.starts_at and v_duration = v_class.duration_minutes and v_timezone = v_class.timezone
     and v_link is not distinct from v_class.meeting_link and v_class.status in ('scheduled', 'rescheduled') then
    return jsonb_build_object('class_id', v_class.id, 'version', v_class.version, 'changed', false);
  end if;

  if p_expected_version is not null and p_expected_version <> v_class.version then
    raise exception 'STALE_SESSION: This session changed since you opened it. Reload and try again.' using errcode = 'P0001';
  end if;
  if v_class.status not in ('scheduled', 'rescheduled') then
    raise exception 'Only upcoming sessions can be rescheduled (this one is %).', v_class.status using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required to reschedule.' using errcode = '22023';
  end if;

  if v_class.teacher_id is not null and (v_starts_at, v_duration) is distinct from (v_class.starts_at, v_class.duration_minutes)
     and public.academy_scheduling_enforced() then
    perform public.academy_assert_teacher_hours(v_class.teacher_id, v_starts_at, v_duration);
  end if;
  perform public.academy_assert_teacher_free(v_class.teacher_id, v_starts_at, v_duration, v_class.id);
  perform public.academy_assert_learner_free(v_class.student_id, v_class.lead_id, v_starts_at, v_duration, v_class.id);

  v_ops := public.academy_ops_enter();
  update public.classes
  set class_date = p_class_date,
      start_time = p_start_time,
      timezone = v_timezone,
      duration_minutes = v_duration,
      meeting_link = v_link,
      status = 'rescheduled',
      rescheduled_by = auth.uid(),
      rescheduled_at = now(),
      reschedule_reason = btrim(p_reason),
      updated_at = now()
  where id = v_class.id
  returning * into v_class;

  if v_class.session_type = 'trial' then
    -- free_trials.timezone stays the learner's zone from the booking; the
    -- legacy date/time columns follow the new instant in that zone.
    update public.free_trials ft
    set trial_date = (v_class.starts_at at time zone coalesce(ft.timezone, v_timezone))::date,
        trial_time = (v_class.starts_at at time zone coalesce(ft.timezone, v_timezone))::time,
        duration_minutes = v_duration, meeting_link = v_link, status = 'rescheduled', updated_at = now()
    where ft.class_id = v_class.id;
    perform public.academy_lead_log(v_class.lead_id, 'trial_rescheduled',
      format('Trial moved from %s %s to %s %s (%s). Reason: %s',
        v_before.class_date, to_char(v_before.start_time, 'HH24:MI'), p_class_date, to_char(p_start_time, 'HH24:MI'), v_timezone, btrim(p_reason)),
      v_before.starts_at::text, v_class.starts_at::text);
  end if;

  perform public.academy_log_class_event(v_class.id, 'rescheduled', public.academy_class_snapshot(v_before), public.academy_class_snapshot(v_class), p_reason);
  perform public.academy_cancel_session_notifications(v_class.id, 'Superseded by a reschedule.', v_class.version);
  perform public.academy_enqueue_session_notifications(v_class.id, 'rescheduled');
  perform public.academy_ops_exit(v_ops);

  return jsonb_build_object('class_id', v_class.id, 'version', v_class.version, 'changed', true);
end;
$$;

-- Reassign: the new teacher must be qualified, available and free.
create or replace function public.reassign_session_teacher(p_class_id uuid, p_teacher_id uuid, p_reason text)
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
  v_teacher public.teachers%rowtype;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  perform public.academy_assert_can_change_session(v_class);
  v_before := v_class;

  if v_class.teacher_id = p_teacher_id then
    return jsonb_build_object('class_id', v_class.id, 'changed', false);
  end if;
  if v_class.status not in ('scheduled', 'rescheduled') then
    raise exception 'Only upcoming sessions can be reassigned. Delivered sessions keep the teacher who taught them.' using errcode = 'P0001';
  end if;
  select * into v_teacher from public.teachers where id = p_teacher_id;
  if v_teacher.id is null or coalesce(v_teacher.status, 'active') <> 'active' then
    raise exception 'Select an active teacher.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required to reassign.' using errcode = '22023';
  end if;
  -- Sessions booked before the timetable release have no language: any
  -- qualified language of the same program is accepted for them.
  perform public.academy_assert_bookable(p_teacher_id, v_class.program_id, v_class.teaching_language, null, null,
    v_class.starts_at, coalesce(v_class.duration_minutes, 30), v_class.id, v_class.teaching_language is not null);

  v_ops := public.academy_ops_enter();
  update public.classes set teacher_id = p_teacher_id, updated_at = now() where id = v_class.id returning * into v_class;

  -- Only the upcoming trial moves with the session; delivered trials keep their teacher.
  if v_class.session_type = 'trial' then
    update public.free_trials set teacher_id = p_teacher_id, updated_at = now()
    where class_id = v_class.id and status in ('scheduled', 'rescheduled');
    perform public.academy_lead_log(v_class.lead_id, 'trial_teacher_assigned', 'Trial teacher changed: ' || btrim(p_reason),
      v_before.teacher_id::text, p_teacher_id::text);
  end if;

  perform public.academy_log_class_event(v_class.id, 'teacher_reassigned', public.academy_class_snapshot(v_before), public.academy_class_snapshot(v_class), p_reason);
  perform public.academy_cancel_session_notifications(v_class.id, 'Teacher changed.', v_class.version);
  perform public.academy_enqueue_session_notifications(v_class.id, 'reminders');
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'changed', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. Recurring schedules
-- ---------------------------------------------------------------------------

-- Every occurrence a weekly schedule would create between two dates, with
-- what stops it: teacher hours, time off, the teacher's or the learner's other
-- appointments (including other students' weekly schedules not yet generated
-- that far ahead). The learner's own future classes from the schedule being
-- replaced are ignored, because replacing cancels them.
create or replace function public.academy_schedule_occurrence_issues(
  p_student_id uuid, p_teacher_id uuid, p_timezone text, p_schedules jsonb, p_from date, p_to date
)
returns table (class_date date, starts_at timestamptz, duration_minutes integer, problem text, conflict_class_id uuid, conflict_starts_at timestamptz, conflict_timezone text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_scope record;
  v_from timestamptz;
  v_to timestamptz;
  v_hours tstzmultirange;
  v_weekly tstzmultirange;
  v_teacher_profile uuid;
begin
  select * into v_scope from public.academy_learner_scope(p_student_id, null);
  select profile_id into v_teacher_profile from public.teachers where id = p_teacher_id;
  v_from := (p_from::timestamp at time zone p_timezone) - interval '1 day';
  v_to := ((p_to + 1)::timestamp at time zone p_timezone) + interval '1 day';
  v_hours := public.academy_teacher_available_ranges(p_teacher_id, v_from, v_to);
  v_weekly := public.academy_teacher_available_ranges(p_teacher_id, v_from, v_to, false);

  return query
  with sched as (
    select public.weekday_index(x ->> 'dayOfWeek') as dow, (x ->> 'startTime')::time as start_time,
      greatest(coalesce((x ->> 'durationMinutes')::integer, 30), 1) as duration
    from jsonb_array_elements(p_schedules) x
  ),
  occ as (
    select (p_from + i) as d, r.start_time, r.duration,
      ((p_from + i)::timestamp + r.start_time) at time zone p_timezone as s
    from sched r
    cross join generate_series(0, p_to - p_from) i
    where extract(dow from p_from + i)::integer = r.dow
  ),
  replaced as (
    select c.id from public.classes c
    join public.class_schedules cs on cs.id = c.schedule_id
    where cs.student_id = p_student_id and cs.status = 'active' and c.class_date >= current_date and c.status = 'scheduled'
  ),
  busy as (
    select a.class_id, a.starts_at, a.ends_at, a.timezone, a.teacher_id = p_teacher_id as teacher_busy,
      (a.student_id = any(v_scope.student_ids) or (a.lead_id = any(v_scope.lead_ids) and (a.student_id is null or a.student_id = any(v_scope.student_ids)))) as learner_busy
    from public.academy_appointments(v_from, v_to) a
    where a.active and (a.class_id is null or a.class_id not in (select id from replaced))
    union all
    -- Other students' weekly schedules with this teacher, on dates not generated yet.
    select null, v.s, v.s + make_interval(mins => v.duration), v.tz, true, false
    from (
      select ((p_from + i)::timestamp + cs.start_time) at time zone coalesce(cs.timezone, 'Africa/Cairo') as s,
        greatest(coalesce(cs.duration_minutes, 30), 1) as duration, coalesce(cs.timezone, 'Africa/Cairo') as tz, cs.id as schedule_id, p_from + i as d
      from public.class_schedules cs
      cross join generate_series(0, p_to - p_from) i
      where cs.status = 'active' and cs.teacher_profile_id = v_teacher_profile and cs.student_id is distinct from p_student_id
        and extract(dow from p_from + i)::integer = public.weekday_index(cs.day_of_week)
    ) v
    where not exists (select 1 from public.classes c where c.schedule_id = v.schedule_id and c.class_date = v.d)
      and not exists (select 1 from public.schedule_occurrence_skips k where k.schedule_id = v.schedule_id and k.class_date = v.d)
  )
  select o.d, o.s, o.duration,
    case
      when tb.class_id is not null or tb.starts_at is not null then 'TEACHER_CONFLICT'
      when lb.starts_at is not null then 'STUDENT_CONFLICT'
      when v_hours is null then 'AVAILABILITY_NOT_CONFIGURED'
      when not v_hours @> tstzrange(o.s, o.s + make_interval(mins => o.duration), '[)') then
        case when coalesce(v_weekly @> tstzrange(o.s, o.s + make_interval(mins => o.duration), '[)'), false) then 'TEACHER_TIME_OFF' else 'OUTSIDE_TEACHER_HOURS' end
    end,
    coalesce(tb.class_id, lb.class_id), coalesce(tb.starts_at, lb.starts_at), coalesce(tb.timezone, lb.timezone)
  from occ o
  left join lateral (
    select b.class_id, b.starts_at, b.timezone from busy b
    where b.teacher_busy and b.starts_at < o.s + make_interval(mins => o.duration) and o.s < b.ends_at order by b.starts_at limit 1
  ) tb on true
  left join lateral (
    select b.class_id, b.starts_at, b.timezone from busy b
    where b.learner_busy and b.starts_at < o.s + make_interval(mins => o.duration) and o.s < b.ends_at order by b.starts_at limit 1
  ) lb on true
  where v_hours is null
     or tb.starts_at is not null
     or lb.starts_at is not null
     or not v_hours @> tstzrange(o.s, o.s + make_interval(mins => o.duration), '[)')
  order by o.s;
end;
$$;

create or replace function public.preview_recurring_schedule(
  p_student_id uuid, p_teacher_id uuid, p_program_id uuid, p_teaching_language text, p_timezone text,
  p_schedules jsonb, p_from_date date, p_to_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_occurrences integer;
begin
  if not public.academy_can_manage_classes() then
    raise exception 'Only academic administrators can set schedules.' using errcode = '42501';
  end if;
  if not public.academy_valid_timezone(p_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone using errcode = '22023';
  end if;
  if p_from_date is null or p_to_date is null or p_to_date < p_from_date or p_to_date > p_from_date + 46 * 7 then
    raise exception 'Choose a start date and an end date at most 46 weeks later.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_schedules) <> 'array' or jsonb_array_length(p_schedules) = 0 then
    raise exception 'Add at least one weekly time.' using errcode = '22023';
  end if;

  select count(*) into v_occurrences
  from jsonb_array_elements(p_schedules) x cross join generate_series(0, p_to_date - p_from_date) i
  where extract(dow from p_from_date + i)::integer = public.weekday_index(x ->> 'dayOfWeek');

  return jsonb_build_object(
    'occurrences', v_occurrences,
    'mode', case when public.academy_scheduling_enforced() then 'enforced' else 'prepare' end,
    'qualified', public.academy_teacher_qualified(p_teacher_id, p_program_id, p_teaching_language),
    'issues', coalesce((select jsonb_agg(jsonb_build_object('class_date', i.class_date, 'starts_at', i.starts_at, 'duration_minutes', i.duration_minutes,
        'problem', i.problem, 'blocking', i.problem in ('TEACHER_CONFLICT', 'STUDENT_CONFLICT') or public.academy_scheduling_enforced(), 'conflict_class_id', i.conflict_class_id, 'conflict_starts_at', i.conflict_starts_at, 'conflict_timezone', i.conflict_timezone) order by i.starts_at)
      from public.academy_schedule_occurrence_issues(p_student_id, p_teacher_id, p_timezone, p_schedules, p_from_date, p_to_date) i), '[]'::jsonb)
  );
end;
$$;

-- Generates one student's schedules over a range with the conflict rule
-- applied to every occurrence (an occurrence that collides is an error).
create or replace function public.academy_materialize_schedules(p_schedule_ids uuid[], p_from date, p_to date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer := 0;
begin
  insert into public.classes (
    schedule_id, student_id, teacher_id, program_id, teaching_language, class_date, start_time, duration_minutes,
    meeting_link, lesson_title, status, timezone, platform, session_type
  )
  select cs.id, cs.student_id, t.id, cs.program_id, cs.teaching_language, p_from + i, cs.start_time, greatest(coalesce(cs.duration_minutes, 30), 1),
    cs.meeting_link, 'Scheduled class', 'scheduled', coalesce(cs.timezone, 'Africa/Cairo'), coalesce(cs.platform, 'Zoom'), 'regular'
  from public.class_schedules cs
  join public.teachers t on t.profile_id = cs.teacher_profile_id
  cross join generate_series(0, p_to - p_from) i
  where cs.id = any(p_schedule_ids) and cs.status = 'active'
    and extract(dow from p_from + i)::integer = public.weekday_index(cs.day_of_week)
  order by p_from + i, cs.start_time
  on conflict (schedule_id, class_date) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.academy_raise_schedule_issue(
  p_starts_at timestamptz, p_problem text, p_conflict_starts_at timestamptz, p_conflict_timezone text, p_timezone text, p_total integer
)
returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'RECURRING_CONFLICT: % % (%): %. % date(s) conflict in total; nothing was saved.',
    to_char(p_starts_at at time zone p_timezone, 'YYYY-MM-DD'), to_char(p_starts_at at time zone p_timezone, 'HH24:MI'), p_timezone,
    case p_problem
      when 'AVAILABILITY_NOT_CONFIGURED' then 'the teacher has no teaching hours set up'
      when 'TEACHER_TIME_OFF' then 'the teacher is off on that date'
      when 'OUTSIDE_TEACHER_HOURS' then 'outside the teacher''s working hours'
      when 'TEACHER_CONFLICT' then 'the teacher already has a session at ' || coalesce(to_char(p_conflict_starts_at at time zone p_conflict_timezone, 'HH24:MI') || ' (' || p_conflict_timezone || ')', 'that time')
      else 'the learner already has a session at ' || coalesce(to_char(p_conflict_starts_at at time zone p_conflict_timezone, 'HH24:MI') || ' (' || p_conflict_timezone || ')', 'that time')
    end, p_total
    using errcode = 'P0001', hint = to_char(p_starts_at at time zone p_timezone, 'YYYY-MM-DD');
end;
$$;

-- Schedule replacement: production behaviour (roles, superseded classes
-- cancelled with their reminders), plus: teaching language, qualification,
-- every occurrence in the range checked before anything is written, and this
-- student's occurrences generated under the conflict rule. Other students'
-- horizons are still extended (materialize_scheduled_classes), as before.
drop function if exists public.replace_student_class_schedules(uuid, uuid, uuid, text, jsonb, date, date);
create or replace function public.replace_student_class_schedules(
  p_student_id uuid,
  p_program_id uuid,
  p_teacher_profile_id uuid,
  p_timezone text default 'Africa/Cairo',
  p_schedules jsonb default '[]'::jsonb,
  p_from_date date default current_date,
  p_to_date date default (current_date + interval '46 weeks')::date,
  p_teaching_language text default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_internal_conflict record;
  v_teacher_id uuid;
  v_old_schedule_ids uuid[];
  v_new_schedule_ids uuid[];
  v_materialized integer;
  v_cancelled uuid[];
  v_cancelled_id uuid;
  v_language text;
  v_timezone text := coalesce(nullif(p_timezone, ''), 'Africa/Cairo');
  v_issue record;
  v_issue_count integer;
  v_enforced boolean;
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
  if not public.academy_valid_timezone(v_timezone) then
    raise exception 'Unknown time zone: %.', p_timezone;
  end if;
  if p_to_date < p_from_date or p_to_date > p_from_date + interval '46 weeks' then
    raise exception 'Scheduled class materialization cannot exceed 46 weeks per run.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_schedules) x
    where public.weekday_index(x ->> 'dayOfWeek') is null
       or coalesce(x ->> 'startTime', '') !~ '^\d{2}:\d{2}(:\d{2})?$'
       or coalesce((x ->> 'durationMinutes')::integer, 30) not between 10 and 240
  ) then
    raise exception 'Each class needs a day, a start time (HH:MM) and a duration between 10 and 240 minutes.';
  end if;

  select id into v_teacher_id from public.teachers where profile_id = p_teacher_profile_id limit 1;
  if v_teacher_id is null then
    raise exception 'Selected teacher profile is not linked to an operational teacher record.';
  end if;

  -- Serialize changes for this student.
  perform 1 from public.students where id = p_student_id for update;
  if not found then
    raise exception 'Student not found.';
  end if;
  v_language := coalesce(nullif(btrim(coalesce(p_teaching_language, '')), ''), (select teaching_language from public.students where id = p_student_id));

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

  -- Teacher eligibility, then every occurrence, before anything is written.
  -- In prepare mode only calendar conflicts block; hours and qualification do not.
  v_enforced := public.academy_scheduling_enforced();
  if v_language is null and v_enforced then
    raise exception 'LANGUAGE_REQUIRED: Choose the teaching language first.' using errcode = '22023';
  end if;
  if v_enforced and not public.academy_teacher_qualified(v_teacher_id, p_program_id, v_language) then
    raise exception 'TEACHER_NOT_QUALIFIED: % is not set up to teach % in %.',
      coalesce((select full_name from public.profiles where id = p_teacher_profile_id), 'This teacher'),
      coalesce((select name from public.programs where id = p_program_id), 'this program'),
      coalesce((select name_en from public.teaching_languages where code = v_language), v_language)
      using errcode = 'P0001', hint = v_teacher_id::text;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('academy-teacher-slot:' || v_teacher_id::text, 0));
  select count(*) into v_issue_count
  from public.academy_schedule_occurrence_issues(p_student_id, v_teacher_id, v_timezone, p_schedules, greatest(p_from_date, current_date), p_to_date) i
  where v_enforced or i.problem in ('TEACHER_CONFLICT', 'STUDENT_CONFLICT');
  if v_issue_count > 0 then
    select * into v_issue
    from public.academy_schedule_occurrence_issues(p_student_id, v_teacher_id, v_timezone, p_schedules, greatest(p_from_date, current_date), p_to_date) i
    where v_enforced or i.problem in ('TEACHER_CONFLICT', 'STUDENT_CONFLICT')
    limit 1;
    perform public.academy_raise_schedule_issue(v_issue.starts_at, v_issue.problem, v_issue.conflict_starts_at, v_issue.conflict_timezone, v_timezone, v_issue_count);
  end if;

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

  with inserted as (
    insert into public.class_schedules (student_id, program_id, teacher_profile_id, teaching_language, day_of_week, start_time, duration_minutes, timezone, platform, meeting_link, status)
    select p_student_id, p_program_id, p_teacher_profile_id, v_language, x."dayOfWeek", x."startTime"::time, greatest(coalesce(x."durationMinutes", 30), 1),
      v_timezone, coalesce(nullif(x."platform", ''), 'Zoom'), nullif(x."meetingLink", ''), 'active'
    from jsonb_to_recordset(p_schedules) as x("dayOfWeek" text, "startTime" text, "durationMinutes" integer, "platform" text, "meetingLink" text)
    returning id
  )
  select array_agg(id) into v_new_schedule_ids from inserted;

  update public.students
  set program_id = p_program_id, assigned_teacher_id = v_teacher_id, teaching_language = v_language,
      timezone = coalesce(nullif(p_timezone, ''), timezone, 'Africa/Cairo'), updated_at = now()
  where id = p_student_id;

  v_materialized := public.academy_materialize_schedules(v_new_schedule_ids, p_from_date, p_to_date);
  v_materialized := v_materialized + public.materialize_scheduled_classes(p_from_date, p_to_date);
  perform public.academy_ops_exit(v_ops);
  return v_materialized;
end;
$$;

-- Rolling horizon extension (called by dashboard page loads): unchanged
-- generation, but a slot that is already taken skips that occurrence and is
-- listed in schedule_occurrence_skips instead of double-booking or failing.
create or replace function public.materialize_scheduled_classes(
  p_from_date date default current_date,
  p_to_date date default (current_date + interval '46 weeks')::date
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_schedule record;
  v_date date;
  v_end_time time;
  v_count integer := 0;
  v_row_count integer;
  v_previous text := current_setting('musliman.schedule_conflicts', true);
begin
  if p_from_date is null or p_to_date is null or p_to_date < p_from_date then
    raise exception 'A valid materialization date range is required.';
  end if;

  if p_to_date > p_from_date + interval '46 weeks' then
    raise exception 'Scheduled class materialization cannot exceed 46 weeks per run.';
  end if;

  perform set_config('musliman.schedule_conflicts', 'skip', true);

  for v_schedule in
    select
      cs.*,
      t.id as operational_teacher_id
    from public.class_schedules cs
    left join public.teachers t on t.profile_id = cs.teacher_profile_id
    where cs.status = 'active'
      and cs.student_id is not null
      and cs.teacher_profile_id is not null
  loop
    if v_schedule.operational_teacher_id is null then
      raise exception 'Schedule % has teacher_profile_id % without an operational teacher record.', v_schedule.id, v_schedule.teacher_profile_id;
    end if;

    if public.weekday_index(v_schedule.day_of_week) is null then
      raise exception 'Schedule % has unsupported day_of_week value: %.', v_schedule.id, v_schedule.day_of_week;
    end if;

    v_date := p_from_date;
    while v_date <= p_to_date loop
      if extract(dow from v_date)::integer = public.weekday_index(v_schedule.day_of_week) then
        v_end_time := (v_schedule.start_time + make_interval(mins => greatest(coalesce(v_schedule.duration_minutes, 30), 1)))::time;

        insert into public.classes (
          schedule_id, student_id, teacher_id, program_id, teaching_language, class_date, start_time, end_time,
          duration_minutes, meeting_link, lesson_title, status, timezone, platform
        )
        values (
          v_schedule.id, v_schedule.student_id, v_schedule.operational_teacher_id, v_schedule.program_id, v_schedule.teaching_language,
          v_date, v_schedule.start_time, v_end_time, greatest(coalesce(v_schedule.duration_minutes, 30), 1),
          v_schedule.meeting_link, 'Scheduled class', 'scheduled', coalesce(v_schedule.timezone, 'Africa/Cairo'), coalesce(v_schedule.platform, 'Zoom')
        )
        on conflict (schedule_id, class_date) do update
          set student_id = excluded.student_id,
              teacher_id = excluded.teacher_id,
              program_id = excluded.program_id,
              start_time = excluded.start_time,
              end_time = excluded.end_time,
              duration_minutes = excluded.duration_minutes,
              meeting_link = excluded.meeting_link,
              timezone = excluded.timezone,
              platform = excluded.platform,
              updated_at = now()
          where public.classes.status in ('scheduled', 'rescheduled')
            and public.classes.class_date >= current_date;

        get diagnostics v_row_count = row_count;
        v_count := v_count + v_row_count;
      end if;

      v_date := v_date + 1;
    end loop;
  end loop;

  perform set_config('musliman.schedule_conflicts', coalesce(v_previous, ''), true);
  return v_count;
end;
$$;

-- Enrollment's schedule generation: occurrences must fit the teacher's hours
-- (conflicts are already refused by the classes guard), all or nothing.
create or replace function public.academy_materialize_student_schedule(p_student_id uuid, p_from date, p_to date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
  v_count integer;
  v_student public.students%rowtype;
  v_teacher_id uuid;
  v_bad record;
  v_tz text;
begin
  if p_to < p_from or p_to > p_from + 120 then
    raise exception 'Materialize at most 120 days at a time.' using errcode = '22023';
  end if;
  select * into v_student from public.students where id = p_student_id;
  select array_agg(cs.id), min(t.id::text)::uuid, min(cs.timezone) into v_ids, v_teacher_id, v_tz
  from public.class_schedules cs join public.teachers t on t.profile_id = cs.teacher_profile_id
  where cs.student_id = p_student_id and cs.status = 'active';
  if v_ids is null then
    return 0;
  end if;
  if public.academy_scheduling_enforced() and not public.academy_teacher_qualified(v_teacher_id, v_student.program_id, v_student.teaching_language) then
    raise exception 'TEACHER_NOT_QUALIFIED: The permanent teacher is not set up to teach this program%.',
      case when v_student.teaching_language is null then '' else ' in ' || coalesce((select name_en from public.teaching_languages where code = v_student.teaching_language), v_student.teaching_language) end
      using errcode = 'P0001', hint = v_teacher_id::text;
  end if;

  update public.class_schedules set teaching_language = coalesce(teaching_language, v_student.teaching_language) where id = any(v_ids);
  v_count := public.academy_materialize_schedules(v_ids, p_from, p_to);
  if not public.academy_scheduling_enforced() then
    return v_count;
  end if;

  select c.starts_at, c.timezone, public.academy_teacher_hours_problem(c.teacher_id, c.starts_at, c.duration_minutes) as problem
  into v_bad
  from public.classes c
  where c.schedule_id = any(v_ids) and c.class_date between p_from and p_to and c.status = 'scheduled'
    and public.academy_teacher_hours_problem(c.teacher_id, c.starts_at, c.duration_minutes) is not null
  order by c.starts_at limit 1;
  if v_bad.starts_at is not null then
    raise exception 'RECURRING_CONFLICT: % % (%): %; nothing was saved.',
      to_char(v_bad.starts_at at time zone v_bad.timezone, 'YYYY-MM-DD'), to_char(v_bad.starts_at at time zone v_bad.timezone, 'HH24:MI'), v_bad.timezone,
      case v_bad.problem when 'AVAILABILITY_NOT_CONFIGURED' then 'the teacher has no teaching hours set up'
        when 'TEACHER_TIME_OFF' then 'the teacher is off on that date' else 'outside the teacher''s working hours' end
      using errcode = 'P0001', hint = to_char(v_bad.starts_at at time zone v_bad.timezone, 'YYYY-MM-DD');
  end if;
  return v_count;
end;
$$;

-- Occurrences the horizon extension could not create, for staff to resolve.
create or replace function public.list_schedule_attention()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_can_manage_classes() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'schedule_id', k.schedule_id, 'class_date', k.class_date, 'reason', k.reason, 'conflict_class_id', k.conflict_class_id,
      'detected_at', k.detected_at, 'student_id', cs.student_id, 'student_name', s.student_name,
      'start_time', to_char(cs.start_time, 'HH24:MI'), 'timezone', cs.timezone
    ) order by k.class_date)
    from public.schedule_occurrence_skips k
    join public.class_schedules cs on cs.id = k.schedule_id and cs.status = 'active'
    left join public.students s on s.id = cs.student_id
    where k.class_date >= current_date
      and not exists (select 1 from public.classes c where c.schedule_id = k.schedule_id and c.class_date = k.class_date)
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 12b. Prepare / enforced: manual choices, readiness and the switch
-- ---------------------------------------------------------------------------

-- A time staff typed in themselves. Never reports a time as confirmed free: it
-- lists every rule that could not be confirmed, and the conflict (teacher or
-- learner, without the other learner's details) that would refuse it.
-- blocking: a conflict, or (in enforced mode) any teacher-side gap.
create or replace function public.assess_manual_slot(
  p_teacher_id uuid, p_starts_at timestamptz, p_duration_minutes integer,
  p_program_id uuid default null, p_language text default null,
  p_student_id uuid default null, p_lead_id uuid default null, p_exclude_class_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_duration interval;
  v_slot tstzrange;
  v_scope record;
  v_missing text[];
  v_problem text;
  v_learner tstzmultirange;
  v_unconfirmed text[] := array[]::text[];
  v_conflict jsonb;
  v_enforced boolean := public.academy_scheduling_enforced();
begin
  if not public.academy_can_book() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_teacher_id is null or p_starts_at is null then
    raise exception 'Choose a teacher, a date and a time.' using errcode = '22023';
  end if;
  if coalesce(p_duration_minutes, 0) not between 10 and 240 then
    raise exception 'Duration must be between 10 and 240 minutes.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.teachers where id = p_teacher_id) then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;
  v_duration := make_interval(mins => p_duration_minutes);
  v_slot := tstzrange(p_starts_at, p_starts_at + v_duration, '[)');
  select * into v_scope from public.academy_learner_scope(p_student_id, p_lead_id);

  select jsonb_build_object('kind', case when a.teacher_id = p_teacher_id then 'teacher' else 'learner' end,
      'starts_at', a.starts_at, 'ends_at', a.ends_at, 'timezone', a.timezone, 'session_type', a.session_type)
  into v_conflict
  from public.academy_appointments(p_starts_at - interval '1 day', p_starts_at + v_duration + interval '1 day') a
  where a.active and (p_exclude_class_id is null or a.class_id is distinct from p_exclude_class_id)
    and a.starts_at < p_starts_at + v_duration and p_starts_at < a.ends_at
    and (a.teacher_id = p_teacher_id
      or ((p_student_id is not null or p_lead_id is not null)
        and (a.student_id = any(v_scope.student_ids)
          or (a.lead_id = any(v_scope.lead_ids) and (p_student_id is null or a.student_id is null or a.student_id = any(v_scope.student_ids))))))
  order by (a.teacher_id = p_teacher_id) desc, a.starts_at
  limit 1;

  v_missing := public.academy_teacher_setup_missing(p_teacher_id, p_program_id, p_language);
  if 'timezone' = any(v_missing) then v_unconfirmed := array_append(v_unconfirmed, 'TEACHER_TIMEZONE_MISSING'); end if;
  if 'hours' = any(v_missing) then v_unconfirmed := array_append(v_unconfirmed, 'TEACHER_HOURS_MISSING'); end if;
  if p_program_id is not null and 'qualification' = any(v_missing) then v_unconfirmed := array_append(v_unconfirmed, 'TEACHER_NOT_QUALIFIED'); end if;
  if not ('timezone' = any(v_missing) or 'hours' = any(v_missing)) then
    v_problem := public.academy_teacher_hours_problem(p_teacher_id, p_starts_at, p_duration_minutes);
    if v_problem is not null then
      v_unconfirmed := array_append(v_unconfirmed, case when v_problem = 'AVAILABILITY_NOT_CONFIGURED' then 'TEACHER_HOURS_MISSING' else v_problem end);
    end if;
  end if;
  if p_student_id is not null or p_lead_id is not null then
    v_learner := public.academy_learner_available_ranges(p_student_id, p_lead_id, p_starts_at - interval '1 day', p_starts_at + v_duration + interval '1 day');
    if v_learner is null then
      v_unconfirmed := array_append(v_unconfirmed, 'LEARNER_AVAILABILITY_UNKNOWN');
    elsif not v_learner @> v_slot then
      v_unconfirmed := array_append(v_unconfirmed, 'OUTSIDE_LEARNER_AVAILABILITY');
    end if;
  end if;

  return jsonb_build_object(
    'mode', case when v_enforced then 'enforced' else 'prepare' end,
    'starts_at', p_starts_at,
    'conflict', v_conflict,
    'unconfirmed', to_jsonb(v_unconfirmed),
    'blocking', v_conflict is not null
      or (v_enforced and v_unconfirmed && array['TEACHER_TIMEZONE_MISSING', 'TEACHER_HOURS_MISSING', 'TEACHER_NOT_QUALIFIED', 'OUTSIDE_TEACHER_HOURS', 'TEACHER_TIME_OFF'])
  );
end;
$$;

-- One teacher's setup against a program and language, for screens that pick a
-- teacher from a plain list (teacher change, enrollment).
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
    'missing', coalesce(to_jsonb(public.academy_teacher_setup_missing(p_teacher_id, p_program_id, p_language)), '[]'::jsonb)
  );
end;
$$;

-- What still has to be prepared before the rules are enforced: active
-- teachers with no time zone, no hours or no qualification at all, and
-- upcoming appointments whose teacher would not satisfy the rules for them.
create or replace function public.get_scheduling_readiness(p_weeks integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_mode public.academy_scheduling_mode%rowtype;
  v_is_admin boolean := public.academy_has_role(array['super_admin', 'admin']);
  v_to timestamptz := now() + make_interval(days => 7 * least(greatest(coalesce(p_weeks, 12), 1), 46));
begin
  if not (public.academy_can_book() or public.academy_can_manage_teacher_hours()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_mode from public.academy_scheduling_mode where id;

  return (
    with teachers as (
      select t.id, coalesce(p.full_name, t.full_name) as full_name, t.timezone, t.profile_id,
        public.academy_teacher_setup_missing(t.id) as missing
      from public.teachers t left join public.profiles p on p.id = t.profile_id
      where coalesce(t.status, 'active') = 'active' and (p.id is null or p.status = 'active')
    ),
    appts as (
      select a.*, array_remove(array[
          public.academy_teacher_hours_problem(a.teacher_id, a.starts_at, a.duration_minutes),
          case when a.program_id is null then 'PROGRAM_MISSING'
            when not public.academy_teacher_qualified(a.teacher_id, a.program_id, a.teaching_language) then 'TEACHER_NOT_QUALIFIED' end
        ], null) as problems
      from public.academy_appointments(now(), v_to) a
      where a.active and a.teacher_id is not null and a.starts_at >= now()
    ),
    review as (
      select a.*, coalesce(tp.full_name, t.full_name) as teacher_name,
        coalesce(s.student_name, l.full_name) as learner_name, pr.name as program
      from appts a
      join public.teachers t on t.id = a.teacher_id
      left join public.profiles tp on tp.id = t.profile_id
      left join public.students s on s.id = a.student_id
      left join public.leads l on l.id = a.lead_id
      left join public.programs pr on pr.id = a.program_id
      where cardinality(a.problems) > 0
    )
    select jsonb_build_object(
      'mode', coalesce(v_mode.mode, 'prepare'),
      'changed_at', v_mode.changed_at,
      'changed_by', (select full_name from public.profiles where id = v_mode.changed_by),
      'note', v_mode.note,
      'can_change', v_is_admin,
      'window_to', v_to,
      'active_teachers', (select count(*) from teachers),
      'teachers_ready', (select count(*) from teachers where cardinality(missing) = 0),
      'teachers', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'full_name', t.full_name, 'timezone', t.timezone,
          'has_account', t.profile_id is not null, 'missing', to_jsonb(t.missing),
          'upcoming', (select count(*) from appts a where a.teacher_id = t.id)) order by t.full_name)
        from teachers t where cardinality(t.missing) > 0), '[]'::jsonb),
      'appointments_to_review', (select count(*) from review),
      'appointments', coalesce((select jsonb_agg(jsonb_build_object('appointment_id', r.appointment_id, 'class_id', r.class_id, 'trial_id', r.trial_id,
          'session_type', r.session_type, 'starts_at', r.starts_at, 'ends_at', r.ends_at, 'timezone', r.timezone, 'teacher_id', r.teacher_id,
          'teacher_name', r.teacher_name, 'learner_name', r.learner_name, 'program', r.program, 'problems', to_jsonb(r.problems)) order by r.starts_at)
        from (select * from review order by starts_at limit 300) r), '[]'::jsonb),
      'history', case when v_is_admin then coalesce((select jsonb_agg(jsonb_build_object('mode', h.mode, 'previous_mode', h.previous_mode, 'changed_at', h.changed_at,
          'changed_by', (select full_name from public.profiles where id = h.changed_by), 'note', h.note, 'open_items', h.open_items) order by h.changed_at desc)
        from (select * from public.academy_scheduling_mode_history order by changed_at desc limit 10) h), '[]'::jsonb) else '[]'::jsonb end
    )
  );
end;
$$;

-- The explicit administrator decision. Enforcing while items are still open
-- needs p_acknowledge_open_items; going back to prepare is always allowed.
-- Nothing else changes: teacher setup, appointments, guest links and the
-- double-booking rule stay exactly as they are.
create or replace function public.set_scheduling_mode(p_mode text, p_note text default null, p_acknowledge_open_items boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current public.academy_scheduling_mode%rowtype;
  v_readiness jsonb;
  v_open jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators can change the scheduling rules.' using errcode = '42501';
  end if;
  if p_mode not in ('prepare', 'enforced') then
    raise exception 'Choose prepare or enforced.' using errcode = '22023';
  end if;
  insert into public.academy_scheduling_mode (id, mode) values (true, 'prepare') on conflict (id) do nothing;
  select * into v_current from public.academy_scheduling_mode where id for update;
  if v_current.mode = p_mode then
    return jsonb_build_object('mode', p_mode, 'changed', false);
  end if;

  v_readiness := public.get_scheduling_readiness(12);
  v_open := jsonb_build_object('teachers', jsonb_array_length(v_readiness -> 'teachers'), 'appointments', (v_readiness ->> 'appointments_to_review')::integer);
  if p_mode = 'enforced' and ((v_open ->> 'teachers')::integer > 0 or (v_open ->> 'appointments')::integer > 0) and not coalesce(p_acknowledge_open_items, false) then
    raise exception 'READINESS_OPEN_ITEMS: % active teacher(s) still need setup and % upcoming appointment(s) need review. Confirm to enforce anyway.',
      v_open ->> 'teachers', v_open ->> 'appointments' using errcode = 'P0001';
  end if;

  update public.academy_scheduling_mode
  set mode = p_mode, changed_by = auth.uid(), changed_at = now(), note = nullif(btrim(coalesce(p_note, '')), '')
  where id;
  insert into public.academy_scheduling_mode_history (mode, previous_mode, changed_by, note, open_items)
  values (p_mode, v_current.mode, auth.uid(), nullif(btrim(coalesce(p_note, '')), ''), v_open);
  return jsonb_build_object('mode', p_mode, 'changed', true, 'open_items', v_open);
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. Access
-- ---------------------------------------------------------------------------

do $$
declare
  v_name text;
begin
  -- Internal: called only by the functions above (as owner) or by triggers.
  foreach v_name in array array[
    'academy_local_range(date, time, time, text)',
    'academy_teacher_available_ranges(uuid, timestamptz, timestamptz, boolean)',
    'academy_learner_available_ranges(uuid, uuid, timestamptz, timestamptz)',
    'academy_learner_scope(uuid, uuid)',
    'academy_appointments(timestamptz, timestamptz)',
    'academy_find_slot_conflict(uuid, uuid, uuid, timestamptz, integer, uuid, boolean)',
    'academy_raise_slot_conflict(text, uuid, uuid, timestamptz, text)',
    'academy_assert_teacher_free(uuid, timestamptz, integer, uuid)',
    'academy_assert_learner_free(uuid, uuid, timestamptz, integer, uuid)',
    'academy_assert_student_free(uuid, timestamptz, integer, uuid)',
    'academy_teacher_hours_problem(uuid, timestamptz, integer)',
    'academy_assert_teacher_hours(uuid, timestamptz, integer)',
    'academy_teacher_qualified(uuid, uuid, text)',
    'academy_assert_bookable(uuid, uuid, text, uuid, uuid, timestamptz, integer, uuid, boolean)',
    'academy_classes_slot_guard()',
    'academy_students_carry_lead_preferences()',
    'academy_students_before_insert_language()',
    'academy_slot_candidates(uuid, uuid, uuid, timestamptz, timestamptz, integer, uuid, integer)',
    'academy_teacher_attention(uuid, timestamptz, timestamptz)',
    'academy_assert_can_edit_learner(uuid, uuid)',
    'academy_schedule_occurrence_issues(uuid, uuid, text, jsonb, date, date)',
    'academy_materialize_schedules(uuid[], date, date)',
    'academy_raise_schedule_issue(timestamptz, text, timestamptz, text, text, integer)',
    'academy_materialize_student_schedule(uuid, date, date)',
    'academy_teacher_setup_missing(uuid, uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_name);
  end loop;

  -- Signed-in API: each function checks the caller's role itself.
  foreach v_name in array array[
    'academy_can_manage_teacher_hours()', 'academy_can_book()',
    'find_available_slots(uuid, timestamptz, timestamptz, integer, uuid, uuid, uuid, integer)',
    'find_eligible_teachers(uuid, text, timestamptz, timestamptz, integer, uuid, uuid, uuid)',
    'list_timetable(timestamptz, timestamptz, uuid, uuid, uuid, uuid, text, text)',
    'get_teacher_scheduling_profile(uuid)',
    'save_teacher_weekly_availability(uuid, text, jsonb)',
    'add_teacher_availability_exception(uuid, date, text, text, text, text)',
    'delete_teacher_availability_exception(uuid)',
    'save_teacher_qualifications(uuid, jsonb)',
    'get_learner_scheduling_profile(uuid, uuid)',
    'update_learner_booking_details(uuid, uuid, uuid, text, text)',
    'save_learner_availability(uuid, uuid, text, jsonb)',
    'book_trial_session(uuid, uuid, uuid, date, time, text, integer, text, text, text, text)',
    'book_regular_session(uuid, uuid, uuid, text, date, time, text, integer, text, text)',
    'reschedule_session(uuid, date, time, text, integer, text, text, integer)',
    'reassign_session_teacher(uuid, uuid, text)',
    'preview_recurring_schedule(uuid, uuid, uuid, text, text, jsonb, date, date)',
    'replace_student_class_schedules(uuid, uuid, uuid, text, jsonb, date, date, text)',
    'list_schedule_attention()',
    'academy_scheduling_enforced()',
    'assess_manual_slot(uuid, timestamptz, integer, uuid, text, uuid, uuid, uuid)',
    'get_scheduling_readiness(integer)',
    'get_teacher_setup_status(uuid, uuid, text)',
    'set_scheduling_mode(text, text, boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', v_name);
    execute format('grant execute on function public.%s to authenticated', v_name);
  end loop;
end $$;

-- materialize_scheduled_classes keeps its existing grant (dashboard page loads).
revoke all on function public.materialize_scheduled_classes(date, date) from public, anon;
grant execute on function public.materialize_scheduled_classes(date, date) to authenticated;

comment on function public.list_timetable(timestamptz, timestamptz, uuid, uuid, uuid, uuid, text, text) is
  'Unified dated timetable (classes + legacy trials, one row per booking) scoped to the caller''s role.';
comment on function public.find_available_slots(uuid, timestamptz, timestamptz, integer, uuid, uuid, uuid, integer) is
  'Bookable starts for a teacher and learner; occupied times are returned without other learners'' details.';

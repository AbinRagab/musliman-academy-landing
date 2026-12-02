-- Academy operations, step 2: one traceable session occurrence per class.
--
-- * public.classes.id is the stable identity of every session occurrence,
--   regular or trial. A trial keeps its assessment row in free_trials, linked
--   one-to-one through free_trials.class_id.
-- * starts_at (UTC) is derived from class_date + start_time in the session's own
--   IANA time zone, so daylight-saving changes are handled by Postgres.
-- * version is bumped whenever the time, duration, status, link or teacher
--   changes; reminders are tied to a version and lapse when it moves on.
-- * Booking, reschedule, cancellation and teacher reassignment are single
--   database transactions (security definer RPCs). Booking is idempotent per
--   booking key and serialized per lead and per teacher.
-- * Guests join through an unguessable per-session link: opening it shows a
--   landing page and records nothing; only the explicit Join action records a
--   join click, never attendance.
-- * Academy emails use the existing notification_events queue with their own
--   claim/authorize/complete/fail functions (event_type 'academy.%').
-- Requires 20261201090000_academy_trial_status_cancelled.sql.

-- ---------------------------------------------------------------------------
-- Role helpers and the trusted-write flag
-- ---------------------------------------------------------------------------

create or replace function public.academy_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active' and p.role::text = any(p_roles)
  );
$$;

-- Admissions owns leads and trials; academic roles own regular classes;
-- finance owns payments and teacher pay.
create or replace function public.academy_can_manage_trials()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'admissions']); $$;

create or replace function public.academy_can_manage_classes()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'academic_manager']); $$;

create or replace function public.academy_can_view_operations()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'academic_manager', 'admissions', 'finance']); $$;

create or replace function public.academy_can_manage_finance()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'finance']); $$;

create or replace function public.academy_can_enroll()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.academy_has_role(array['super_admin', 'admin', 'admissions', 'academic_manager']); $$;

-- Session RPCs set musliman.academy_ops for their own writes so the teacher
-- guards below can tell them apart from direct table updates. The previous
-- value is restored on exit, so nested calls stay correct.
create or replace function public.academy_ops_enter()
returns text
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_previous text := coalesce(current_setting('musliman.academy_ops', true), '');
begin
  perform set_config('musliman.academy_ops', 'on', true);
  return v_previous;
end;
$$;

create or replace function public.academy_ops_exit(p_previous text)
returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform set_config('musliman.academy_ops', coalesce(p_previous, ''), true);
end;
$$;

create or replace function public.academy_ops_trusted()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(current_setting('musliman.academy_ops', true), '') = 'on'
    or nullif(auth.role(), '') = 'service_role'
    or (nullif(auth.role(), '') is null and auth.uid() is null);
$$;

-- ---------------------------------------------------------------------------
-- Settings: one JSON policy document. Unknown business rules stay null and
-- surface as "review required" rather than being guessed.
-- ---------------------------------------------------------------------------

insert into public.academy_settings (key, value)
values (
  'academy_operations_policy',
  jsonb_build_object(
    'student_package', jsonb_build_object(
      'completed', 'deduct',
      -- Documented in DASHBOARD_SETUP.md (Payment Session Consumption).
      'student_absent', 'deduct',
      'excused', 'no_deduct',
      'teacher_absent', 'no_deduct',
      'academy_cancellation', 'no_deduct',
      'student_advance_cancellation', 'no_deduct',
      'student_late_cancellation', null
    ),
    'teacher_pay', jsonb_build_object(
      'regular_completed', 'completed_minutes',
      'trial_held', null,
      'trial_no_show', null,
      'student_absent', null,
      'student_late_cancellation', null
    ),
    'reminders', jsonb_build_object('offsets_minutes', jsonb_build_array(1440, 60), 'recipients', jsonb_build_array('learner', 'teacher')),
    'join_window', jsonb_build_object('before_minutes', 15, 'after_minutes', 15)
  )
)
on conflict (key) do nothing;

create or replace function public.academy_policy(p_path text[])
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select value #> p_path from public.academy_settings where key = 'academy_operations_policy';
$$;

create or replace function public.academy_valid_timezone(p_timezone text)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select p_timezone is not null and exists (select 1 from pg_timezone_names where name = p_timezone);
$$;

-- Accepted participant join links: Zoom meeting/webinar/personal links (never a
-- host start link), Google Meet codes and Microsoft Teams meeting links.
create or replace function public.is_allowed_meeting_url(p_url text)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select p_url is not null
    and length(p_url) <= 2048
    and p_url !~ '\s'
    and (
      (p_url ~ '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)?zoom\.us/(j|w|my)/[A-Za-z0-9._-]+(\?[A-Za-z0-9._~%=&+-]*)?$'
        and p_url !~* '[?&]zak=')
      or p_url ~ '^https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}(\?[A-Za-z0-9._~%=&+-]*)?$'
      or p_url ~ '^https://teams\.(microsoft|live)\.com/(l/meetup-join|meet)/[A-Za-z0-9._~%=&+:@/-]+(\?[A-Za-z0-9._~%=&+-]*)?$'
    );
$$;

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

-- Email queue columns used by the academy worker. The same definitions ship
-- with the Teacher Training notifications migration; both use "if not exists",
-- so either feature can be released first.
alter table public.notification_events
  add column if not exists dedupe_key text,
  add column if not exists attempt_count integer not null default 0,
  add column if not exists max_attempts integer not null default 5,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists last_error text,
  add column if not exists claimed_by text,
  add column if not exists claimed_at timestamptz,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists sent_at timestamptz,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text,
  add column if not exists session_version integer,
  add column if not exists metadata jsonb not null default '{}'::jsonb,
  add column if not exists send_authorized_at timestamptz,
  add column if not exists claimed_context_hash text;

-- One live event per logical notification (cancelled rows do not count).
create unique index if not exists notification_events_dedupe_key_active_idx
  on public.notification_events(dedupe_key)
  where dedupe_key is not null and status <> 'cancelled';

alter table public.leads
  add column if not exists email text;

-- Guardians are shared by siblings (one row per email); adults enroll with
-- their own details and need no guardian.
create table if not exists public.guardians (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  email text,
  phone text,
  relationship text,
  profile_id uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists guardians_email_unique on public.guardians(lower(email)) where email is not null;

alter table public.students
  add column if not exists timezone text,
  add column if not exists learner_type text,
  add column if not exists email text,
  add column if not exists phone text,
  add column if not exists guardian_id uuid references public.guardians(id) on delete set null,
  add column if not exists meeting_link text,
  add column if not exists enrolled_from_trial_id uuid references public.free_trials(id) on delete set null,
  add column if not exists enrolled_by uuid references public.profiles(id) on delete set null,
  add column if not exists enrolled_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'students_learner_type_supported' and conrelid = 'public.students'::regclass) then
    alter table public.students add constraint students_learner_type_supported check (learner_type is null or learner_type in ('adult', 'child'));
  end if;
end $$;
create index if not exists students_guardian_idx on public.students(guardian_id);
create index if not exists students_lead_idx on public.students(lead_id);

-- Teacher HR profile. Readable only by the teacher and academic administrators
-- (existing teachers RLS); pay rates live in teacher_pay_rates.
alter table public.teachers
  add column if not exists timezone text,
  add column if not exists email text,
  add column if not exists phone text,
  add column if not exists nationality text,
  add column if not exists date_of_birth date,
  add column if not exists years_experience integer check (years_experience is null or years_experience between 0 and 80),
  add column if not exists qualification text,
  add column if not exists academy_start_date date,
  add column if not exists agreed_hours_per_week numeric(5, 2) check (agreed_hours_per_week is null or agreed_hours_per_week between 0 and 168);

alter table public.classes
  add column if not exists session_type text not null default 'regular',
  add column if not exists lead_id uuid references public.leads(id) on delete set null,
  add column if not exists starts_at timestamptz,
  add column if not exists version integer not null default 1,
  add column if not exists booking_key text,
  add column if not exists cancellation_kind text,
  add column if not exists completed_minutes integer,
  add column if not exists payable_minutes_override integer,
  add column if not exists completed_at timestamptz,
  add column if not exists completed_by uuid references public.profiles(id) on delete set null,
  add column if not exists outcome_recorded_at timestamptz,
  add column if not exists outcome_recorded_by uuid references public.profiles(id) on delete set null,
  add column if not exists outcome_note text,
  add column if not exists progress_note text,
  add column if not exists student_summary text,
  add column if not exists report_submitted_at timestamptz,
  add column if not exists package_status text,
  add column if not exists created_by uuid references public.profiles(id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'classes_session_type_supported' and conrelid = 'public.classes'::regclass) then
    alter table public.classes add constraint classes_session_type_supported check (session_type in ('regular', 'trial'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'classes_cancellation_kind_supported' and conrelid = 'public.classes'::regclass) then
    alter table public.classes add constraint classes_cancellation_kind_supported
      check (cancellation_kind is null or cancellation_kind in ('academy', 'teacher', 'student_advance', 'student_late'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'classes_minutes_range' and conrelid = 'public.classes'::regclass) then
    alter table public.classes add constraint classes_minutes_range check (
      (completed_minutes is null or completed_minutes between 0 and 600)
      and (payable_minutes_override is null or payable_minutes_override between 0 and 600)
    );
  end if;
end $$;

create unique index if not exists classes_booking_key_unique on public.classes(booking_key) where booking_key is not null;
create index if not exists classes_teacher_starts_idx on public.classes(teacher_id, starts_at);
create index if not exists classes_student_starts_idx on public.classes(student_id, starts_at);
create index if not exists classes_starts_status_idx on public.classes(starts_at, status);
create index if not exists classes_lead_idx on public.classes(lead_id);

alter table public.free_trials
  add column if not exists class_id uuid references public.classes(id) on delete restrict,
  add column if not exists timezone text,
  add column if not exists duration_minutes integer,
  add column if not exists preparation_notes text,
  add column if not exists booking_key text,
  add column if not exists booked_by uuid references public.profiles(id) on delete set null,
  add column if not exists recitation_level text,
  add column if not exists tajweed_level text,
  add column if not exists arabic_level text,
  add column if not exists engagement text,
  add column if not exists recommended_level text,
  add column if not exists recommended_program_id uuid references public.programs(id) on delete set null,
  add column if not exists recommendation text,
  add column if not exists session_notes text,
  add column if not exists feedback_submitted_at timestamptz,
  add column if not exists feedback_submitted_by uuid references public.profiles(id) on delete set null,
  add column if not exists family_decision text,
  add column if not exists decline_reason text,
  add column if not exists decision_note text,
  add column if not exists decision_recorded_at timestamptz,
  add column if not exists decision_recorded_by uuid references public.profiles(id) on delete set null,
  add column if not exists follow_up_at timestamptz,
  add column if not exists follow_up_owner_id uuid references public.profiles(id) on delete set null;

do $$
declare
  v_duplicates integer;
begin
  if not exists (select 1 from pg_constraint where conname = 'free_trials_recommendation_supported' and conrelid = 'public.free_trials'::regclass) then
    alter table public.free_trials add constraint free_trials_recommendation_supported
      check (recommendation is null or recommendation in ('enroll', 'enroll_other_program', 'needs_follow_up', 'not_suitable'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'free_trials_family_decision_supported' and conrelid = 'public.free_trials'::regclass) then
    alter table public.free_trials add constraint free_trials_family_decision_supported
      check (family_decision is null or family_decision in ('awaiting_decision', 'enrolled', 'declined', 'follow_up_required'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'free_trials_decline_reason_supported' and conrelid = 'public.free_trials'::regclass) then
    alter table public.free_trials add constraint free_trials_decline_reason_supported
      check (decline_reason is null or decline_reason in ('schedule', 'price', 'not_ready', 'chose_other', 'no_response', 'other'));
  end if;

  -- One enrollment win per lead, so a repeat trial cannot count twice. Skipped
  -- (and reported by academy_reconciliation_report) if history already breaks it.
  select count(*) into v_duplicates from (
    select lead_id from public.free_trials where status = 'converted' and lead_id is not null
    group by lead_id having count(*) > 1
  ) d;
  if v_duplicates = 0 then
    create unique index if not exists free_trials_one_conversion_per_lead on public.free_trials(lead_id) where status = 'converted';
  else
    raise notice 'free_trials_one_conversion_per_lead not created: % lead(s) have several converted trials.', v_duplicates;
  end if;
end $$;

create unique index if not exists free_trials_class_unique on public.free_trials(class_id) where class_id is not null;
create unique index if not exists free_trials_booking_key_unique on public.free_trials(booking_key) where booking_key is not null;
create index if not exists free_trials_lead_status_idx on public.free_trials(lead_id, status);

-- Append-only history of every change to an occurrence (who, when, why, before/after).
create table if not exists public.class_occurrence_events (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  event_type text not null,
  old_values jsonb,
  new_values jsonb,
  reason text,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists class_occurrence_events_class_idx on public.class_occurrence_events(class_id, created_at);

-- Internal teacher notes, kept apart from the student-visible class row.
create table if not exists public.class_internal_notes (
  class_id uuid primary key references public.classes(id) on delete cascade,
  note text not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Guest access to exactly one session. No RLS policies: only the RPCs below read it.
create table if not exists public.session_guest_links (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  student_id uuid references public.students(id) on delete set null,
  token text not null unique,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id) on delete set null,
  constraint session_guest_links_token_length check (length(token) >= 48)
);
create unique index if not exists session_guest_links_active_class_idx on public.session_guest_links(class_id) where revoked_at is null;

-- Join clicks. Evidence that someone pressed Join in time, never attendance.
create table if not exists public.session_join_events (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete restrict,
  participant_role text not null check (participant_role in ('learner', 'teacher')),
  participant_key text not null,
  via text not null check (via in ('guest_link', 'dashboard')),
  actor_profile_id uuid,
  class_version integer not null,
  clicked_at timestamptz not null,
  click_minute timestamptz not null,
  constraint session_join_events_once_per_minute unique (class_id, participant_key, click_minute)
);
create index if not exists session_join_events_class_idx on public.session_join_events(class_id, participant_role);

-- ---------------------------------------------------------------------------
-- Occurrence triggers
-- ---------------------------------------------------------------------------

create or replace function public.academy_classes_before_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.timezone := coalesce(nullif(btrim(new.timezone), ''), 'Africa/Cairo');
  new.session_type := coalesce(new.session_type, 'regular');

  if new.start_time is not null then
    new.end_time := (new.start_time + make_interval(mins => greatest(coalesce(new.duration_minutes, 30), 1)))::time;
  end if;

  begin
    new.starts_at := (new.class_date::timestamp + coalesce(new.start_time, time '00:00')) at time zone new.timezone;
  exception when invalid_parameter_value then
    -- Legacy rows with an unknown zone keep it; academy_reconciliation_report lists them.
    new.starts_at := (new.class_date::timestamp + coalesce(new.start_time, time '00:00')) at time zone 'Africa/Cairo';
  end;

  if tg_op = 'UPDATE' then
    if old.starts_at is not null and (
      new.starts_at is distinct from old.starts_at
      or new.duration_minutes is distinct from old.duration_minutes
      or new.status is distinct from old.status
      or new.meeting_link is distinct from old.meeting_link
      or new.teacher_id is distinct from old.teacher_id
    ) then
      new.version := old.version + 1;
    end if;

    if not public.academy_ops_trusted() and public.get_current_user_role() = 'teacher' then
      -- Internal notes never live on the student-readable row.
      if new.teacher_notes is distinct from old.teacher_notes then
        if nullif(btrim(coalesce(new.teacher_notes, '')), '') is not null then
          insert into public.class_internal_notes (class_id, note, updated_by, updated_at)
          values (new.id, new.teacher_notes, auth.uid(), now())
          on conflict (class_id) do update set note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
        end if;
        new.teacher_notes := old.teacher_notes;
      end if;

      if (new.student_id, new.teacher_id, new.program_id, new.class_date, new.start_time, new.duration_minutes,
          new.meeting_link, new.status, new.session_type, new.lead_id, new.completed_minutes, new.payable_minutes_override,
          new.timezone, new.schedule_id, new.cancellation_kind, new.booking_key)
        is distinct from
         (old.student_id, old.teacher_id, old.program_id, old.class_date, old.start_time, old.duration_minutes,
          old.meeting_link, old.status, old.session_type, old.lead_id, old.completed_minutes, old.payable_minutes_override,
          old.timezone, old.schedule_id, old.cancellation_kind, old.booking_key) then
        raise exception 'Teachers change a session''s time, status or minutes through the session actions.' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists academy_classes_before_write on public.classes;
create trigger academy_classes_before_write before insert or update on public.classes
  for each row execute function public.academy_classes_before_write();

-- Teachers write trials only through submit_trial_feedback / record_session_outcome.
create or replace function public.academy_free_trials_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not public.academy_ops_trusted() and public.get_current_user_role() = 'teacher' then
    raise exception 'Teachers update trials through the trial report.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists academy_free_trials_guard on public.free_trials;
create trigger academy_free_trials_guard before update on public.free_trials
  for each row execute function public.academy_free_trials_guard();

create or replace function public.academy_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if nullif(auth.role(), '') = 'service_role' or (nullif(auth.role(), '') is null and auth.uid() is null) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'This history is append-only.' using errcode = '42501';
end;
$$;

drop trigger if exists class_occurrence_events_append_only on public.class_occurrence_events;
create trigger class_occurrence_events_append_only before update or delete on public.class_occurrence_events
  for each row execute function public.academy_append_only();
drop trigger if exists session_join_events_append_only on public.session_join_events;
create trigger session_join_events_append_only before update or delete on public.session_join_events
  for each row execute function public.academy_append_only();

-- Backfill starts_at without touching updated_at or versions.
alter table public.classes disable trigger classes_set_updated_at;
update public.classes set starts_at = null where starts_at is null;
alter table public.classes enable trigger classes_set_updated_at;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

create or replace function public.academy_log_class_event(p_class_id uuid, p_event_type text, p_old jsonb, p_new jsonb, p_reason text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.class_occurrence_events (class_id, event_type, old_values, new_values, reason, actor_id)
  values (p_class_id, p_event_type, p_old, p_new, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid());
$$;

create or replace function public.academy_class_snapshot(p_class public.classes)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'class_date', p_class.class_date, 'start_time', p_class.start_time, 'timezone', p_class.timezone,
    'starts_at', p_class.starts_at, 'duration_minutes', p_class.duration_minutes, 'status', p_class.status,
    'teacher_id', p_class.teacher_id, 'meeting_link_set', p_class.meeting_link is not null, 'version', p_class.version
  );
$$;

create or replace function public.academy_lead_log(p_lead_id uuid, p_action text, p_description text, p_old text, p_new text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by)
  select p_lead_id, p_action, p_description, p_old, p_new, auth.uid() where p_lead_id is not null;
$$;

-- The learner's contact for a session: the lead for a trial; for a regular
-- class the adult learner, or the guardian of a child.
create or replace function public.academy_learner_contact(p_class_id uuid)
returns table (learner_name text, email text, lead_id uuid, student_id uuid)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
begin
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    return;
  end if;

  if v_class.student_id is not null then
    return query
      select s.student_name,
        nullif(btrim(coalesce(
          case when coalesce(s.learner_type, 'child') = 'adult' then coalesce(s.email, g.email) else coalesce(g.email, s.email) end,
          '')), ''),
        s.lead_id, s.id
      from public.students s
      left join public.guardians g on g.id = s.guardian_id
      where s.id = v_class.student_id;
  else
    return query
      select l.full_name, nullif(btrim(coalesce(l.email, '')), ''), l.id, null::uuid
      from public.leads l where l.id = v_class.lead_id;
  end if;
end;
$$;

-- The zone a learner reads session times in.
create or replace function public.academy_learner_timezone(p_class_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select ft.timezone from public.free_trials ft where ft.class_id = c.id),
    (select s.timezone from public.students s where s.id = c.student_id),
    c.timezone)
  from public.classes c where c.id = p_class_id;
$$;

create or replace function public.academy_teacher_contact(p_teacher_id uuid)
returns table (teacher_name text, email text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(p.full_name, t.full_name), nullif(btrim(coalesce(p.email, t.email, '')), '')
  from public.teachers t
  left join public.profiles p on p.id = t.profile_id
  where t.id = p_teacher_id;
$$;

create or replace function public.academy_ensure_guest_link(p_class_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_token text;
  v_class public.classes%rowtype;
begin
  select token into v_token from public.session_guest_links where class_id = p_class_id and revoked_at is null;
  if v_token is not null then
    return v_token;
  end if;

  select * into v_class from public.classes where id = p_class_id;
  -- 64 hex characters from two v4 UUIDs (244 random bits, strong RNG).
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.session_guest_links (class_id, lead_id, student_id, token, created_by)
  values (p_class_id, v_class.lead_id, v_class.student_id, v_token, auth.uid())
  on conflict (class_id) where revoked_at is null do nothing;

  select token into v_token from public.session_guest_links where class_id = p_class_id and revoked_at is null;
  return v_token;
end;
$$;

create or replace function public.academy_assert_teacher_free(p_teacher_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_conflict public.classes%rowtype;
begin
  -- Serializes bookings for one teacher, so two concurrent bookings cannot both pass.
  perform pg_advisory_xact_lock(hashtextextended('academy-teacher-slot:' || p_teacher_id::text, 0));

  select * into v_conflict
  from public.classes c
  where c.teacher_id = p_teacher_id
    and c.id is distinct from p_exclude_class_id
    and c.status in ('scheduled', 'rescheduled', 'live')
    and c.starts_at < p_starts_at + make_interval(mins => p_duration)
    and p_starts_at < c.starts_at + make_interval(mins => greatest(coalesce(c.duration_minutes, 30), 1))
  order by c.starts_at
  limit 1;

  if v_conflict.id is not null then
    raise exception 'TEACHER_CONFLICT: The teacher already has a session at % (%).',
      to_char(v_conflict.starts_at at time zone v_conflict.timezone, 'YYYY-MM-DD HH24:MI'), v_conflict.timezone
      using errcode = 'P0001', hint = v_conflict.id::text;
  end if;
end;
$$;

create or replace function public.academy_assert_student_free(p_student_id uuid, p_starts_at timestamptz, p_duration integer, p_exclude_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_conflict public.classes%rowtype;
begin
  if p_student_id is null then
    return;
  end if;
  select * into v_conflict
  from public.classes c
  where c.student_id = p_student_id
    and c.id is distinct from p_exclude_class_id
    and c.status in ('scheduled', 'rescheduled', 'live')
    and c.starts_at < p_starts_at + make_interval(mins => p_duration)
    and p_starts_at < c.starts_at + make_interval(mins => greatest(coalesce(c.duration_minutes, 30), 1))
  limit 1;

  if v_conflict.id is not null then
    raise exception 'STUDENT_CONFLICT: The learner already has a session at % (%).',
      to_char(v_conflict.starts_at at time zone v_conflict.timezone, 'YYYY-MM-DD HH24:MI'), v_conflict.timezone
      using errcode = 'P0001', hint = v_conflict.id::text;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notifications (academy.% events)
-- ---------------------------------------------------------------------------

create or replace function public.notification_events_guard_academy()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_academy boolean := (tg_op <> 'INSERT' and old.event_type like 'academy.%')
    or (tg_op <> 'DELETE' and new.event_type like 'academy.%');
begin
  if v_academy
    and nullif(auth.role(), '') is distinct from 'service_role'
    and not (nullif(auth.role(), '') is null and auth.uid() is null)
    and coalesce(current_setting('musliman.academy_notifications', true), '') <> 'on' then
    raise exception 'Academy notifications are managed by the academy notification system.' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists notification_events_guard_academy on public.notification_events;
create trigger notification_events_guard_academy before insert or update or delete on public.notification_events
  for each row execute function public.notification_events_guard_academy();

create index if not exists notification_events_academy_due_idx
  on public.notification_events(status, (coalesce(next_attempt_at, scheduled_for, created_at)))
  where event_type like 'academy.%';
create index if not exists notification_events_academy_entity_idx
  on public.notification_events(related_entity_id, status)
  where event_type like 'academy.%';

-- The legacy SQL processor must leave academy (and training) events alone.
create or replace function public.process_scheduled_notification_events(p_limit integer default 50)
returns integer
language plpgsql
security definer
set search_path = public
as $$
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
      and coalesce(scheduled_for, now()) <= now()
      and coalesce(event_type, '') not like 'training.%'
      and coalesce(event_type, '') not like 'academy.%'
    order by scheduled_for nulls first, created_at
    limit p_limit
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

    if v_event.channel = 'in_app' and v_event.recipient_id is not null then
      insert into public.in_app_notifications(event_id, recipient_id, recipient_role, title, message, type, related_entity_type, related_entity_id, related_url)
      values (
        v_event.id, v_event.recipient_id, v_event.recipient_role, coalesce(v_template.title, v_event.event_type), v_message,
        case
          when v_event.event_type like '%warning%' then 'warning'
          when v_event.event_type like '%alert%' or v_event.event_type like '%missing%' then 'alert'
          when v_event.event_type like '%reminder%' then 'reminder'
          else 'system'
        end,
        v_event.related_entity_type, v_event.related_entity_id, null
      );

      update public.notification_events set status = 'sent', processed_at = now() where id = v_event.id;
      insert into public.notification_logs(event_id, recipient_id, recipient_role, channel, template_key, provider, status, sent_at, created_at)
      values (v_event.id, v_event.recipient_id, v_event.recipient_role, v_event.channel, v_event.template_key, 'in_app', 'sent', now(), now());
      v_count := v_count + 1;
    else
      update public.notification_events set status = 'pending' where id = v_event.id;
    end if;
  end loop;

  return v_count;
end;
$$;

create or replace function public.academy_enqueue_event(
  p_class public.classes,
  p_event_type text,
  p_recipient_kind text,
  p_dedupe_key text,
  p_scheduled_for timestamptz,
  p_metadata jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous text := coalesce(current_setting('musliman.academy_notifications', true), '');
begin
  perform set_config('musliman.academy_notifications', 'on', true);
  insert into public.notification_events (
    event_type, related_entity_type, related_entity_id, recipient_role, channel, template_key,
    payload, status, scheduled_for, dedupe_key, session_version, metadata
  )
  values (
    p_event_type, 'class', p_class.id, p_recipient_kind, 'email', p_event_type,
    '{}'::jsonb, 'pending', p_scheduled_for, p_dedupe_key, p_class.version,
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('class_id', p_class.id, 'recipient_kind', p_recipient_kind)
  )
  on conflict (dedupe_key) where dedupe_key is not null and status <> 'cancelled' do nothing;
  perform set_config('musliman.academy_notifications', v_previous, true);
end;
$$;

-- Cancels unsent academy emails for a class. p_before_version null = all
-- (cancellation); otherwise only those tied to an older version (reschedule).
-- Invitations are never version-bound: they re-render with current details.
create or replace function public.academy_cancel_session_notifications(p_class_id uuid, p_reason text, p_before_version integer)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous text := coalesce(current_setting('musliman.academy_notifications', true), '');
  v_count integer;
begin
  perform set_config('musliman.academy_notifications', 'on', true);
  update public.notification_events
  set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason,
      claimed_by = null, claimed_at = null, lease_expires_at = null, send_authorized_at = null
  where related_entity_id = p_class_id
    and event_type like 'academy.%'
    and status in ('pending', 'processing')
    and send_authorized_at is null
    and (
      p_before_version is null
      or (event_type <> 'academy.trial_invitation' and coalesce(session_version, 0) < p_before_version)
    );
  get diagnostics v_count = row_count;
  perform set_config('musliman.academy_notifications', v_previous, true);
  return v_count;
end;
$$;

-- Queues what a session needs now. p_kind: 'booked' (invitation + reminders),
-- 'rescheduled' (change notice + reminders), 'reminders' (reminders only).
create or replace function public.academy_enqueue_session_notifications(p_class_id uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_offsets jsonb := coalesce(public.academy_policy(array['reminders', 'offsets_minutes']), '[1440, 60]'::jsonb);
  v_recipients jsonb := coalesce(public.academy_policy(array['reminders', 'recipients']), '["learner", "teacher"]'::jsonb);
  v_offset integer;
  v_recipient text;
  v_learner_email text;
  v_teacher_email text;
begin
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null or v_class.status not in ('scheduled', 'rescheduled') or v_class.starts_at is null then
    return;
  end if;

  select email into v_learner_email from public.academy_learner_contact(v_class.id);
  select email into v_teacher_email from public.academy_teacher_contact(v_class.teacher_id);

  if p_kind = 'booked' and v_class.session_type = 'trial' and v_learner_email is not null then
    perform public.academy_enqueue_event(v_class, 'academy.trial_invitation', 'learner',
      'academy.invitation:' || v_class.id, now(), '{}'::jsonb);
  end if;

  if p_kind = 'rescheduled' then
    if v_learner_email is not null then
      perform public.academy_enqueue_event(v_class, 'academy.session_rescheduled', 'learner',
        format('academy.rescheduled:%s:%s:learner', v_class.id, v_class.version), now(), '{}'::jsonb);
    end if;
    if v_teacher_email is not null then
      perform public.academy_enqueue_event(v_class, 'academy.session_rescheduled', 'teacher',
        format('academy.rescheduled:%s:%s:teacher', v_class.id, v_class.version), now(), '{}'::jsonb);
    end if;
  end if;

  for v_offset in select (jsonb_array_elements_text(v_offsets))::integer loop
    continue when v_offset is null or v_offset <= 0 or v_class.starts_at - make_interval(mins => v_offset) <= now();
    for v_recipient in select jsonb_array_elements_text(v_recipients) loop
      continue when v_recipient = 'learner' and v_learner_email is null;
      continue when v_recipient = 'teacher' and v_teacher_email is null;
      continue when v_recipient not in ('learner', 'teacher');
      perform public.academy_enqueue_event(v_class, 'academy.session_reminder', v_recipient,
        format('academy.reminder:%s:%s:%s:%s', v_class.id, v_class.version, v_offset, v_recipient),
        v_class.starts_at - make_interval(mins => v_offset),
        jsonb_build_object('offset_minutes', v_offset));
    end loop;
  end loop;
end;
$$;

-- The address an academy email would go to right now.
create or replace function public.academy_event_recipient_email(p_event public.notification_events)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text;
begin
  if p_event.recipient_role = 'teacher' then
    select c.email into v_email
    from public.classes cl cross join lateral public.academy_teacher_contact(cl.teacher_id) c
    where cl.id = p_event.related_entity_id;
  else
    select email into v_email from public.academy_learner_contact(p_event.related_entity_id);
  end if;
  return lower(v_email);
end;
$$;

create or replace function public.academy_notification_invalid_reason(p_event public.notification_events)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_email text;
begin
  select * into v_class from public.classes where id = p_event.related_entity_id;
  if v_class.id is null then
    return 'Session no longer exists.';
  end if;
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
    return 'Session is ' || v_class.status || '.';
  end if;
  if p_event.event_type <> 'academy.trial_invitation' and coalesce(p_event.session_version, 0) <> v_class.version then
    return 'Session details changed after this email was queued.';
  end if;
  if p_event.event_type = 'academy.session_reminder' and v_class.starts_at <= now() then
    return 'Session already started.';
  end if;
  -- A reminder that could not go out on time (for example while delivery was
  -- paused) is dropped rather than sent late.
  if p_event.event_type = 'academy.session_reminder' and p_event.scheduled_for is not null
     and now() > p_event.scheduled_for + interval '30 minutes' then
    return 'Reminder is no longer timely (it was due more than 30 minutes ago).';
  end if;
  if v_class.starts_at + make_interval(mins => coalesce(v_class.duration_minutes, 30)) <= now() then
    return 'Session is over.';
  end if;

  if p_event.recipient_role = 'teacher' then
    select email into v_email from public.academy_teacher_contact(v_class.teacher_id);
  else
    select email into v_email from public.academy_learner_contact(v_class.id);
  end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return 'Recipient has no valid email address.';
  end if;
  return null;
end;
$$;

create or replace function public.academy_notification_context(p_event public.notification_events)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_learner record;
  v_teacher record;
  v_program text;
  v_token text;
  v_recipient jsonb;
begin
  select * into v_class from public.classes where id = p_event.related_entity_id;
  select * into v_learner from public.academy_learner_contact(v_class.id);
  select * into v_teacher from public.academy_teacher_contact(v_class.teacher_id);
  select name into v_program from public.programs where id = v_class.program_id;

  if p_event.recipient_role = 'teacher' then
    v_recipient := jsonb_build_object('kind', 'teacher', 'name', v_teacher.teacher_name, 'email', v_teacher.email,
      'timezone', coalesce((select t.timezone from public.teachers t where t.id = v_class.teacher_id), v_class.timezone));
  else
    select token into v_token from public.session_guest_links where class_id = v_class.id and revoked_at is null;
    -- Learners read times in their own zone (trial: the zone it was booked in; student: their profile zone).
    v_recipient := jsonb_build_object('kind', 'learner', 'name', v_learner.learner_name, 'email', v_learner.email,
      'timezone', public.academy_learner_timezone(v_class.id));
  end if;

  return jsonb_build_object(
    'kind', p_event.event_type,
    'recipient', v_recipient,
    'session', jsonb_build_object(
      'class_id', v_class.id,
      'session_type', v_class.session_type,
      'learner_name', v_learner.learner_name,
      'program', coalesce(v_program, 'Musliman Academy class'),
      'teacher_name', v_teacher.teacher_name,
      'starts_at', v_class.starts_at,
      'timezone', v_class.timezone,
      'duration_minutes', coalesce(v_class.duration_minutes, 30),
      'has_link', public.is_allowed_meeting_url(v_class.meeting_link),
      'version', v_class.version
    ),
    'guest_token', v_token,
    'offset_minutes', p_event.metadata -> 'offset_minutes'
  );
end;
$$;

drop function if exists public.claim_academy_notifications(text, integer, integer);

-- p_allowlist (lower-case addresses): staging/staff test mode. Only emails to
-- these addresses are claimed; every other academy email stays pending,
-- untouched, until full delivery is enabled.
create or replace function public.claim_academy_notifications(p_worker text, p_limit integer default 20, p_lease_seconds integer default 300, p_allowlist text[] default null)
returns table (event_id uuid, event_type text, dedupe_key text, attempt_count integer, context jsonb)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_event public.notification_events;
  v_reason text;
  v_context jsonb;
begin
  if coalesce(btrim(p_worker), '') = '' then
    raise exception 'A worker id is required.' using errcode = '22023';
  end if;
  perform set_config('musliman.academy_notifications', 'on', true);

  for v_event in
    select * from public.notification_events e
    where e.event_type like 'academy.%'
      and (
        (e.status = 'pending' and coalesce(e.next_attempt_at, e.scheduled_for, e.created_at) <= now())
        or (e.status = 'processing' and e.lease_expires_at < now())
      )
      and (p_allowlist is null or public.academy_event_recipient_email(e) = any(p_allowlist))
    order by coalesce(e.next_attempt_at, e.scheduled_for, e.created_at), e.created_at
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  loop
    v_reason := public.academy_notification_invalid_reason(v_event);
    if v_reason is not null then
      update public.notification_events
      set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason,
          claimed_by = null, claimed_at = null, lease_expires_at = null, send_authorized_at = null
      where id = v_event.id;
      continue;
    end if;

    if v_event.attempt_count >= v_event.max_attempts then
      update public.notification_events
      set status = 'failed', processed_at = now(), claimed_by = null, claimed_at = null, lease_expires_at = null,
          send_authorized_at = null, last_error = coalesce(last_error, 'Delivery attempts exhausted.')
      where id = v_event.id;
      continue;
    end if;

    v_context := public.academy_notification_context(v_event);
    update public.notification_events
    set status = 'processing', claimed_by = p_worker, claimed_at = now(),
        lease_expires_at = now() + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds, 300), 3600))),
        attempt_count = v_event.attempt_count + 1, send_authorized_at = null,
        claimed_context_hash = md5(v_context::text)
    where id = v_event.id;

    event_id := v_event.id;
    event_type := v_event.event_type;
    dedupe_key := v_event.dedupe_key;
    attempt_count := v_event.attempt_count + 1;
    context := v_context;
    return next;
  end loop;

  perform set_config('musliman.academy_notifications', '', true);
end;
$$;

-- Final check right before the provider call: 'send', 'cancelled', 'requeued',
-- 'lease_expired' or 'not_owner'. Locks the class first (same order as a
-- reschedule), so a concurrent reschedule either finishes first (and this
-- event is cancelled or requeued) or waits until the email is authorized.
create or replace function public.authorize_academy_notification_send(p_event_id uuid, p_worker text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.notification_events;
  v_reason text;
begin
  perform 1 from public.classes c
  where c.id = (select related_entity_id from public.notification_events where id = p_event_id)
  for share;

  select * into v_event from public.notification_events where id = p_event_id for update;
  if v_event.id is null or v_event.status <> 'processing' or v_event.claimed_by is distinct from p_worker then
    return 'not_owner';
  end if;
  if v_event.lease_expires_at < now() then
    return 'lease_expired';
  end if;

  perform set_config('musliman.academy_notifications', 'on', true);
  v_reason := public.academy_notification_invalid_reason(v_event);
  if v_reason is not null then
    update public.notification_events
    set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason,
        claimed_by = null, claimed_at = null, lease_expires_at = null
    where id = v_event.id;
    perform set_config('musliman.academy_notifications', '', true);
    return 'cancelled';
  end if;

  if v_event.claimed_context_hash is distinct from md5(public.academy_notification_context(v_event)::text) then
    update public.notification_events
    set status = 'pending', next_attempt_at = now(), claimed_by = null, claimed_at = null, lease_expires_at = null,
        attempt_count = greatest(v_event.attempt_count - 1, 0)
    where id = v_event.id;
    perform set_config('musliman.academy_notifications', '', true);
    return 'requeued';
  end if;

  update public.notification_events set send_authorized_at = now() where id = v_event.id;
  perform set_config('musliman.academy_notifications', '', true);
  return 'send';
end;
$$;

create or replace function public.complete_academy_notification(p_event_id uuid, p_worker text, p_provider text, p_provider_message_id text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.notification_events;
begin
  perform set_config('musliman.academy_notifications', 'on', true);
  update public.notification_events
  set status = 'sent', sent_at = now(), processed_at = now(), last_error = null,
      claimed_by = null, claimed_at = null, lease_expires_at = null
  where id = p_event_id and status = 'processing' and claimed_by = p_worker and event_type like 'academy.%'
  returning * into v_event;
  perform set_config('musliman.academy_notifications', '', true);

  if v_event.id is null then
    return false;
  end if;

  insert into public.notification_logs (event_id, recipient_id, recipient_role, channel, template_key, provider, provider_message_id, status, sent_at)
  values (v_event.id, v_event.recipient_id, v_event.recipient_role, v_event.channel, v_event.template_key,
    left(coalesce(p_provider, 'email'), 50), left(p_provider_message_id, 200), 'sent', now());
  return true;
end;
$$;

create or replace function public.fail_academy_notification(p_event_id uuid, p_worker text, p_error text, p_permanent boolean default false)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.notification_events;
  v_final boolean;
  v_error text := left(coalesce(nullif(btrim(p_error), ''), 'Unknown delivery error.'), 500);
begin
  select * into v_event from public.notification_events
  where id = p_event_id and status = 'processing' and claimed_by = p_worker and event_type like 'academy.%'
  for update;
  if v_event.id is null then
    return 'not_owner';
  end if;

  v_final := coalesce(p_permanent, false) or v_event.attempt_count >= v_event.max_attempts;
  perform set_config('musliman.academy_notifications', 'on', true);
  update public.notification_events
  set status = case when v_final then 'failed' else 'pending' end,
      processed_at = case when v_final then now() else processed_at end,
      next_attempt_at = case when v_final then null
        else now() + least(interval '1 hour', interval '1 minute' * power(2, greatest(v_event.attempt_count - 1, 0))) end,
      last_error = v_error, send_authorized_at = null,
      claimed_by = null, claimed_at = null, lease_expires_at = null
  where id = v_event.id;
  perform set_config('musliman.academy_notifications', '', true);

  insert into public.notification_logs (event_id, recipient_id, recipient_role, channel, template_key, provider, status, error_message)
  values (v_event.id, v_event.recipient_id, v_event.recipient_role, v_event.channel, v_event.template_key, 'email',
    case when v_final then 'failed' else 'retry' end, v_error);
  return case when v_final then 'failed' else 'retry' end;
end;
$$;

-- Staff retry of a failed academy email. The event keeps its identity (and
-- provider idempotency key); attempts start again.
create or replace function public.retry_academy_notification(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.notification_events;
  v_class public.classes%rowtype;
  v_reason text;
begin
  select * into v_event from public.notification_events where id = p_event_id and event_type like 'academy.%' for update;
  if v_event.id is null then
    raise exception 'Email not found.' using errcode = 'P0002';
  end if;
  select * into v_class from public.classes where id = v_event.related_entity_id;
  if not (
    (v_class.session_type = 'trial' and public.academy_can_manage_trials())
    or public.academy_can_manage_classes()
  ) then
    raise exception 'You cannot retry this email.' using errcode = '42501';
  end if;
  if v_event.status <> 'failed' then
    raise exception 'Only failed emails can be retried (this one is %).', v_event.status using errcode = 'P0001';
  end if;
  v_reason := public.academy_notification_invalid_reason(v_event);
  if v_reason is not null then
    raise exception 'This email is no longer valid: %', v_reason using errcode = 'P0001';
  end if;

  perform set_config('musliman.academy_notifications', 'on', true);
  update public.notification_events
  set status = 'pending', attempt_count = 0, next_attempt_at = now(), processed_at = null,
      metadata = metadata || jsonb_build_object('retried_by', auth.uid(), 'retried_at', now())
  where id = v_event.id;
  perform set_config('musliman.academy_notifications', '', true);
  perform public.academy_log_class_event(v_class.id, 'email_retried', jsonb_build_object('event_id', v_event.id, 'last_error', v_event.last_error), null, null);
  return 'pending';
end;
$$;

-- Queue the trial invitation when it was not queued at booking (for example
-- the email address was added later). Never creates a second live invitation.
create or replace function public.queue_session_invitation(p_class_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_email text;
  v_status text;
begin
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null or v_class.session_type <> 'trial' or not public.academy_can_manage_trials() then
    raise exception 'Trial session not available.' using errcode = '42501';
  end if;
  if v_class.status not in ('scheduled', 'rescheduled') then
    raise exception 'Invitations are only sent for upcoming sessions.' using errcode = 'P0001';
  end if;
  select email into v_email from public.academy_learner_contact(v_class.id);
  if v_email is null then
    raise exception 'NO_EMAIL: Add the learner or guardian email to the lead first, or copy the guest link.' using errcode = 'P0001';
  end if;

  perform public.academy_ensure_guest_link(v_class.id);
  select status into v_status from public.notification_events
  where dedupe_key = 'academy.invitation:' || v_class.id and status <> 'cancelled';
  if v_status is not null then
    return v_status;
  end if;
  perform public.academy_enqueue_event(v_class, 'academy.trial_invitation', 'learner', 'academy.invitation:' || v_class.id, now(), '{}'::jsonb);
  perform public.academy_log_class_event(v_class.id, 'invitation_queued', null, null, null);
  return 'pending';
end;
$$;

-- ---------------------------------------------------------------------------
-- Booking and occurrence changes
-- ---------------------------------------------------------------------------

create or replace function public.list_trial_teacher_options()
returns table (
  id uuid, profile_id uuid, full_name text, gender text, specialization text, languages text[],
  availability text, availability_json jsonb, timezone text, active_students bigint, upcoming_trials bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not (public.academy_can_manage_trials() or public.academy_can_enroll()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select t.id, t.profile_id, coalesce(p.full_name, t.full_name), t.gender, t.specialization, t.languages,
      t.availability, t.availability_json, t.timezone,
      (select count(*) from public.students s where s.assigned_teacher_id = t.id and coalesce(s.status, 'active') = 'active'),
      (select count(*) from public.classes c where c.teacher_id = t.id and c.session_type = 'trial'
         and c.status in ('scheduled', 'rescheduled') and c.starts_at >= now())
    from public.teachers t
    left join public.profiles p on p.id = t.profile_id
    where coalesce(t.status, 'active') = 'active'
      and (p.id is null or p.status = 'active')
    order by coalesce(p.full_name, t.full_name);
end;
$$;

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
  v_lead public.leads%rowtype;
  v_teacher public.teachers%rowtype;
  v_trial public.free_trials%rowtype;
  v_class public.classes%rowtype;
  v_starts_at timestamptz;
  v_link text := nullif(btrim(coalesce(p_meeting_link, '')), '');
  v_duration integer := coalesce(p_duration_minutes, 30);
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

  select * into v_teacher from public.teachers where id = p_teacher_id;
  if v_teacher.id is null or coalesce(v_teacher.status, 'active') <> 'active' then
    raise exception 'Select an active teacher.' using errcode = '22023';
  end if;

  v_starts_at := (p_class_date::timestamp + p_start_time) at time zone p_timezone;
  perform public.academy_assert_teacher_free(p_teacher_id, v_starts_at, v_duration, null);

  v_ops := public.academy_ops_enter();

  insert into public.classes (
    session_type, lead_id, teacher_id, program_id, class_date, start_time, duration_minutes, timezone,
    meeting_link, platform, lesson_title, status, booking_key, created_by
  )
  values (
    'trial', p_lead_id, p_teacher_id, coalesce(p_program_id, v_lead.program_id), p_class_date, p_start_time, v_duration, p_timezone,
    v_link, case when v_link like 'https://meet.google.com/%' then 'Google Meet' when v_link like 'https://teams.%' then 'Teams' else 'Zoom' end,
    'Free trial class', 'scheduled', p_booking_key, auth.uid()
  )
  returning * into v_class;

  insert into public.free_trials (
    lead_id, teacher_id, program_id, class_id, trial_date, trial_time, timezone, duration_minutes, meeting_link,
    status, preparation_notes, booking_key, booked_by
  )
  values (
    p_lead_id, p_teacher_id, coalesce(p_program_id, v_lead.program_id), v_class.id, p_class_date, p_start_time, p_timezone, v_duration, v_link,
    'scheduled', nullif(btrim(coalesce(p_preparation_notes, '')), ''), p_booking_key, auth.uid()
  )
  returning * into v_trial;

  perform public.academy_ensure_guest_link(v_class.id);

  update public.leads
  set status = 'trial_scheduled',
      assigned_teacher_id = p_teacher_id,
      program_id = coalesce(program_id, p_program_id),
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

create or replace function public.academy_assert_can_change_session(p_class public.classes)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_class.id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;
  if p_class.session_type = 'trial' then
    if not (public.academy_can_manage_trials() or public.academy_can_manage_classes()) then
      raise exception 'Only admissions and administrators can change trial sessions.' using errcode = '42501';
    end if;
  elsif not public.academy_can_manage_classes() then
    raise exception 'Only academic administrators can change classes.' using errcode = '42501';
  end if;
end;
$$;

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

  perform public.academy_assert_teacher_free(v_class.teacher_id, v_starts_at, v_duration, v_class.id);
  perform public.academy_assert_student_free(v_class.student_id, v_starts_at, v_duration, v_class.id);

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
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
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

  perform public.academy_assert_teacher_free(p_teacher_id, v_class.starts_at, coalesce(v_class.duration_minutes, 30), v_class.id);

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

create or replace function public.set_session_meeting_link(p_class_id uuid, p_meeting_link text)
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
  v_link text := nullif(btrim(coalesce(p_meeting_link, '')), '');
begin
  select * into v_class from public.classes where id = p_class_id for update;
  perform public.academy_assert_can_change_session(v_class);
  v_before := v_class;
  if v_link is not null and not public.is_allowed_meeting_url(v_link) then
    raise exception 'INVALID_LINK: Use a Zoom, Google Meet or Teams participant join link.' using errcode = '22023';
  end if;
  if v_link is not distinct from v_class.meeting_link then
    return jsonb_build_object('class_id', v_class.id, 'changed', false);
  end if;
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
    raise exception 'The link can only be changed before the session ends.' using errcode = 'P0001';
  end if;

  v_ops := public.academy_ops_enter();
  update public.classes set meeting_link = v_link, updated_at = now() where id = v_class.id returning * into v_class;
  if v_class.session_type = 'trial' then
    update public.free_trials set meeting_link = v_link, updated_at = now() where class_id = v_class.id;
  end if;
  perform public.academy_log_class_event(v_class.id, 'link_changed', public.academy_class_snapshot(v_before), public.academy_class_snapshot(v_class), null);
  -- The version moved: re-queue reminders so they carry the new state.
  perform public.academy_cancel_session_notifications(v_class.id, 'Meeting link changed.', v_class.version);
  perform public.academy_enqueue_session_notifications(v_class.id, 'reminders');
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'changed', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Joining
-- ---------------------------------------------------------------------------

create or replace function public.academy_join_window(p_class public.classes)
returns table (opens_at timestamptz, closes_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p_class.starts_at - make_interval(mins => coalesce((public.academy_policy(array['join_window', 'before_minutes']))::text::integer, 15)),
    p_class.starts_at + make_interval(mins => coalesce(p_class.duration_minutes, 30)
      + coalesce((public.academy_policy(array['join_window', 'after_minutes']))::text::integer, 15));
$$;

create or replace function public.academy_record_join(p_class public.classes, p_role text, p_participant_key text, p_via text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- At most one event per participant and minute, and 50 per session.
  if (select count(*) from public.session_join_events e where e.class_id = p_class.id and e.participant_key = p_participant_key) < 50 then
    insert into public.session_join_events (class_id, participant_role, participant_key, via, actor_profile_id, class_version, clicked_at, click_minute)
    values (p_class.id, p_role, p_participant_key, p_via, auth.uid(), p_class.version, now(), date_trunc('minute', now()))
    on conflict on constraint session_join_events_once_per_minute do nothing;
  end if;
end;
$$;

-- Guest landing page data. Read-only: opening or previewing records nothing.
create or replace function public.get_guest_session(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_link public.session_guest_links%rowtype;
  v_class public.classes%rowtype;
  v_window record;
  v_learner text;
  v_teacher text;
  v_program text;
  v_state text;
begin
  if p_token is null or length(p_token) < 48 or length(p_token) > 128 then
    return jsonb_build_object('state', 'not_found');
  end if;
  select * into v_link from public.session_guest_links where token = p_token and revoked_at is null;
  if v_link.id is null then
    return jsonb_build_object('state', 'not_found');
  end if;
  select * into v_class from public.classes where id = v_link.class_id;
  select * into v_window from public.academy_join_window(v_class);
  select split_part(btrim(learner_name), ' ', 1) into v_learner from public.academy_learner_contact(v_class.id);
  select teacher_name into v_teacher from public.academy_teacher_contact(v_class.teacher_id);
  select name into v_program from public.programs where id = v_class.program_id;

  v_state := case
    when v_class.status = 'cancelled' then 'cancelled'
    when v_class.status not in ('scheduled', 'rescheduled', 'live') then 'ended'
    when now() > v_window.closes_at then 'ended'
    when not public.is_allowed_meeting_url(v_class.meeting_link) then 'link_pending'
    when now() < v_window.opens_at then 'not_open'
    else 'open'
  end;

  return jsonb_build_object(
    'state', v_state,
    'session_type', v_class.session_type,
    'learner_first_name', v_learner,
    'program', v_program,
    'teacher_name', v_teacher,
    'starts_at', v_class.starts_at,
    'timezone', public.academy_learner_timezone(v_class.id),
    'duration_minutes', coalesce(v_class.duration_minutes, 30),
    'join_opens_at', v_window.opens_at,
    'join_closes_at', v_window.closes_at
  );
end;
$$;

create or replace function public.guest_join_session(p_token text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_guest jsonb := public.get_guest_session(p_token);
  v_link public.session_guest_links%rowtype;
  v_class public.classes%rowtype;
begin
  case v_guest ->> 'state'
    when 'open' then null;
    when 'not_open' then raise exception 'NOT_OPEN: Joining opens shortly before the session starts.' using errcode = '55000';
    when 'link_pending' then raise exception 'NO_LINK: The meeting link is not ready yet. Please contact the academy.' using errcode = '55000';
    when 'cancelled' then raise exception 'CANCELLED: This session was cancelled.' using errcode = '55000';
    when 'ended' then raise exception 'ENDED: This session has ended.' using errcode = '55000';
    else raise exception 'NOT_FOUND: This invitation link is not valid.' using errcode = '42501';
  end case;

  select * into v_link from public.session_guest_links where token = p_token and revoked_at is null;
  select * into v_class from public.classes where id = v_link.class_id;
  perform public.academy_record_join(v_class, 'learner',
    case when v_class.student_id is not null then 'student:' || v_class.student_id else 'lead:' || v_class.lead_id end,
    'guest_link');
  return v_class.meeting_link;
end;
$$;

-- Dashboard Join for the assigned teacher or the linked learner/guardian.
create or replace function public.join_class_session(p_class_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_window record;
  v_teacher_id uuid := public.current_teacher_id();
  v_role text;
  v_key text;
begin
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    raise exception 'NOT_FOUND: Session not available.' using errcode = '42501';
  end if;

  if v_teacher_id is not null and v_class.teacher_id = v_teacher_id then
    v_role := 'teacher';
    v_key := 'teacher:' || v_teacher_id;
  elsif v_class.student_id is not null and exists (
    select 1 from public.students s where s.id = v_class.student_id and s.profile_id = auth.uid()
  ) then
    v_role := 'learner';
    v_key := 'student:' || v_class.student_id;
  else
    raise exception 'NOT_FOUND: Session not available.' using errcode = '42501';
  end if;

  if v_class.status = 'cancelled' then
    raise exception 'CANCELLED: This session was cancelled.' using errcode = '55000';
  end if;
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
    raise exception 'ENDED: This session has ended.' using errcode = '55000';
  end if;
  select * into v_window from public.academy_join_window(v_class);
  if now() < v_window.opens_at then
    raise exception 'NOT_OPEN: Joining opens shortly before the session starts.' using errcode = '55000';
  end if;
  if now() > v_window.closes_at then
    raise exception 'ENDED: This session has ended.' using errcode = '55000';
  end if;
  if not public.is_allowed_meeting_url(v_class.meeting_link) then
    raise exception 'NO_LINK: The meeting link is not ready yet.' using errcode = '55000';
  end if;

  perform public.academy_record_join(v_class, v_role, v_key, 'dashboard');

  if v_role = 'teacher' then
    insert into public.teacher_session_checkins (class_id, teacher_id, scheduled_start_at, joined_at, status)
    values (v_class.id, v_teacher_id, v_class.starts_at, now(), 'joined')
    on conflict (class_id, teacher_id) do update
      set joined_at = coalesce(public.teacher_session_checkins.joined_at, excluded.joined_at), updated_at = now();
  end if;

  return v_class.meeting_link;
end;
$$;

-- Staff: the guest link token for a session (copy for manual delivery).
create or replace function public.get_session_guest_link(p_class_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
begin
  select * into v_class from public.classes where id = p_class_id;
  perform public.academy_assert_can_change_session(v_class);
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
    raise exception 'Guest links are only issued for upcoming sessions.' using errcode = 'P0001';
  end if;
  return public.academy_ensure_guest_link(v_class.id);
end;
$$;

-- Teachers' existing lifecycle buttons keep working; they now run as trusted writes.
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
begin
  v_teacher_id := public.current_teacher_id();
  if v_teacher_id is null then
    raise exception 'Teacher session is required before class check-in.';
  end if;

  select * into v_class from public.classes where id = p_class_id and teacher_id = v_teacher_id;
  if v_class.id is null then
    raise exception 'A valid assigned concrete class record is required before class check-in.';
  end if;
  if v_class.status = 'cancelled' then
    raise exception 'Cancelled classes cannot be started or ended.';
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

  select * into v_class from public.classes where id = p_class_id;
  return jsonb_build_object('classId', v_class.id, 'classStatus', v_class.status, 'checkinStatus', v_status);
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------

alter table public.class_occurrence_events enable row level security;
alter table public.class_internal_notes enable row level security;
alter table public.session_guest_links enable row level security;
alter table public.session_join_events enable row level security;

-- Guest tokens are reachable only through the RPCs, never through the API.
revoke all on public.session_guest_links from anon, authenticated;

drop policy if exists "Operations staff read class history" on public.class_occurrence_events;
create policy "Operations staff read class history" on public.class_occurrence_events
  for select to authenticated using (public.academy_can_view_operations());
drop policy if exists "Teachers read own class history" on public.class_occurrence_events;
create policy "Teachers read own class history" on public.class_occurrence_events
  for select to authenticated using (exists (select 1 from public.classes c where c.id = class_occurrence_events.class_id and c.teacher_id = public.current_teacher_id()));

drop policy if exists "Academic staff manage internal notes" on public.class_internal_notes;
create policy "Academic staff manage internal notes" on public.class_internal_notes
  for all to authenticated using (public.academy_can_manage_classes()) with check (public.academy_can_manage_classes());
drop policy if exists "Teachers manage own class internal notes" on public.class_internal_notes;
create policy "Teachers manage own class internal notes" on public.class_internal_notes
  for all to authenticated
  using (exists (select 1 from public.classes c where c.id = class_internal_notes.class_id and c.teacher_id = public.current_teacher_id()))
  with check (exists (select 1 from public.classes c where c.id = class_internal_notes.class_id and c.teacher_id = public.current_teacher_id()));

drop policy if exists "Operations staff read join clicks" on public.session_join_events;
create policy "Operations staff read join clicks" on public.session_join_events
  for select to authenticated using (public.academy_can_view_operations());
drop policy if exists "Teachers read own session join clicks" on public.session_join_events;
create policy "Teachers read own session join clicks" on public.session_join_events
  for select to authenticated using (exists (select 1 from public.classes c where c.id = session_join_events.class_id and c.teacher_id = public.current_teacher_id()));

-- Admissions see the trial occurrences they book.
drop policy if exists "Admissions view trial sessions" on public.classes;
create policy "Admissions view trial sessions" on public.classes
  for select to authenticated using (session_type = 'trial' and public.academy_can_manage_trials());

-- Move existing internal notes off the student-readable class row (content preserved).
insert into public.class_internal_notes (class_id, note, updated_at)
select id, teacher_notes, coalesce(updated_at, now())
from public.classes
where nullif(btrim(coalesce(teacher_notes, '')), '') is not null
on conflict (class_id) do nothing;
alter table public.classes disable trigger classes_set_updated_at;
alter table public.classes disable trigger academy_classes_before_write;
update public.classes c set teacher_notes = null
where c.teacher_notes is not null and exists (select 1 from public.class_internal_notes n where n.class_id = c.id);
alter table public.classes enable trigger academy_classes_before_write;
alter table public.classes enable trigger classes_set_updated_at;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'academy_ops_enter()', 'academy_ops_exit(text)', 'academy_log_class_event(uuid, text, jsonb, jsonb, text)',
    'academy_lead_log(uuid, text, text, text, text)', 'academy_learner_contact(uuid)', 'academy_teacher_contact(uuid)',
    'academy_ensure_guest_link(uuid)', 'academy_learner_timezone(uuid)', 'academy_assert_teacher_free(uuid, timestamptz, integer, uuid)',
    'academy_assert_student_free(uuid, timestamptz, integer, uuid)',
    'academy_enqueue_event(public.classes, text, text, text, timestamptz, jsonb)',
    'academy_cancel_session_notifications(uuid, text, integer)', 'academy_enqueue_session_notifications(uuid, text)',
    'academy_notification_invalid_reason(public.notification_events)', 'academy_notification_context(public.notification_events)',
    'claim_academy_notifications(text, integer, integer, text[])', 'authorize_academy_notification_send(uuid, text)',
    'academy_event_recipient_email(public.notification_events)',
    'complete_academy_notification(uuid, text, text, text)', 'fail_academy_notification(uuid, text, text, boolean)',
    'academy_record_join(public.classes, text, text, text)', 'academy_assert_can_change_session(public.classes)',
    'academy_join_window(public.classes)',
    -- The operations policy (package and teacher-pay rules) is read only by the
    -- functions above as owner; guests get their join window from get_guest_session.
    'academy_policy(text[])'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_name);
  end loop;

  foreach v_name in array array[
    'book_trial_session(uuid, uuid, uuid, date, time, text, integer, text, text, text)',
    'reschedule_session(uuid, date, time, text, integer, text, text, integer)',
    'cancel_session(uuid, text, text)', 'reassign_session_teacher(uuid, uuid, text)',
    'set_session_meeting_link(uuid, text)', 'join_class_session(uuid)', 'get_session_guest_link(uuid)',
    'retry_academy_notification(uuid)', 'queue_session_invitation(uuid)', 'list_trial_teacher_options()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', v_name);
    execute format('grant execute on function public.%s to authenticated', v_name);
  end loop;
end $$;

grant execute on function public.claim_academy_notifications(text, integer, integer, text[]) to service_role;
grant execute on function public.authorize_academy_notification_send(uuid, text) to service_role;
grant execute on function public.complete_academy_notification(uuid, text, text, text) to service_role;
grant execute on function public.fail_academy_notification(uuid, text, text, boolean) to service_role;

revoke all on function public.get_guest_session(text) from public;
revoke all on function public.guest_join_session(text) from public;
grant execute on function public.get_guest_session(text) to anon, authenticated;
grant execute on function public.guest_join_session(text) to anon, authenticated;

comment on column public.classes.starts_at is 'UTC start derived from class_date + start_time in classes.timezone (maintained by trigger).';
comment on column public.classes.version is 'Bumped when time, duration, status, link or teacher changes; reminders are bound to a version.';
comment on column public.classes.student_summary is 'Teacher summary visible to the student/guardian. Internal notes live in class_internal_notes.';
comment on table public.session_join_events is 'Join clicks (evidence someone pressed Join in time). Not attendance and not minutes taught.';

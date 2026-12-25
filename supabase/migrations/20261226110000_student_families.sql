-- Phase 5C: family relationships and direct student creation (owner decisions D3, D8; clarifications 1, 5).
--
-- Families
--   student_guardians links learners and guardians: many guardians per learner, many learners per guardian.
--   Per learner: at most one active link per guardian, exactly one primary contact while any link is active, and
--   at most one designated payer. Links are never deleted: unlinking records who, when and why.
--   students.guardian_id mirrors the primary contact, so enrolment, readiness and account-status code keep working.
--   Linking never creates an account and never grants access: students.profile_id is never touched here, and no
--   row policy anywhere reads student_guardians to grant access to student records (clarification 1).
--   Existing rows are not linked automatically. A new student saved with a guardian (enrolment or direct creation)
--   gets that guardian as its primary link at insert time, because staff entered it explicitly.
--
-- Direct student creation
--   create_student_direct() adds a learner who did not come through a lead (sibling, transfer, walk-in). It records
--   the signed-in actor, the reason and a creation event; possible duplicates are returned as warnings and stored
--   with the event, never blocking and never merging. lead_id and enrolled_at stay empty, so admissions KPIs
--   (A5/A6 conversion, A10 enrolments) do not change. No login account is created and nothing is sent.
--
-- History: student_history_events is append-only for API roles (no insert, update or delete privileges; written
-- only by the functions below).
--
-- Writes go only through SECURITY DEFINER functions with explicit role checks that follow the existing students
-- policies: academic roles (super admin, admin, academic manager) for every student; admissions only for students
-- that came from a lead (the students admissions can already see). Finance can read links (to see the payer).
-- Direct creation: academic roles only (the roles that manage students).

-- Tables -----------------------------------------------------------------------------------------------------

create table public.student_guardians (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  guardian_id uuid not null references public.guardians(id) on delete restrict,
  relationship text,
  is_primary_contact boolean not null default false,
  is_payer boolean not null default false,
  linked_by uuid references public.profiles(id) on delete set null,
  link_reason text not null,
  linked_at timestamptz not null default now(),
  unlinked_at timestamptz,
  unlinked_by uuid references public.profiles(id) on delete set null,
  unlink_reason text,
  constraint student_guardians_link_reason check (length(btrim(link_reason)) >= 10),
  constraint student_guardians_unlink_reason check (
    (unlinked_at is null and unlink_reason is null) or (unlinked_at is not null and length(btrim(coalesce(unlink_reason, ''))) >= 10)),
  constraint student_guardians_unlinked_roles check (unlinked_at is null or (not is_primary_contact and not is_payer))
);
create unique index student_guardians_active_pair on public.student_guardians (student_id, guardian_id) where unlinked_at is null;
create unique index student_guardians_one_primary on public.student_guardians (student_id) where unlinked_at is null and is_primary_contact;
create unique index student_guardians_one_payer on public.student_guardians (student_id) where unlinked_at is null and is_payer;
create index student_guardians_guardian on public.student_guardians (guardian_id) where unlinked_at is null;

create table public.student_history_events (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  kind text not null,
  actor_id uuid references public.profiles(id) on delete set null,
  reason text,
  details jsonb not null default '{}'::jsonb,
  -- clock_timestamp: several events written in one transaction keep their real order.
  created_at timestamptz not null default clock_timestamp(),
  constraint student_history_events_kind check (kind in ('created_direct', 'guardian_linked', 'guardian_unlinked', 'guardian_roles_changed'))
);
create index student_history_events_student on public.student_history_events (student_id, created_at desc);

alter table public.student_guardians enable row level security;
alter table public.student_history_events enable row level security;
revoke all on public.student_guardians from anon, authenticated;
revoke all on public.student_history_events from anon, authenticated;
grant select on public.student_guardians to authenticated;
grant select on public.student_history_events to authenticated;

-- Helpers ----------------------------------------------------------------------------------------------------

-- Who may see and manage a student's family: the same people who can see the student in the students policies.
create or replace function public.academy_can_manage_student_family(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.academy_has_role(array['super_admin', 'admin', 'academic_manager'])
    or (public.academy_has_role(array['admissions'])
        and exists (select 1 from public.students s where s.id = p_student_id and s.lead_id is not null));
$$;

create policy "Family staff read guardian links" on public.student_guardians
  for select to authenticated using (public.academy_can_manage_student_family(student_id) or public.academy_can_manage_finance());
create policy "Family staff read student history" on public.student_history_events
  for select to authenticated using (public.academy_can_manage_student_family(student_id));

create or replace function public.academy_student_event(p_student_id uuid, p_kind text, p_reason text, p_details jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.student_history_events (student_id, kind, actor_id, reason, details)
  values (p_student_id, p_kind, auth.uid(), p_reason, coalesce(p_details, '{}'::jsonb));
$$;

create or replace function public.academy_require_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
begin
  if length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'REASON_REQUIRED: Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  return btrim(p_reason);
end;
$$;

-- Keeps students.guardian_id equal to the active primary contact (or empty).
create or replace function public.academy_sync_primary_guardian(p_student_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.students s
  set guardian_id = (select g.guardian_id from public.student_guardians g
                     where g.student_id = s.id and g.unlinked_at is null and g.is_primary_contact limit 1)
  where s.id = p_student_id
    and s.guardian_id is distinct from (select g.guardian_id from public.student_guardians g
                     where g.student_id = s.id and g.unlinked_at is null and g.is_primary_contact limit 1);
$$;

-- A student saved with a guardian (enrolment or direct creation) gets that guardian as its primary link.
create or replace function public.academy_students_link_new_guardian()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text := coalesce(nullif(current_setting('academy.guardian_link_reason', true), ''), 'Guardian entered at enrolment.');
begin
  if new.guardian_id is not null then
    insert into public.student_guardians (student_id, guardian_id, relationship, is_primary_contact, is_payer, linked_by, link_reason)
    values (new.id, new.guardian_id, (select relationship from public.guardians where id = new.guardian_id), true,
      coalesce(nullif(current_setting('academy.guardian_link_payer', true), ''), 'false')::boolean, auth.uid(), v_reason)
    on conflict do nothing;
    perform public.academy_student_event(new.id, 'guardian_linked', v_reason,
      jsonb_build_object('guardian_id', new.guardian_id, 'primary', true, 'source', 'student_created'));
  end if;
  return null;
end;
$$;
create trigger academy_students_link_new_guardian after insert on public.students
  for each row execute function public.academy_students_link_new_guardian();

-- Reads ------------------------------------------------------------------------------------------------------

create or replace function public.get_student_family(p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
begin
  if not public.academy_can_manage_student_family(p_student_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student_id;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'student_id', v_student.id,
    'learner_type', v_student.learner_type,
    'links', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'guardian_id', g.id, 'full_name', g.full_name, 'email', g.email, 'phone', g.phone,
        'relationship', coalesce(l.relationship, g.relationship), 'primary', l.is_primary_contact, 'payer', l.is_payer,
        'has_account', g.profile_id is not null, 'linked_at', l.linked_at,
        'siblings', coalesce((select jsonb_agg(jsonb_build_object('student_id', s2.id, 'name', s2.student_name, 'status', s2.status) order by s2.student_name)
          from public.student_guardians l2 join public.students s2 on s2.id = l2.student_id
          where l2.guardian_id = g.id and l2.unlinked_at is null and l2.student_id <> v_student.id and public.academy_can_manage_student_family(s2.id)), '[]'::jsonb)
      ) order by l.is_primary_contact desc, l.linked_at)
      from public.student_guardians l join public.guardians g on g.id = l.guardian_id
      where l.student_id = v_student.id and l.unlinked_at is null), '[]'::jsonb),
    -- A guardian set before Phase 5C (students.guardian_id without a link): shown for staff to confirm, never linked automatically.
    'unconfirmed_guardian', (select jsonb_build_object('guardian_id', g.id, 'full_name', g.full_name, 'email', g.email, 'phone', g.phone)
      from public.guardians g
      where g.id = v_student.guardian_id
        and not exists (select 1 from public.student_guardians l where l.student_id = v_student.id and l.guardian_id = g.id and l.unlinked_at is null)),
    'history', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'reason', e.reason, 'details', e.details, 'at', e.created_at,
        'actor', (select p.full_name from public.profiles p where p.id = e.actor_id)) order by e.created_at desc)
      from public.student_history_events e where e.student_id = v_student.id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.get_guardian_family(p_guardian_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_guardian public.guardians%rowtype;
begin
  if not public.academy_can_enroll() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_guardian from public.guardians where id = p_guardian_id;
  if v_guardian.id is null then
    raise exception 'Guardian not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'guardian_id', v_guardian.id, 'full_name', v_guardian.full_name, 'email', v_guardian.email, 'phone', v_guardian.phone,
    'relationship', v_guardian.relationship, 'has_account', v_guardian.profile_id is not null,
    'learners', coalesce((select jsonb_agg(jsonb_build_object('link_id', l.id, 'student_id', s.id, 'name', s.student_name, 'status', s.status,
        'relationship', coalesce(l.relationship, v_guardian.relationship), 'primary', l.is_primary_contact, 'payer', l.is_payer) order by s.student_name)
      from public.student_guardians l join public.students s on s.id = l.student_id
      where l.guardian_id = v_guardian.id and l.unlinked_at is null and public.academy_can_manage_student_family(s.id)), '[]'::jsonb)
  );
end;
$$;

-- Possible duplicates for a guardian (by email, phone or name). A warning only.
create or replace function public.find_guardian_matches(p_full_name text, p_email text, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := public.lead_phone_key(p_phone);
  v_name text := public.lead_name_key(p_full_name);
begin
  if not public.academy_can_enroll() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('guardian_id', g.id, 'full_name', g.full_name, 'email', g.email, 'phone', g.phone,
      'same_email', v_email is not null and lower(g.email) = v_email,
      'same_phone', v_phone is not null and public.lead_phone_key(g.phone) = v_phone,
      'same_name', v_name is not null and public.lead_name_key(g.full_name) = v_name,
      'learners', (select count(*) from public.student_guardians l where l.guardian_id = g.id and l.unlinked_at is null)) order by g.full_name)
    from public.guardians g
    where (v_email is not null and lower(g.email) = v_email)
       or (v_phone is not null and public.lead_phone_key(g.phone) = v_phone)
       or (v_name is not null and public.lead_name_key(g.full_name) = v_name)), '[]'::jsonb);
end;
$$;

-- Possible duplicates for a new student (students and leads, by email, phone or name). A warning only.
create or replace function public.find_student_matches(p_name text, p_email text, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := public.lead_phone_key(p_phone);
  v_name text := public.lead_name_key(p_name);
  v_sees_leads boolean := public.academy_has_role(array['super_admin', 'admin', 'admissions']);
  v_leads jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('lead_id', l.id, 'full_name', case when v_sees_leads then l.full_name end, 'status', l.status,
      'same_email', v_email is not null and lower(l.email) = v_email,
      'same_phone', v_phone is not null and public.lead_phone_key(l.whatsapp) = v_phone,
      'same_name', v_name is not null and public.lead_name_key(l.full_name) = v_name) order by l.created_at desc), '[]'::jsonb)
    into v_leads
  from public.leads l
  where not coalesce(l.is_internal, false)
    and ((v_email is not null and lower(l.email) = v_email)
      or (v_phone is not null and public.lead_phone_key(l.whatsapp) = v_phone)
      or (v_name is not null and public.lead_name_key(l.full_name) = v_name));
  return jsonb_build_object(
    'students', coalesce((select jsonb_agg(jsonb_build_object('student_id', s.id, 'name', s.student_name, 'status', s.status,
        'same_email', v_email is not null and lower(s.email) = v_email,
        'same_phone', v_phone is not null and (public.lead_phone_key(s.phone) = v_phone or public.lead_phone_key(s.whatsapp) = v_phone),
        'same_name', v_name is not null and public.lead_name_key(s.student_name) = v_name) order by s.created_at desc)
      from public.students s
      where (v_email is not null and lower(s.email) = v_email)
         or (v_phone is not null and (public.lead_phone_key(s.phone) = v_phone or public.lead_phone_key(s.whatsapp) = v_phone))
         or (v_name is not null and public.lead_name_key(s.student_name) = v_name)), '[]'::jsonb),
    -- Lead names only for roles that can already read leads; others see that a lead exists.
    'leads', v_leads
  );
end;
$$;

-- Writes -----------------------------------------------------------------------------------------------------

create or replace function public.create_guardian(p_full_name text, p_email text, p_phone text, p_relationship text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_existing uuid;
  v_id uuid;
begin
  if not public.academy_can_enroll() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_full_name, '')), '') is null then
    raise exception 'Guardian name is required.' using errcode = '22023';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'A guardian needs an email or phone.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Guardian email is not valid.' using errcode = '22023';
  end if;
  if v_email is not null then
    select id into v_existing from public.guardians where lower(email) = v_email;
    if v_existing is not null then
      -- Never merged silently: the dashboard offers to link the existing guardian instead.
      raise exception 'GUARDIAN_EXISTS: A guardian with this email already exists.' using errcode = '23505', hint = v_existing::text;
    end if;
  end if;
  insert into public.guardians (full_name, email, phone, relationship, created_by)
  values (btrim(p_full_name), v_email, v_phone, nullif(btrim(coalesce(p_relationship, '')), ''), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.link_student_guardian(p_student_id uuid, p_guardian_id uuid, p_relationship text, p_primary boolean, p_payer boolean, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text;
  v_has_primary boolean;
  v_primary boolean;
  v_id uuid;
begin
  if not public.academy_can_manage_student_family(p_student_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  v_reason := public.academy_require_reason(p_reason);
  perform 1 from public.students where id = p_student_id for update;
  if not found then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.guardians where id = p_guardian_id) then
    raise exception 'Guardian not found.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.student_guardians where student_id = p_student_id and guardian_id = p_guardian_id and unlinked_at is null) then
    raise exception 'ALREADY_LINKED: This guardian is already linked to the student.' using errcode = '23505';
  end if;

  v_has_primary := exists (select 1 from public.student_guardians where student_id = p_student_id and unlinked_at is null and is_primary_contact);
  -- The first guardian is the primary contact; later ones only when asked.
  v_primary := coalesce(p_primary, false) or not v_has_primary;
  if v_primary then
    update public.student_guardians set is_primary_contact = false where student_id = p_student_id and unlinked_at is null and is_primary_contact;
  end if;
  if coalesce(p_payer, false) then
    update public.student_guardians set is_payer = false where student_id = p_student_id and unlinked_at is null and is_payer;
  end if;

  insert into public.student_guardians (student_id, guardian_id, relationship, is_primary_contact, is_payer, linked_by, link_reason)
  values (p_student_id, p_guardian_id, nullif(btrim(coalesce(p_relationship, '')), ''), v_primary, coalesce(p_payer, false), auth.uid(), v_reason)
  returning id into v_id;

  perform public.academy_sync_primary_guardian(p_student_id);
  perform public.academy_student_event(p_student_id, 'guardian_linked', v_reason,
    jsonb_build_object('guardian_id', p_guardian_id, 'link_id', v_id, 'primary', v_primary, 'payer', coalesce(p_payer, false)));
  return v_id;
end;
$$;

create or replace function public.unlink_student_guardian(p_link_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text;
  v_link public.student_guardians%rowtype;
begin
  select * into v_link from public.student_guardians where id = p_link_id and unlinked_at is null;
  if v_link.id is null or not public.academy_can_manage_student_family(v_link.student_id) then
    if not public.academy_can_enroll() then
      raise exception 'Not allowed.' using errcode = '42501';
    end if;
    raise exception 'Link not found or already removed.' using errcode = 'P0002';
  end if;
  v_reason := public.academy_require_reason(p_reason);
  perform 1 from public.students where id = v_link.student_id for update;
  if v_link.is_primary_contact and exists (
      select 1 from public.student_guardians where student_id = v_link.student_id and unlinked_at is null and id <> v_link.id) then
    raise exception 'PRIMARY_REQUIRED: Make another guardian the primary contact first.' using errcode = '22023';
  end if;
  update public.student_guardians
  set unlinked_at = now(), unlinked_by = auth.uid(), unlink_reason = v_reason, is_primary_contact = false, is_payer = false
  where id = v_link.id;
  perform public.academy_sync_primary_guardian(v_link.student_id);
  perform public.academy_student_event(v_link.student_id, 'guardian_unlinked', v_reason,
    jsonb_build_object('guardian_id', v_link.guardian_id, 'link_id', v_link.id, 'was_primary', v_link.is_primary_contact, 'was_payer', v_link.is_payer));
end;
$$;

create or replace function public.set_student_guardian_roles(p_link_id uuid, p_primary boolean, p_payer boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text;
  v_link public.student_guardians%rowtype;
begin
  select * into v_link from public.student_guardians where id = p_link_id and unlinked_at is null;
  if v_link.id is null or not public.academy_can_manage_student_family(v_link.student_id) then
    if not public.academy_can_enroll() then
      raise exception 'Not allowed.' using errcode = '42501';
    end if;
    raise exception 'Link not found or already removed.' using errcode = 'P0002';
  end if;
  v_reason := public.academy_require_reason(p_reason);
  perform 1 from public.students where id = v_link.student_id for update;
  if v_link.is_primary_contact and not coalesce(p_primary, true) then
    raise exception 'PRIMARY_REQUIRED: Make another guardian the primary contact instead.' using errcode = '22023';
  end if;
  if coalesce(p_primary, false) and not v_link.is_primary_contact then
    update public.student_guardians set is_primary_contact = false where student_id = v_link.student_id and unlinked_at is null and is_primary_contact;
    update public.student_guardians set is_primary_contact = true where id = v_link.id;
  end if;
  if p_payer is not null and p_payer is distinct from v_link.is_payer then
    if p_payer then
      update public.student_guardians set is_payer = false where student_id = v_link.student_id and unlinked_at is null and is_payer;
    end if;
    update public.student_guardians set is_payer = p_payer where id = v_link.id;
  end if;
  perform public.academy_sync_primary_guardian(v_link.student_id);
  perform public.academy_student_event(v_link.student_id, 'guardian_roles_changed', v_reason,
    jsonb_build_object('guardian_id', v_link.guardian_id, 'link_id', v_link.id, 'primary', coalesce(p_primary, v_link.is_primary_contact), 'payer', coalesce(p_payer, v_link.is_payer)));
end;
$$;

create or replace function public.create_student_direct(p_payload jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_name text := nullif(btrim(coalesce(v_payload ->> 'student_name', '')), '');
  v_type text := nullif(v_payload ->> 'learner_type', '');
  v_program uuid := nullif(v_payload ->> 'program_id', '')::uuid;
  v_language text := nullif(v_payload ->> 'teaching_language', '');
  v_timezone text := nullif(v_payload ->> 'timezone', '');
  v_email text := lower(nullif(btrim(coalesce(v_payload ->> 'email', '')), ''));
  v_phone text := nullif(btrim(coalesce(v_payload ->> 'phone', '')), '');
  v_status text := coalesce(nullif(v_payload ->> 'status', ''), 'active');
  v_guardian_id uuid := nullif(v_payload -> 'guardian' ->> 'guardian_id', '')::uuid;
  v_guardian_new jsonb := v_payload -> 'guardian' -> 'new';
  v_payer boolean := coalesce((v_payload -> 'guardian' ->> 'is_payer')::boolean, false);
  v_matches jsonb;
  v_student uuid;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  v_reason := public.academy_require_reason(p_reason);
  if v_name is null then
    raise exception 'Student name is required.' using errcode = '22023';
  end if;
  if v_type is null or v_type not in ('adult', 'child') then
    raise exception 'Learner type must be adult or child.' using errcode = '22023';
  end if;
  if v_program is null or not exists (select 1 from public.programs where id = v_program) then
    raise exception 'Program is required.' using errcode = '22023';
  end if;
  if v_language is null or not exists (select 1 from public.teaching_languages where code = v_language) then
    raise exception 'Teaching language is required.' using errcode = '22023';
  end if;
  if v_timezone is null or not public.academy_valid_timezone(v_timezone) then
    raise exception 'A valid time zone is required.' using errcode = '22023';
  end if;
  if v_status not in ('active', 'pending_start') then
    raise exception 'Status must be active or pending_start.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Student email is not valid.' using errcode = '22023';
  end if;
  if v_type = 'adult' and v_email is null and v_phone is null then
    raise exception 'An adult learner needs an email or phone.' using errcode = '22023';
  end if;
  if v_type = 'child' and v_guardian_id is null and v_guardian_new is null then
    raise exception 'GUARDIAN_REQUIRED: A child needs a guardian.' using errcode = '22023';
  end if;
  if v_guardian_id is not null and not exists (select 1 from public.guardians where id = v_guardian_id) then
    raise exception 'Guardian not found.' using errcode = 'P0002';
  end if;
  if v_guardian_id is null and v_guardian_new is not null then
    v_guardian_id := public.create_guardian(v_guardian_new ->> 'full_name', v_guardian_new ->> 'email', v_guardian_new ->> 'phone', v_guardian_new ->> 'relationship');
  end if;

  v_matches := public.find_student_matches(v_name, v_email, v_phone);

  -- The insert trigger links the guardian as primary contact with this reason.
  perform set_config('academy.guardian_link_reason', v_reason, true);
  perform set_config('academy.guardian_link_payer', v_payer::text, true);
  insert into public.students (student_name, learner_type, program_id, teaching_language, timezone, email, phone, whatsapp, country,
    status, start_date, guardian_id, lead_id, profile_id, enrolled_by, enrolled_at)
  values (v_name, v_type, v_program, v_language, v_timezone, v_email, v_phone,
    nullif(btrim(coalesce(v_payload ->> 'whatsapp', '')), ''), nullif(btrim(coalesce(v_payload ->> 'country', '')), ''),
    v_status, nullif(v_payload ->> 'start_date', '')::date, v_guardian_id, null, null, auth.uid(), null)
  returning id into v_student;
  perform set_config('academy.guardian_link_reason', '', true);
  perform set_config('academy.guardian_link_payer', '', true);

  perform public.academy_student_event(v_student, 'created_direct', v_reason, jsonb_build_object(
    'guardian_id', v_guardian_id,
    'possible_duplicates', jsonb_build_object(
      'students', (select coalesce(jsonb_agg(m -> 'student_id'), '[]'::jsonb) from jsonb_array_elements(v_matches -> 'students') m),
      'leads', (select coalesce(jsonb_agg(m -> 'lead_id'), '[]'::jsonb) from jsonb_array_elements(v_matches -> 'leads') m))));

  return jsonb_build_object('student_id', v_student, 'guardian_id', v_guardian_id, 'matches', v_matches);
end;
$$;

-- Privileges -------------------------------------------------------------------------------------------------
revoke all on function public.academy_student_event(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.academy_sync_primary_guardian(uuid) from public, anon, authenticated;
revoke all on function public.academy_students_link_new_guardian() from public, anon, authenticated;
revoke all on function public.academy_require_reason(text) from public, anon;
revoke all on function public.academy_can_manage_student_family(uuid) from public, anon;
grant execute on function public.academy_can_manage_student_family(uuid) to authenticated;
revoke all on function public.get_student_family(uuid) from public, anon;
revoke all on function public.get_guardian_family(uuid) from public, anon;
revoke all on function public.find_guardian_matches(text, text, text) from public, anon;
revoke all on function public.find_student_matches(text, text, text) from public, anon;
revoke all on function public.create_guardian(text, text, text, text) from public, anon;
revoke all on function public.link_student_guardian(uuid, uuid, text, boolean, boolean, text) from public, anon;
revoke all on function public.unlink_student_guardian(uuid, text) from public, anon;
revoke all on function public.set_student_guardian_roles(uuid, boolean, boolean, text) from public, anon;
revoke all on function public.create_student_direct(jsonb, text) from public, anon;
grant execute on function public.academy_require_reason(text) to authenticated;
grant execute on function public.get_student_family(uuid) to authenticated;
grant execute on function public.get_guardian_family(uuid) to authenticated;
grant execute on function public.find_guardian_matches(text, text, text) to authenticated;
grant execute on function public.find_student_matches(text, text, text) to authenticated;
grant execute on function public.create_guardian(text, text, text, text) to authenticated;
grant execute on function public.link_student_guardian(uuid, uuid, text, boolean, boolean, text) to authenticated;
grant execute on function public.unlink_student_guardian(uuid, text) to authenticated;
grant execute on function public.set_student_guardian_roles(uuid, boolean, boolean, text) to authenticated;
grant execute on function public.create_student_direct(jsonb, text) to authenticated;

comment on table public.student_guardians is 'Phase 5C: learner-guardian links (many to many) with one primary contact and at most one payer per learner. Never grants access.';
comment on table public.student_history_events is 'Phase 5C: append-only student history (direct creation, guardian links). Written only by functions.';

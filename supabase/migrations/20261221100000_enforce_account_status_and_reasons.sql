-- Account security, part 2: status enforcement for teachers and messages, required reasons
-- for administrative role and status changes, session revocation on deactivation, and
-- atomic teacher and student deactivation.
--
-- Builds on 20261220100000_protect_privileged_accounts.sql (status-aware staff helpers,
-- deletion guard, Super Admin invariant, append-only audit trail, set_account_access).
-- One transaction; postconditions at the end abort it on any mismatch. Idempotent.

------------------------------------------------------------------------------
-- 1. Is the caller's own account active?
------------------------------------------------------------------------------

create or replace function public.current_profile_is_active()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'active');
$$;

revoke all on function public.current_profile_is_active() from public, anon;
grant execute on function public.current_profile_is_active() to authenticated, service_role;

------------------------------------------------------------------------------
-- 2. Teachers: only an active account acts as a teacher
------------------------------------------------------------------------------
-- current_teacher_id() backs about 35 teacher policies (classes, students, attendance,
-- homework, trials, lead activity, storage files) and nine RPCs. It now returns null
-- unless the profile is active and the teacher record is not deactivated or suspended.
-- Teacher records copy the profile status when created (often 'pending') and are not
-- updated when the account is activated later, so only the explicit off states count.

create or replace function public.current_teacher_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select t.id
  from public.teachers t
  join public.profiles p on p.id = t.profile_id
  where t.profile_id = auth.uid()
    and p.status = 'active'
    and coalesce(t.status, 'active') not in ('inactive', 'suspended')
  limit 1;
$$;

-- Policies that matched the caller by auth.uid() directly instead of current_teacher_id().
drop policy if exists "Teachers can view assigned class schedules" on public.class_schedules;
create policy "Teachers can view assigned class schedules"
  on public.class_schedules for select
  using (teacher_profile_id = auth.uid() and public.current_profile_is_active());

-- Messages carry student and family details; deactivated accounts neither read nor send.
drop policy if exists "Users can view own messages" on public.messages;
create policy "Users can view own messages"
  on public.messages for select
  using ((sender_id = auth.uid() or receiver_id = auth.uid()) and public.current_profile_is_active());

drop policy if exists "Users can send messages" on public.messages;
create policy "Users can send messages"
  on public.messages for insert
  with check (sender_id = auth.uid() and public.current_profile_is_active());

drop policy if exists "Users can mark received messages read" on public.messages;
create policy "Users can mark received messages read"
  on public.messages for update
  using (receiver_id = auth.uid() and public.current_profile_is_active())
  with check (receiver_id = auth.uid() and public.current_profile_is_active());

------------------------------------------------------------------------------
-- 3. Required reasons for administrative role and status changes
------------------------------------------------------------------------------

-- At least 10 characters after trimming, at least 3 letters (any script) and at least
-- 4 different characters, so "xxxxxxxxxx" or "1234567890" are not accepted.
create or replace function public.account_change_reason_is_meaningful(p_reason text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  return char_length(v) >= 10
    and (select count(*) from regexp_matches(v, '[[:alpha:]]', 'g')) >= 3
    and (select count(distinct c) from regexp_split_to_table(lower(v), '') c where c !~ '\s') >= 4;
end;
$$;

grant execute on function public.account_change_reason_is_meaningful(text) to authenticated, service_role;

-- API callers (authenticated) must give a reason, through set_account_access or the
-- deactivation RPCs below, whenever a role or status changes. Service-role functions and
-- database jobs (create-user, teacher-compliance-check, migrations) are unaffected, as
-- is break-glass (a session without JWT claims). Fires after profiles_protect_privileged_fields (trigger names sort),
-- so privilege errors still come first, and before the Super Admin invariant.
create or replace function public.require_account_change_reason()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.role is not distinct from old.role and new.status is not distinct from old.status then
    return new;
  end if;
  -- Break-glass needs a session without JWT claims, so it never reaches the check below.
  if nullif(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;
  if not public.account_change_reason_is_meaningful(current_setting('app.account_change_reason', true)) then
    raise exception 'A reason of at least 10 characters is required to change an account role or status.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_require_access_reason on public.profiles;
create trigger profiles_require_access_reason
  before update of role, status on public.profiles
  for each row execute function public.require_account_change_reason();

create or replace function public.set_account_access(
  p_profile_id uuid,
  p_role public.user_role default null,
  p_status public.user_status default null,
  p_reason text default null
)
returns public.profiles
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_profile public.profiles;
begin
  if p_role is null and p_status is null then
    raise exception 'Choose a role or a status to change.' using errcode = '22023';
  end if;
  if not public.account_change_reason_is_meaningful(p_reason) then
    raise exception 'A reason of at least 10 characters is required to change an account role or status.'
      using errcode = '22023';
  end if;
  perform set_config('app.account_change_reason', left(btrim(p_reason), 1000), true);
  update public.profiles
  set role = coalesce(p_role, role),
      status = coalesce(p_status, status)
  where id = p_profile_id
  returning * into v_profile;
  if v_profile.id is null then
    raise exception 'Account not found or not permitted.' using errcode = '42501';
  end if;
  perform set_config('app.account_change_reason', '', true);
  return v_profile;
end;
$$;

------------------------------------------------------------------------------
-- 4. Signing out a deactivated account
------------------------------------------------------------------------------
-- When an account leaves 'active', its GoTrue sessions (and, by cascade, refresh tokens)
-- are deleted in the same transaction, so the browser cannot refresh its access token.
-- A token already issued stays valid until it expires (at most the JWT lifetime), but
-- the status-aware policies above refuse its data access meanwhile. If the function
-- owner cannot write auth.sessions on some host, the change still succeeds with a
-- warning (verified on staging before production).

create or replace function public.revoke_deactivated_account_sessions()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.status = 'active' and new.status is distinct from 'active' then
    begin
      delete from auth.sessions where user_id = new.id;
    exception when insufficient_privilege or undefined_table then
      raise warning 'Sessions for account % were not revoked: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists profiles_revoke_sessions_on_deactivation on public.profiles;
create trigger profiles_revoke_sessions_on_deactivation
  after update of status on public.profiles
  for each row execute function public.revoke_deactivated_account_sessions();

------------------------------------------------------------------------------
-- 5. Atomic teacher and student deactivation (security invoker: the caller's policies apply)
------------------------------------------------------------------------------

create or replace function public.set_teacher_access(p_teacher_id uuid, p_active boolean, p_reason text)
returns public.teachers
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_teacher public.teachers;
begin
  if p_active is null then
    raise exception 'Choose whether the teacher is active.' using errcode = '22023';
  end if;
  if not public.account_change_reason_is_meaningful(p_reason) then
    raise exception 'A reason of at least 10 characters is required to change an account role or status.'
      using errcode = '22023';
  end if;
  update public.teachers
  set status = case when p_active then 'active' else 'inactive' end, updated_at = now()
  where id = p_teacher_id
  returning * into v_teacher;
  if v_teacher.id is null then
    raise exception 'Teacher not found or not permitted.' using errcode = '42501';
  end if;
  if v_teacher.profile_id is not null then
    perform public.set_account_access(v_teacher.profile_id, null,
      case when p_active then 'active' else 'inactive' end::public.user_status, p_reason);
  end if;
  if not p_active then
    update public.class_schedules set status = 'archived'
    where teacher_profile_id = v_teacher.profile_id and status = 'active';
    update public.classes
    set status = 'cancelled', cancellation_reason = 'Teacher deactivated', cancelled_at = now()
    where teacher_id = v_teacher.id and status in ('scheduled', 'rescheduled');
  end if;
  return v_teacher;
end;
$$;

create or replace function public.deactivate_student_account(p_student_id uuid, p_reason text)
returns public.students
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_student public.students;
begin
  if not public.account_change_reason_is_meaningful(p_reason) then
    raise exception 'A reason of at least 10 characters is required to change an account role or status.'
      using errcode = '22023';
  end if;
  update public.students
  set status = 'inactive', schedule_notes = 'Deactivation reason: ' || left(btrim(p_reason), 1000)
  where id = p_student_id
  returning * into v_student;
  if v_student.id is null then
    raise exception 'Student not found or not permitted.' using errcode = '42501';
  end if;
  if v_student.profile_id is not null then
    perform public.set_account_access(v_student.profile_id, null, 'inactive', p_reason);
  end if;
  return v_student;
end;
$$;

------------------------------------------------------------------------------
-- 6. Function privileges
------------------------------------------------------------------------------

revoke all on function public.require_account_change_reason() from public, anon, authenticated, service_role;
revoke all on function public.revoke_deactivated_account_sessions() from public, anon, authenticated, service_role;
revoke all on function public.set_account_access(uuid, public.user_role, public.user_status, text) from public, anon;
grant execute on function public.set_account_access(uuid, public.user_role, public.user_status, text) to authenticated, service_role;
revoke all on function public.set_teacher_access(uuid, boolean, text) from public, anon;
grant execute on function public.set_teacher_access(uuid, boolean, text) to authenticated, service_role;
revoke all on function public.deactivate_student_account(uuid, text) from public, anon;
grant execute on function public.deactivate_student_account(uuid, text) to authenticated, service_role;

------------------------------------------------------------------------------
-- 7. Postconditions
------------------------------------------------------------------------------

do $postcheck$
begin
  if (select count(*) from pg_trigger where tgrelid = 'public.profiles'::regclass and not tgisinternal and tgenabled <> 'D'
      and tgname in ('profiles_protect_privileged_fields', 'profiles_require_access_reason', 'profiles_guard_deletion',
                     'profiles_keep_active_super_admin', 'profiles_record_security_event', 'profiles_revoke_sessions_on_deactivation')) <> 6 then
    raise exception 'Postcondition failed: the six profile security triggers are not all enabled.';
  end if;
  if position('current_profile_is_active' in (select coalesce(qual, '') from pg_policies where schemaname = 'public'
      and tablename = 'class_schedules' and policyname = 'Teachers can view assigned class schedules')) = 0 then
    raise exception 'Postcondition failed: the teacher schedule policy is not status-aware.';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'messages'
      and coalesce(qual, '') || coalesce(with_check, '') !~ 'current_profile_is_active') > 0 then
    raise exception 'Postcondition failed: a messages policy is not status-aware.';
  end if;
  if position('p.status = ''active''' in pg_get_functiondef('public.current_teacher_id()'::regprocedure)) = 0 then
    raise exception 'Postcondition failed: current_teacher_id() does not require an active profile.';
  end if;
  if has_function_privilege('anon', 'public.set_teacher_access(uuid, boolean, text)', 'execute')
    or has_function_privilege('anon', 'public.deactivate_student_account(uuid, text)', 'execute')
    or has_function_privilege('anon', 'public.set_account_access(uuid, public.user_role, public.user_status, text)', 'execute') then
    raise exception 'Postcondition failed: anonymous callers can change account access.';
  end if;
  if public.account_change_reason_is_meaningful('xxxxxxxxxx') or not public.account_change_reason_is_meaningful('تم إيقاف الحساب مؤقتا') then
    raise exception 'Postcondition failed: the reason rule is wrong.';
  end if;
end
$postcheck$;

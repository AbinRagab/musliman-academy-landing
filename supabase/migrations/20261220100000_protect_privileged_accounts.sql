-- Privileged account protection (Dashboard V2 Phase 1A.2).
--
-- Builds on 20261028100000_protect_profile_privileged_fields (production's 2026-11 hotfix),
-- which stays unchanged: only active administrators may change profile role, status, email
-- or id, and only Super Admins may grant or change Super Admin access.
--
-- Gaps closed here (each reproduced on a local database during the Phase 1A review):
--   1. "Super admins can manage profiles" was FOR ALL for super_admin and admin, so any admin
--      could DELETE any profile (Super Admins included, or every profile at once) and INSERT a
--      profile for a deleted Super Admin's auth account with a lower role.
--   2. get_current_user_role() ignored account status, so suspended or inactive staff kept
--      every role-based policy right while their session token stayed valid.
--   3. Nothing kept at least one active Super Admin.
--   4. Deleting a profile silently erased actor attribution in financial and session history
--      (ON DELETE SET NULL), and no audit trail of account changes existed.
--
-- Rules after this migration:
--   * Application users (anon, authenticated) never insert or delete profiles. Accounts are
--     created by the create-user Edge Function (service role) and retired by deactivation.
--   * Every role check through get_current_user_role(), is_admin_role(), is_admin() and
--     has_permission() requires an active account. (The Academy helpers academy_has_role()
--     and current_user_has_role() already did.)
--   * Super Admin profiles cannot be deleted in any context, and a profile referenced by
--     history (any ON DELETE SET NULL foreign key) cannot be deleted, except in a restricted,
--     audited break-glass database session (see account_break_glass_active()).
--   * At least one active Super Admin always remains, in every context including break-glass,
--     enforced at the end of each statement and serialized across concurrent transactions.
--   * Every account creation, role, status or email change and deletion is written to the
--     append-only public.account_security_events, with actor and target snapshots that
--     survive deletion.

------------------------------------------------------------------------------
-- 1. Account status is part of every role check
------------------------------------------------------------------------------

create or replace function public.get_current_user_role()
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid() and status = 'active';
$$;

------------------------------------------------------------------------------
-- 2. Break-glass: owner database sessions only, never an API request
------------------------------------------------------------------------------

-- True only in a direct database session as postgres or supabase_admin (never PostgREST,
-- whose session user is authenticator, nor GoTrue, whose session user is
-- supabase_auth_admin), without API claims, after
--   set local app.account_break_glass_reason = '<ticket and reason, at least 15 characters>';
-- Uses session_user because foreign-key cascades and security definer functions change
-- current_user. Every action taken under it is audited with the reason.
create or replace function public.account_break_glass_active()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select session_user in ('postgres', 'supabase_admin')
    and nullif(current_setting('request.jwt.claims', true), '') is null
    and nullif(current_setting('request.jwt.claim.role', true), '') is null
    and length(btrim(coalesce(current_setting('app.account_break_glass_reason', true), ''))) >= 15;
$$;

------------------------------------------------------------------------------
-- 3. Profiles: no application inserts or deletes; updates by active administrators only
------------------------------------------------------------------------------

revoke insert, delete, truncate on public.profiles from anon, authenticated;

drop policy if exists "Super admins can manage profiles" on public.profiles;
drop policy if exists "Active administrators can update profiles" on public.profiles;
create policy "Active administrators can update profiles" on public.profiles
  for update
  using (public.get_current_user_role() in ('super_admin', 'admin'))
  with check (public.get_current_user_role() in ('super_admin', 'admin'));

------------------------------------------------------------------------------
-- 4. Deletion guard: Super Admins and accounts referenced by history
------------------------------------------------------------------------------

create or replace function public.guard_profile_deletion()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reference record;
  v_referenced boolean;
begin
  if public.account_break_glass_active() then
    return old;
  end if;

  if old.role = 'super_admin' then
    raise exception 'Super Admin accounts cannot be deleted. Remove Super Admin access first; to retire an account, deactivate it.'
      using errcode = '42501';
  end if;

  -- Financial, session and operational records keep who did what through foreign keys that
  -- would be set to null. Any such reference keeps the account (deactivate it instead).
  for v_reference in
    select c.conrelid::regclass as table_name, a.attname as column_name
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f'
      and c.confrelid = 'public.profiles'::regclass
      and c.confdeltype in ('n', 'd')
      and cardinality(c.conkey) = 1
    order by 1, 2
  loop
    execute format('select exists (select 1 from %s where %I = $1)', v_reference.table_name, v_reference.column_name)
      into v_referenced using old.id;
    if v_referenced then
      raise exception 'This account appears in academy history (%.%) and cannot be deleted. Deactivate it instead.',
        v_reference.table_name, v_reference.column_name
        using errcode = '23503';
    end if;
  end loop;

  return old;
end;
$$;

drop trigger if exists profiles_guard_deletion on public.profiles;
create trigger profiles_guard_deletion
  before delete on public.profiles
  for each row execute function public.guard_profile_deletion();

------------------------------------------------------------------------------
-- 5. At least one active Super Admin, atomically
------------------------------------------------------------------------------

-- A constraint trigger runs after all rows of the statement have changed, so multi-row
-- statements are judged on their final result. The transaction-level advisory lock
-- serializes concurrent removals: a second transaction waits until the first commits, and
-- its check (a new snapshot under READ COMMITTED, which PostgREST uses) then sees the first
-- one's change. REPEATABLE READ and SERIALIZABLE keep one snapshot for the whole
-- transaction, so there the check also locks the remaining Super Admin rows: a row changed
-- by a concurrent committed transaction then fails with a serialization error instead of
-- passing on a stale snapshot. (Row locks are not taken under READ COMMITTED, where they
-- could deadlock with the other transaction's own row lock.) No break-glass exception.
create or replace function public.enforce_active_super_admin()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_remaining integer;
begin
  if old.role = 'super_admin' and old.status = 'active'
    and (tg_op = 'DELETE' or new.role is distinct from 'super_admin' or new.status is distinct from 'active') then
    perform pg_advisory_xact_lock(hashtext('public.profiles:active_super_admin'));
    if current_setting('transaction_isolation') = 'read committed' then
      select count(*) into v_remaining
      from public.profiles
      where role = 'super_admin' and status = 'active';
    else
      select count(*) into v_remaining
      from (
        select 1 from public.profiles
        where role = 'super_admin' and status = 'active'
        for update
      ) active_super_admins;
    end if;
    if v_remaining = 0 then
      raise exception 'At least one active Super Admin must remain. Grant Super Admin access to another active account first.'
        using errcode = '42501';
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists profiles_keep_active_super_admin on public.profiles;
create constraint trigger profiles_keep_active_super_admin
  after update or delete on public.profiles
  deferrable initially immediate
  for each row execute function public.enforce_active_super_admin();

------------------------------------------------------------------------------
-- 6. Account-security audit trail (append-only)
------------------------------------------------------------------------------

-- No foreign keys: actor and target snapshots must outlive the accounts they describe.
create table if not exists public.account_security_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default clock_timestamp(),
  action text not null check (action in (
    'account_created', 'role_changed', 'status_changed', 'email_changed', 'access_changed', 'account_deleted'
  )),
  changed_fields text[] not null default '{}',
  target_profile_id uuid not null,
  target_full_name text,
  target_email text,
  old_role public.user_role,
  new_role public.user_role,
  old_status public.user_status,
  new_status public.user_status,
  old_email text,
  new_email text,
  actor_profile_id uuid,
  actor_full_name text,
  actor_email text,
  actor_role public.user_role,
  actor_status public.user_status,
  actor_context text not null check (actor_context in ('authenticated', 'service_role', 'database', 'break_glass')),
  database_user text not null default session_user,
  transaction_id bigint not null default txid_current(),
  reason text
);

create index if not exists account_security_events_target_idx on public.account_security_events (target_profile_id, occurred_at desc);
create index if not exists account_security_events_actor_idx on public.account_security_events (actor_profile_id, occurred_at desc);
create index if not exists account_security_events_occurred_idx on public.account_security_events (occurred_at desc);

alter table public.account_security_events enable row level security;

revoke all on public.account_security_events from public, anon, authenticated, service_role;
grant select on public.account_security_events to authenticated, service_role;

drop policy if exists "Active administrators can read account security events" on public.account_security_events;
create policy "Active administrators can read account security events" on public.account_security_events
  for select using (public.get_current_user_role() in ('super_admin', 'admin'));

-- Nobody edits or removes audit rows through SQL either (only a table owner who first drops
-- these triggers could, which is itself a schema change outside the application).
create or replace function public.reject_account_security_event_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Account security events are append-only.' using errcode = '42501';
end;
$$;

drop trigger if exists account_security_events_append_only on public.account_security_events;
create trigger account_security_events_append_only
  before update or delete on public.account_security_events
  for each row execute function public.reject_account_security_event_change();

drop trigger if exists account_security_events_no_truncate on public.account_security_events;
create trigger account_security_events_no_truncate
  before truncate on public.account_security_events
  for each statement execute function public.reject_account_security_event_change();

create or replace function public.record_account_security_event()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fields text[] := '{}';
  v_action text;
  v_actor public.profiles%rowtype;
  v_actor_id uuid := auth.uid();
  v_context text;
  v_reason text;
  v_target public.profiles%rowtype;
begin
  if tg_op = 'INSERT' then
    v_action := 'account_created';
    v_target := new;
  elsif tg_op = 'DELETE' then
    v_action := 'account_deleted';
    v_target := old;
  else
    if new.role is distinct from old.role then v_fields := array_append(v_fields, 'role'); end if;
    if new.status is distinct from old.status then v_fields := array_append(v_fields, 'status'); end if;
    if new.email is distinct from old.email then v_fields := array_append(v_fields, 'email'); end if;
    if cardinality(v_fields) = 0 then
      return null;
    end if;
    v_action := case
      when cardinality(v_fields) > 1 then 'access_changed'
      when v_fields[1] = 'role' then 'role_changed'
      when v_fields[1] = 'status' then 'status_changed'
      else 'email_changed'
    end;
    v_target := new;
  end if;

  if public.account_break_glass_active() then
    v_context := 'break_glass';
    v_reason := btrim(current_setting('app.account_break_glass_reason', true));
  else
    v_context := case
      when nullif(auth.role(), '') = 'service_role' then 'service_role'
      when v_actor_id is not null then 'authenticated'
      else 'database'
    end;
    v_reason := nullif(btrim(coalesce(current_setting('app.account_change_reason', true), '')), '');
  end if;

  if v_actor_id is not null then
    select * into v_actor from public.profiles where id = v_actor_id;
    if v_actor.id is null and tg_op = 'DELETE' and old.id = v_actor_id then
      v_actor := old;
    end if;
  end if;

  insert into public.account_security_events (
    action, changed_fields, target_profile_id, target_full_name, target_email,
    old_role, new_role, old_status, new_status, old_email, new_email,
    actor_profile_id, actor_full_name, actor_email, actor_role, actor_status,
    actor_context, reason
  ) values (
    v_action,
    case when tg_op = 'UPDATE' then v_fields else array['role', 'status', 'email'] end,
    v_target.id, v_target.full_name, v_target.email,
    case when tg_op = 'INSERT' then null else old.role end,
    case when tg_op = 'DELETE' then null else new.role end,
    case when tg_op = 'INSERT' then null else old.status end,
    case when tg_op = 'DELETE' then null else new.status end,
    case when tg_op = 'INSERT' then null else old.email end,
    case when tg_op = 'DELETE' then null else new.email end,
    v_actor_id, v_actor.full_name, v_actor.email, v_actor.role, v_actor.status,
    v_context, left(v_reason, 1000)
  );
  return null;
end;
$$;

drop trigger if exists profiles_record_security_event on public.profiles;
create trigger profiles_record_security_event
  after insert or update or delete on public.profiles
  for each row execute function public.record_account_security_event();

------------------------------------------------------------------------------
-- 7. Role and status changes with a recorded reason
------------------------------------------------------------------------------

-- Security invoker: the caller's own policies and the profile triggers decide what is
-- allowed, exactly as for a direct update. The reason is transaction-local.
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
  perform set_config('app.account_change_reason', coalesce(left(btrim(p_reason), 1000), ''), true);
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
-- 8. Function privileges
------------------------------------------------------------------------------

revoke all on function public.account_break_glass_active() from public, anon, authenticated, service_role;
revoke all on function public.guard_profile_deletion() from public, anon, authenticated, service_role;
revoke all on function public.enforce_active_super_admin() from public, anon, authenticated, service_role;
revoke all on function public.reject_account_security_event_change() from public, anon, authenticated, service_role;
revoke all on function public.record_account_security_event() from public, anon, authenticated, service_role;
revoke all on function public.set_account_access(uuid, public.user_role, public.user_status, text) from public, anon;
grant execute on function public.set_account_access(uuid, public.user_role, public.user_status, text) to authenticated, service_role;

------------------------------------------------------------------------------
-- 9. Postconditions
------------------------------------------------------------------------------

do $postcheck$
declare
  v_profiles constant regclass := 'public.profiles';
begin
  if has_table_privilege('authenticated', v_profiles, 'delete') or has_table_privilege('authenticated', v_profiles, 'insert')
    or has_table_privilege('anon', v_profiles, 'delete') or has_table_privilege('anon', v_profiles, 'insert') then
    raise exception 'Postcondition failed: application roles can still insert or delete profiles.';
  end if;
  if not has_table_privilege('authenticated', v_profiles, 'update') then
    raise exception 'Postcondition failed: authenticated lost update on profiles; deactivation would break.';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles' and cmd in ('DELETE', 'ALL', 'INSERT')) then
    raise exception 'Postcondition failed: a profiles policy still allows insert or delete.';
  end if;
  if (select count(*) from pg_trigger where tgrelid = v_profiles and not tgisinternal and tgenabled = 'O'
      and tgname in ('profiles_protect_privileged_fields', 'profiles_guard_deletion', 'profiles_keep_active_super_admin', 'profiles_record_security_event')) <> 4 then
    raise exception 'Postcondition failed: a profile protection trigger is missing or disabled.';
  end if;
  if has_table_privilege('authenticated', 'public.account_security_events', 'insert')
    or has_table_privilege('authenticated', 'public.account_security_events', 'update')
    or has_table_privilege('authenticated', 'public.account_security_events', 'delete')
    or has_table_privilege('service_role', 'public.account_security_events', 'update')
    or has_table_privilege('service_role', 'public.account_security_events', 'delete')
    or has_table_privilege('anon', 'public.account_security_events', 'select') then
    raise exception 'Postcondition failed: account_security_events is writable or readable by the wrong roles.';
  end if;
  if exists (select 1 from public.profiles) and not exists (select 1 from public.profiles where role = 'super_admin' and status = 'active') then
    raise exception 'Postcondition failed: no active Super Admin exists. Restore one before applying this migration.';
  end if;
end;
$postcheck$;
